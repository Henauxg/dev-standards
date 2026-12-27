import json
import os
import shlex
import signal
import subprocess
import sys
import time
import unittest
from pathlib import Path

from repos import PROGRAMS, RepoTest, crate, needs_cargo

SCRIPT = "skills/implementation/merge_loop.py"
STATUS = "skills/implementation-status/implementation_status.py"


class MergeLoopTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.project({"code": "old\n", "shared": "one\n"})
        self.stand_in("just", (PROGRAMS / "just.py").read_text(encoding="utf-8"))
        self.other = self.temp / "other"
        self.git(self.temp, "clone", "-q", str(self.remote), str(self.other))
        self.just({})

    def just(self, turns: dict[str, list[str]], *, recipes: bool = True) -> None:
        """What each run of a recipe does, in turn, as Python code. Then it passes."""
        known = ["check", *(["check-merge", "test-crate"] if recipes else [])]
        wanted = {"recipes": known, "turns": turns}
        (self.tools / "wanted.json").write_text(json.dumps(wanted), encoding="utf-8")

    def asked(self) -> list[str]:
        log = self.tools / "asked"
        return log.read_text(encoding="utf-8").splitlines() if log.exists() else []

    def built(self, files: dict[str, str]) -> None:
        """A plan with every step done but the checks."""
        self.script(self.work, STATUS, "start", "Better code")
        self.commit(self.work, files, "Better code")
        for step in ("implement", "review", "review-standard"):
            self.script(self.work, STATUS, "set", step, "done")

    def theirs(self, name: str = "theirs", text: str = "x\n") -> str:
        """The code that moves the default branch, for a turn of `just`."""
        file = self.other / name
        run = f"subprocess.run({{}}, cwd={str(self.other)!r}, check=True, timeout=60)\n"
        return (
            run.format(["git", "pull", "-q"])
            + f"open({str(file)!r}, 'a', encoding='utf-8').write({text!r})\n"
            + run.format(["git", "add", "-A"])
            + run.format(["git", "commit", "-q", "-m", f"Add to {name}"])
            + run.format(["git", "push", "-q"])
        )

    def move_main(self, name: str = "theirs", text: str = "x\n") -> None:
        code = "import subprocess\n" + self.theirs(name, text)
        self.run_in(self.temp, sys.executable, "-c", code)

    def loop(self, *args: str, fails: bool = False) -> str:
        return self.script(self.main, SCRIPT, "feat/x", *args, fails=fails)

    def on_remote(self) -> list[str]:
        return self.git(self.remote, "log", "--format=%s", "main").splitlines()

    def assert_not_merged(self) -> None:
        self.assertNotIn("Better code", self.on_remote())
        self.assertTrue(self.work.exists())
        self.assertEqual(self.git(self.work, "status", "--porcelain"), "")

    def test_it_checks_and_merges(self) -> None:
        self.built({"code": "new\n"})
        said = self.loop()

        self.assertIn("Merged feat/x into main", said)
        self.assertEqual(self.asked(), ["check"])
        self.assertEqual(self.on_remote(), ["Better code", "change"])
        self.assertFalse(self.work.exists())

    def test_checks_that_passed_on_this_code_do_not_run_again(self) -> None:
        self.built({"code": "new\n"})
        self.script(self.work, STATUS, "run", "checks", "--", "just", "check")
        self.loop()

        self.assertEqual(self.asked(), ["check"])

    def test_one_check_alone_is_not_every_check(self) -> None:
        self.built({"code": "new\n"})
        self.script(self.work, STATUS, "run", "checks", "--", "just", "fmt-check")
        self.loop()

        self.assertEqual(self.asked(), ["fmt-check", "check"])

    def test_fewer_checks_that_were_enough_stay_so(self) -> None:
        self.built({"code": "new\n"})
        self.script(self.work, STATUS, "run", "checks", "--", "just", "check-merge")
        record = self.main / ".git/implement-status/feat%2Fx.json"
        plan = json.loads(record.read_text(encoding="utf-8"))
        plan["steps"]["Checks"]["limited"] = True
        record.write_text(json.dumps(plan), encoding="utf-8")
        self.loop()

        self.assertEqual(self.asked(), ["check-merge"])

    def test_checks_set_by_hand_for_a_known_failure_are_enough(self) -> None:
        self.built({"code": "new\n"})
        self.script(self.work, STATUS, "set", "checks", "done", "1 known failure: a_test")
        self.loop()

        self.assertEqual(self.asked(), [])
        self.assertIn("Better code", self.on_remote())

    def test_another_command_may_run_every_check(self) -> None:
        self.built({"code": "new\n"})
        self.loop("--check", "just check-fast")

        self.assertEqual(self.asked(), ["check-fast"])

    @needs_cargo
    def test_a_default_branch_that_moved_asks_for_the_changed_crates_alone(self) -> None:
        self.commit(
            self.main,
            {
                "Cargo.toml": '[workspace]\nmembers = ["app", "base", "tool"]\n',
                "app/Cargo.toml": crate("app", "base"),
                "app/src/lib.rs": "",
                "base/Cargo.toml": crate("base"),
                "base/src/lib.rs": "",
                "tool/Cargo.toml": crate("tool"),
                "tool/src/lib.rs": "",
                "fuzz/Cargo.toml": crate("fuzz") + "\n[workspace]\n",
                "fuzz/src/lib.rs": "",
            },
        )
        self.git(self.main, "push", "-q")
        self.git(self.work, "merge", "-q", "main")
        self.built({"base/src/lib.rs": "// New.\n", "fuzz/src/lib.rs": "// New.\n"})
        self.just({"check": [self.theirs("tool/src/lib.rs")]})
        said = self.loop()

        self.assertEqual(self.asked(), ["check", "check-merge", "test-crate base"])
        self.assertIn("origin/main moved", said)
        self.assertEqual(self.on_remote()[:2], ["Better code", "Add to tool/src/lib.rs"])
        self.assertIn(
            "`just check-merge` and the tests of base passed; `just check` did on an earlier",
            self.script(self.main, STATUS),
        )

    def test_checks_that_passed_before_the_loop_count(self) -> None:
        self.built({"code": "new\n"})
        self.script(self.work, STATUS, "run", "checks", "--", "just", "check")
        self.move_main()
        self.loop()

        self.assertEqual(self.asked(), ["check", "check-merge"])

    def test_a_branch_that_changed_since_runs_every_check(self) -> None:
        self.built({"code": "new\n"})
        self.script(self.work, STATUS, "run", "checks", "--", "just", "check")
        self.commit(self.work, {"code": "newer\n"}, "Better code")
        for step in ("review", "review-standard"):
            self.script(self.work, STATUS, "set", step, "done")
        self.move_main()
        message = self.temp / "message"
        message.write_text("Better code\n", encoding="utf-8")
        self.loop("-F", str(message))

        self.assertEqual(self.asked(), ["check", "check"])

    def test_a_project_without_the_recipes_runs_every_check(self) -> None:
        self.built({"code": "new\n"})
        self.just({"check": [self.theirs()]}, recipes=False)
        self.loop()

        self.assertEqual(self.asked(), ["check", "check"])

    def test_a_check_that_fails_merges_nothing_and_the_next_run_runs_them_all(self) -> None:
        self.built({"code": "new\n"})
        self.just({"check": [self.theirs()], "check-merge": ["raise SystemExit('broken')"]})
        self.assertIn("`just check-merge` failed", self.loop(fails=True))
        self.assert_not_merged()

        self.loop()
        self.assertEqual(self.asked(), ["check", "check-merge", "check", "check-merge"])

    def test_a_conflict_is_undone_and_named(self) -> None:
        self.built({"shared": "ours\n"})
        self.move_main("shared", "theirs\n")
        said = self.loop(fails=True)

        self.assertIn("origin/main conflicts with feat/x", said)
        self.assertIn("shared", said)
        self.assertEqual(self.asked(), [])
        self.assert_not_merged()

    def test_a_default_branch_that_never_rests_ends_it(self) -> None:
        self.built({"code": "new\n"})
        self.just({"check": [self.theirs()], "check-merge": [self.theirs()] * 5})

        self.assertIn("moved in each of the 3 rounds", self.loop("--rounds", "3", fails=True))
        self.assertEqual(self.asked(), ["check", "check-merge", "check-merge"])
        self.assert_not_merged()

    def test_a_step_that_is_not_done_stops_it_before_the_checks(self) -> None:
        self.built({"code": "new\n"})
        self.script(self.work, STATUS, "set", "review", "waiting")
        self.script(self.work, STATUS, "set", "review-standard", "waiting")

        self.assertIn("Review: ", self.loop(fails=True))
        self.assertEqual(self.asked(), [])

    def failed_review(self) -> None:
        """A plan whose review failed, and that lacks nothing else but the checks."""
        self.built({"code": "new\n"})
        self.script(self.work, STATUS, "set", "review", "failed", "1 low finding")

    def test_a_review_that_the_user_accepts_does_not_stop_it(self) -> None:
        self.failed_review()
        self.assertIn("Review: failed", self.loop(fails=True))
        self.assert_not_merged()

        self.loop("--accept", "review")
        self.assertEqual(self.asked(), ["check"])
        self.assertIn("Better code", self.on_remote())
        shown = self.script(self.main, STATUS, "show", "feat/x")
        self.assertRegex(shown, r"✅ \| Review +\| accepted by the user: 1 low finding ")

    def test_an_accepted_review_accepts_no_other_step(self) -> None:
        self.failed_review()
        self.script(self.work, STATUS, "set", "review-standard", "failed", "2 findings")

        said = self.loop("--accept", "review", fails=True)
        self.assertIn("Review standard: failed", said)
        self.assertNotIn("Review: ", said)
        self.assertIn("invalid choice", self.loop("--accept", "checks", fails=True))
        self.assert_not_merged()
        self.assertEqual(self.asked(), [])

        self.loop("--accept", "review", "--accept", "review-standard")
        self.assertIn("Better code", self.on_remote())

    def test_an_accepted_review_does_not_hold_for_other_code(self) -> None:
        self.failed_review()
        self.just({"check": ["raise SystemExit(1)"]})
        self.assertIn("`just check` failed", self.loop("--accept", "review", fails=True))
        self.commit(self.work, {"code": "newer\n"}, "Better code")

        said = self.loop("-F", self.message(), "--accept", "review", fails=True)
        self.assertIn("Review: one more pass: the code changed since", said)
        self.assert_not_merged()

    def test_only_a_failed_review_with_its_findings_can_be_accepted(self) -> None:
        self.failed_review()
        for state, note, shown in (
            ("waiting", "pass 2 runs", "pass 2 runs"),
            ("waiting", "", "waiting without a note"),
            ("failed", "", "failed without a note"),
        ):
            with self.subTest(shown):
                self.script(self.work, STATUS, "set", "review", state, note)
                said = self.loop("--accept", "review", fails=True)
                self.assertIn(f"Review: {shown}", said)
                self.assertIn("can be accepted", said)
        self.assert_not_merged()

    def message(self) -> str:
        file = self.temp / "message"
        file.write_text("Better code\n", encoding="utf-8")
        return str(file)

    def test_every_check_ends_a_failure_that_was_set_by_hand(self) -> None:
        self.built({"code": "new\n"})
        self.script(self.work, STATUS, "set", "checks", "failed", "no window")
        self.script(self.work, STATUS, "run", "checks", "--", "just", "check")
        self.loop()

        self.assertEqual(self.asked(), ["check", "check"])
        self.assertIn("Better code", self.on_remote())

    def test_a_new_branch_with_the_name_of_a_merged_one_needs_its_own_plan(self) -> None:
        self.built({"code": "new\n"})
        self.loop()
        self.git(self.main, "worktree", "add", "-q", "-b", "feat/x", str(self.work))
        self.commit(self.work, {"code": "newer\n"}, "Unreviewed")

        self.assertIn("start a plan for the new work", self.loop(fails=True))
        self.assertEqual(self.asked(), ["check"])
        self.assertNotIn("Unreviewed", self.on_remote())

    def test_a_missing_message_stops_it_before_the_checks(self) -> None:
        self.built({"code": "new\n"})
        self.commit(self.work, {"code": "newer\n"}, "Fix it")

        self.assertIn("2 commits", self.loop(fails=True))
        self.assertEqual(self.asked(), [])

    def test_the_messages_path_starts_at_the_callers_folder(self) -> None:
        self.built({"code": "new\n"})
        (self.temp / "message").write_text("Better code, whole\n", encoding="utf-8")
        self.loop("-F", "../message")

        self.assertEqual(self.on_remote()[0], "Better code, whole")

    def test_uncommitted_files_stop_it(self) -> None:
        self.built({"code": "new\n"})
        (self.work / "left").write_text("x", encoding="utf-8")

        self.assertIn("uncommitted files", self.loop(fails=True))
        self.assertEqual(self.asked(), [])

    def test_a_branch_without_a_plan(self) -> None:
        self.commit(self.work, {"code": "new\n"}, "Better code")

        self.assertIn("no plan is recorded", self.loop(fails=True))
        self.assert_not_merged()

    def test_a_check_ends_early_when_the_default_branch_moves(self) -> None:
        self.built({"code": "new\n"})
        self.just({"check": [self.theirs() + "time.sleep(100)"]}, recipes=False)
        started = time.monotonic()
        self.loop("--look", "0.2")

        self.assertLess(time.monotonic() - started, 60)
        self.assertEqual(self.asked(), ["check", "check"])
        self.assertIn("Better code", self.on_remote())

    def test_every_check_runs_to_its_end_when_less_can_follow(self) -> None:
        self.built({"code": "new\n"})
        done = self.temp / "done"
        slow = self.theirs() + f"time.sleep(2)\nopen({str(done)!r}, 'w').close()"
        self.just({"check": [slow]})
        self.loop("--look", "0.2")

        self.assertTrue(done.exists())
        self.assertEqual(self.asked(), ["check", "check-merge"])

    @unittest.skipIf(os.name == "nt", "Windows has no SIGHUP")
    def test_under_nohup_it_outlives_the_terminal(self) -> None:
        self.built({"code": "new\n"})
        self.just({"check": ["import os, signal\nos.kill(LOOP, signal.SIGHUP)\ntime.sleep(1)"]})
        code = (
            "import os, pathlib, signal, sys\n"
            "signal.signal(signal.SIGHUP, signal.SIG_IGN)\n"
            "wanted = pathlib.Path(sys.argv[1])\n"
            "turns = wanted.read_text(encoding='utf-8').replace('LOOP', str(os.getpid()))\n"
            "wanted.write_text(turns, encoding='utf-8')\n"
            "os.execvp(sys.argv[2], sys.argv[2:])\n"
        )
        wanted, script = str(self.tools / "wanted.json"), self.command(SCRIPT)
        self.run_in(self.main, sys.executable, "-c", code, wanted, *script, "feat/x")

        self.assertIn("Better code", self.on_remote())

    @unittest.skipIf(os.name == "nt", "Windows has no SIGTERM to catch")
    def test_ended_from_outside_it_ends_the_check(self) -> None:
        self.built({"code": "new\n"})
        pid_file = self.temp / "pid"
        note = f"import os\nopen({str(pid_file)!r}, 'w').write(str(os.getpid()))\n"
        self.just({"check": [note + "time.sleep(100)"]})
        running = subprocess.Popen(
            [*self.command(SCRIPT), "feat/x"],
            cwd=self.main,
            env=self.env,
            stdout=subprocess.DEVNULL,
        )
        self.addCleanup(running.kill)
        deadline = time.monotonic() + 60
        while not (pid_file.exists() and pid_file.read_text(encoding="utf-8")):
            self.assertIsNone(running.poll(), "the loop ended before its check began")
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.05)
        running.send_signal(signal.SIGTERM)

        self.assertEqual(running.wait(60), 128 + signal.SIGTERM)
        with self.assertRaises(ProcessLookupError):
            os.kill(int(pid_file.read_text(encoding="utf-8")), 0)
        self.assert_not_merged()

    @unittest.skipIf(os.name == "nt", "Windows has no SIGTERM to catch")
    def test_ended_from_outside_it_ends_the_push(self) -> None:
        self.built({"code": "new\n"})
        self.just({"check": ["pass"]})
        began, goes_on = self.temp / "began", self.temp / "goes_on"
        hook = self.main / ".git/hooks/pre-push"
        hook.parent.mkdir(exist_ok=True)
        hook.write_text(
            f"#!/bin/sh\ntouch '{began}'\nuntil [ -e '{goes_on}' ]; do sleep 0.05; done\n",
            encoding="utf-8",
        )
        hook.chmod(0o755)
        running = subprocess.Popen(
            [*self.command(SCRIPT), "feat/x"],
            cwd=self.main,
            env=self.env,
            stdout=subprocess.DEVNULL,
        )
        self.addCleanup(running.kill)
        deadline = time.monotonic() + 60
        while not began.exists():
            self.assertIsNone(running.poll(), "the loop ended before its push began")
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.05)
        running.send_signal(signal.SIGTERM)

        self.assertEqual(running.wait(60), 128 + signal.SIGTERM)
        goes_on.touch()
        # Time for a push that nobody ended.
        time.sleep(2)
        self.assert_not_merged()


class TurnTest(RepoTest):
    """Merges of one repository that run at once."""

    def setUp(self) -> None:
        super().setUp()
        self.project({"code": "old\n"})
        self.tools = self.temp / "tools"
        self.tools.mkdir()
        check = PROGRAMS / "held_check.py"
        self.check = shlex.join([sys.executable, str(check), str(self.tools)])
        self.work_y = self.temp / "work-y"
        self.git(self.main, "worktree", "add", "-q", "-b", "feat/y", str(self.work_y))
        self.built(self.work, "Add x")
        self.built(self.work_y, "Add y")
        self.addCleanup(self.end_checks)

    def built(self, folder: Path, title: str) -> None:
        self.script(folder, STATUS, "start", title)
        self.commit(folder, {title: "new\n"}, title)
        for step in ("implement", "review", "review-standard"):
            self.script(folder, STATUS, "set", step, "done")

    def let_go(self, *branches: str) -> None:
        for branch in branches:
            (self.tools / f"go-{branch}").touch()

    def end_checks(self) -> None:
        """A check outlives the merge that a test kills."""
        self.let_go("feat-x", "feat-y")
        deadline = time.monotonic() + 10
        while self.said("tools/ended").count("\n") < self.said("tools/began").count("\n"):
            if time.monotonic() > deadline:
                break
            time.sleep(0.05)

    def begin(self, branch: str, name: str, folder: Path | None = None) -> subprocess.Popen[bytes]:
        """Starts a merge, which writes what it says in the file of that name."""
        command = [*self.command(SCRIPT), branch, "--check", self.check]
        with (self.temp / name).open("w", encoding="utf-8") as output:
            running = subprocess.Popen(
                command,
                cwd=folder or self.main,
                env=self.env,
                stdout=output,
                stderr=subprocess.STDOUT,
            )
        self.addCleanup(running.wait)
        self.addCleanup(running.kill)
        return running

    def said(self, name: str) -> str:
        path = self.temp / name
        return path.read_text(encoding="utf-8") if path.exists() else ""

    def wait_for(self, text: str, name: str) -> None:
        deadline = time.monotonic() + 60
        while text not in self.said(name):
            self.assertLess(time.monotonic(), deadline, f"no {text!r} in {self.said(name)!r}")
            time.sleep(0.05)

    def hold(self) -> subprocess.Popen[bytes]:
        """The merge of `feat/x`, in the middle of its check."""
        first = self.begin("feat/x", "first")
        self.wait_for("feat-x", "tools/began")
        return first

    def on_remote(self) -> list[str]:
        return self.git(self.remote, "log", "--format=%s", "main").splitlines()

    def wait_behind(
        self, branch: str, name: str, folder: Path | None = None
    ) -> subprocess.Popen[bytes]:
        running = self.begin(branch, name, folder)
        self.wait_for("Waiting for the merge of feat/x, process ", name)
        return running

    def test_a_merge_waits_for_the_one_that_runs(self) -> None:
        first = self.hold()
        second = self.wait_behind("feat/y", "second")
        self.assertEqual(self.said("tools/began").split(), ["feat-x"])
        self.let_go("feat-x", "feat-y")

        self.assertEqual((first.wait(60), second.wait(60)), (0, 0), self.said("second"))
        self.assertEqual(self.on_remote(), ["Add y", "Add x", "change"])
        # The second one checks once, on the default branch that holds the first.
        self.assertEqual(self.said("tools/began").split(), ["feat-x", "feat-y"])
        self.assertEqual(self.said("second").count("Waiting"), 1)
        holder = self.said("main/.git/implement-status/merge.holder")
        self.assertRegex(holder, r"^feat/y, process \d+$")

    def test_a_merge_that_is_killed_frees_the_turn(self) -> None:
        first = self.hold()
        second = self.wait_behind("feat/y", "second")
        other = self.temp / "other"
        self.git(self.temp, "clone", "-q", str(self.remote), str(other))
        self.commit(other, {"theirs": "new\n"}, "Add theirs")
        self.git(other, "push", "-q")
        first.kill()
        self.let_go("feat-y")

        self.assertEqual(second.wait(60), 0, self.said("second"))
        self.assertEqual(self.on_remote(), ["Add y", "Add theirs", "change"])
        # It checks once, on what was pushed while it waited.
        self.assertEqual(self.said("tools/began").split(), ["feat-x", "feat-y"])

    def test_a_branch_merged_while_another_run_waited_for_it(self) -> None:
        first = self.hold()
        again = self.wait_behind("feat/x", "again", self.work)
        self.let_go("feat-x")

        self.assertEqual((first.wait(60), again.wait(60)), (0, 1), self.said("first"))
        self.assertIn("there is no branch feat/x to merge", self.said("again"))
        self.assertIn("Removed the branch and its worktree.", self.said("first"))
        self.assertEqual(self.on_remote(), ["Add x", "change"])

    def test_a_step_that_is_not_done_stops_it_before_the_wait(self) -> None:
        self.hold()
        self.script(self.work_y, STATUS, "set", "review", "waiting")

        self.assertEqual(self.begin("feat/y", "second").wait(60), 1)
        self.assertIn("Review: ", self.said("second"))
        self.assertNotIn("Waiting", self.said("second"))

    def test_it_may_start_in_the_folder_that_the_first_merge_removes(self) -> None:
        first = self.hold()
        second = self.wait_behind("feat/y", "second", self.work)
        self.let_go("feat-x", "feat-y")

        self.assertEqual((first.wait(60), second.wait(60)), (0, 0), self.said("second"))
        self.assertIn("Removed the branch and its worktree.", self.said("first"))

    def test_a_step_taken_back_during_the_wait_stops_it(self) -> None:
        self.hold()
        second = self.wait_behind("feat/y", "second")
        self.script(self.work_y, STATUS, "set", "review", "waiting")
        self.script(self.work_y, STATUS, "set", "review-standard", "waiting")
        self.let_go("feat-x", "feat-y")

        self.assertEqual(second.wait(60), 1)
        self.assertIn("Review: ", self.said("second"))
        self.assertEqual(self.said("tools/began").split(), ["feat-x"])

    def test_a_commit_made_during_the_wait_needs_a_message(self) -> None:
        self.hold()
        second = self.wait_behind("feat/y", "second")
        self.commit(self.work_y, {"more": "new\n"}, "Add more")
        for step in ("implement", "review", "review-standard"):
            self.script(self.work_y, STATUS, "set", step, "done")
        self.let_go("feat-x", "feat-y")

        self.assertEqual(second.wait(60), 1)
        self.assertIn("2 commits", self.said("second"))
        self.assertEqual(self.said("tools/began").split(), ["feat-x"])

    def test_a_branch_that_holds_one_merged_since_its_review(self) -> None:
        self.git(self.work_y, "merge", "-q", "--no-edit", "feat/x")
        self.let_go("feat-x", "feat-y")
        # With its own message, the merge can get the hash of the branch's commit.
        for branch, text in (("feat/x", "Add all of x"), ("feat/y", "Add all of y")):
            message = self.temp / "message"
            message.write_text(text, encoding="utf-8")
            self.script(self.main, SCRIPT, branch, "--check", self.check, "-F", str(message))

        self.assertEqual(self.on_remote(), ["Add all of y", "Add all of x", "change"])

    def test_a_check_that_cannot_be_read_stops_it_before_the_wait(self) -> None:
        self.hold()
        for check, reason in (("just 'check", "cannot be read"), ("", "names no command")):
            said = self.script(self.main, SCRIPT, "feat/y", "--check", check, fails=True)
            self.assertIn(f"merge-loop: --check {reason}", said)
