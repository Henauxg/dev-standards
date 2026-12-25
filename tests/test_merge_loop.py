import json
import os
import signal
import subprocess
import sys
import time
import unittest

from repos import ROOT, RepoTest, crate, needs_cargo

SCRIPT = "skills/implementation/merge_loop.py"
STATUS = "skills/implementation-status/implementation_status.py"

# A `just` that notes what it is asked for, then does what the test wants of that recipe.
JUST = """
import json, pathlib, subprocess, sys, time
tools = pathlib.Path(__file__).parent
wanted = json.loads((tools / "wanted.json").read_text(encoding="utf-8"))
asked = " ".join(sys.argv[1:])
if asked == "--summary":
    print(" ".join(wanted["recipes"]))
    raise SystemExit
with (tools / "asked").open("a", encoding="utf-8") as log:
    print(asked, file=log)
turns = wanted["turns"].get(asked, [])
turn = turns.pop(0) if turns else ""
(tools / "wanted.json").write_text(json.dumps(wanted), encoding="utf-8")
exec(turn)
"""


class MergeLoopTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.project({"code": "old\n", "shared": "one\n"})
        self.tools = self.temp / "tools"
        self.tools.mkdir()
        (self.tools / "just.py").write_text(JUST, encoding="utf-8")
        just = self.tools / "just"
        just.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{just}.py" "$@"\n', encoding="utf-8")
        just.chmod(0o755)
        self.env["PATH"] = f"{self.tools}{os.pathsep}{os.environ['PATH']}"
        self.other = self.temp / "other"
        self.git(self.temp, "clone", "-q", str(self.remote), str(self.other))
        self.just({})

    def just(self, turns: dict[str, list[str]], recipes: bool = True) -> None:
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
        for step in ("implement", "review", "review-style"):
            self.script(self.work, STATUS, "set", step, "done")

    def theirs(self, name: str = "theirs", text: str = "x\n") -> str:
        """The code that moves the default branch, for a turn of `just`."""
        file = self.other / name
        run = f"subprocess.run({{}}, cwd={str(self.other)!r}, check=True)\n"
        return (
            run.format(["git", "pull", "-q"])
            + f"open({str(file)!r}, 'a').write({text!r})\n"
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
        for step in ("review", "review-style"):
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
        self.script(self.work, STATUS, "set", "review-style", "waiting")

        self.assertIn("Review: ", self.loop(fails=True))
        self.assertEqual(self.asked(), [])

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
            "import os, runpy, signal, sys\n"
            "signal.signal(signal.SIGHUP, signal.SIG_IGN)\n"
            "wanted = open(sys.argv[1]).read().replace('LOOP', str(os.getpid()))\n"
            "open(sys.argv[1], 'w').write(wanted)\n"
            "sys.argv = sys.argv[2:]\n"
            "sys.path.insert(0, os.path.dirname(sys.argv[0]))\n"
            "runpy.run_path(sys.argv[0], run_name='__main__')\n"
        )
        wanted, script = str(self.tools / "wanted.json"), str(ROOT / SCRIPT)
        self.run_in(self.main, sys.executable, "-c", code, wanted, script, "feat/x")

        self.assertIn("Better code", self.on_remote())

    @unittest.skipIf(os.name == "nt", "Windows has no SIGTERM to catch")
    def test_ended_from_outside_it_ends_the_check(self) -> None:
        self.built({"code": "new\n"})
        pid_file = self.temp / "pid"
        note = f"import os\nopen({str(pid_file)!r}, 'w').write(str(os.getpid()))\n"
        self.just({"check": [note + "time.sleep(100)"]})
        running = subprocess.Popen(
            [sys.executable, str(ROOT / SCRIPT), "feat/x"],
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
