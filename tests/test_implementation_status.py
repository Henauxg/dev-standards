import json
import os
import sys
import time
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Timer

from repos import PYTHON, ROOT, RepoTest

SCRIPT = "skills/implementation-status/implementation_status.py"
WORKFLOW: Mapping[str, str] = {".github/workflows/ci.yml": "on: push\n"}


class StatusTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.project({"code": "".join(f"{line}\n" for line in range(30)), **WORKFLOW})
        self.stand_in("gh", "")
        self.runs([])

    def runs(self, runs: list[dict[str, str]] | None) -> None:
        """Has `gh` list these runs, or fail without any."""
        body = "raise SystemExit(1)" if runs is None else f"print({json.dumps(runs)!r})"
        (self.tools / "gh.py").write_text(body, encoding="utf-8")

    def status(self, *args: str, fails: bool | None = False) -> str:
        return self.script(self.work, SCRIPT, *args, fails=fails)

    def rows(self) -> dict[str, str]:
        """Each step's icon and note."""
        found = {}
        for line in self.script(self.main, SCRIPT).splitlines():
            if line.startswith("|") and not line.startswith(("|--", "|    |")):
                _, icon, step, note, _ = line.split("|")
                found[step.strip()] = f"{icon.strip()} {note.strip()}"
        return found

    def built(self) -> None:
        """A plan with every step before the merge done."""
        self.status("start", "Better x")
        self.commit(self.work, {"new": "x\n"})
        for step in ("implement", "checks", "review", "review-standard"):
            self.status("set", step, "done", f"{step} went well")

    def merged(self) -> str:
        self.git(self.main, "merge", "-q", "--squash", "feat/x")
        return self.commit(self.main, {}, "Better x")

    def test_nothing_recorded_shows_no_table(self) -> None:
        self.assertEqual(self.status(), "No implementation is recorded in this repository.")

    def test_a_new_plan_waits_for_every_step(self) -> None:
        self.status("start", "Better x")

        waits = dict.fromkeys(
            ["Implement", "Checks", "Review", "Review standard"], "⏳ not recorded"
        )
        self.assertEqual(
            self.rows(), {**waits, "Merge": "⏳ not merged yet", "CI": "⏳ after the push"}
        )
        self.assertIn("**Better x** (`feat/x`)", self.status())

    def test_a_change_after_the_checks_and_reviews_asks_for_them_again(self) -> None:
        self.built()
        self.assertEqual(self.rows()["Checks"], "✅ checks went well")
        self.assertEqual(self.rows()["Review"], "✅ review went well")
        self.commit(self.work, {"new": "y\n"})

        rows = self.rows()
        self.assertEqual(rows["Implement"], "✅ implement went well")
        self.assertEqual(rows["Checks"], "⏳ run again: the code changed since")
        self.assertEqual(rows["Review"], "⏳ one more pass: the code changed since")
        self.assertEqual(rows["Review standard"], "⏳ one more pass: the code changed since")

    def test_the_style_reviews_fixes_do_not_ask_for_the_first_review_again(self) -> None:
        self.built()
        self.commit(self.work, {"new": "styled\n"})
        self.status("set", "review standard", "done", "1 fix")

        rows = self.rows()
        self.assertEqual(rows["Review"], "✅ review went well")
        self.assertEqual(rows["Checks"], "⏳ run again: the code changed since")

    def test_the_docs_reviews_fixes_do_not_ask_for_the_code_reviews_again(self) -> None:
        self.built()
        self.commit(self.work, {"README.md": "clearer\n"})
        self.status("set", "review-documentation", "done", "1 fix")

        rows = self.rows()
        self.assertEqual(rows["Review"], "✅ review went well")
        self.assertEqual(rows["Review standard"], "✅ review-standard went well")
        self.assertEqual(rows["Review documentation"], "✅ 1 fix")
        steps = list(rows)
        self.assertEqual(steps[steps.index("Review standard") + 1], "Review documentation")

    def test_the_fixes_of_a_review_that_is_not_done_do_not_ask_for_an_earlier_one(self) -> None:
        self.built()
        self.status("set", "review-standard", "waiting", "pass 1 runs")
        self.commit(self.work, {"new": "styled\n"})
        self.assertEqual(self.rows()["Review"], "⏳ one more pass: the code changed since")
        self.status("set", "review-standard", "waiting", "pass 1: 1 fix, pass 2 runs")

        rows = self.rows()
        self.assertEqual(rows["Review"], "✅ review went well")
        self.assertEqual(rows["Review standard"], "⏳ pass 1: 1 fix, pass 2 runs")

        self.status("set", "review-standard", "failed", "stopped with 1 finding left")
        rows = self.rows()
        self.assertEqual(rows["Review"], "✅ review went well")
        self.assertEqual(rows["Review standard"], "❌ stopped with 1 finding left")

    def test_a_change_after_the_docs_review_asks_for_every_review_again(self) -> None:
        self.built()
        self.status("set", "review-documentation", "done", "nothing to fix")
        self.commit(self.work, {"new": "y\n"})

        again = "⏳ one more pass: the code changed since"
        rows = self.rows()
        for step in ("Review", "Review standard", "Review documentation"):
            self.assertEqual(rows[step], again)

        self.status("set", "review", "done", "nothing new")
        rows = self.rows()
        self.assertEqual(rows["Review"], "✅ nothing new")
        self.assertEqual(rows["Review standard"], again)

    def test_a_plan_with_the_old_name_of_a_step_goes_on(self) -> None:
        self.built()
        text = self.record().read_text(encoding="utf-8")
        old = text.replace('"Review standard"', '"Review style"')
        self.assertNotEqual(old, text)
        self.record().write_text(old, encoding="utf-8")

        rows = self.rows()
        self.assertEqual(rows["Review standard"], "✅ review-standard went well")
        self.assertNotIn("Review style", rows)

        self.status("set", "review-style", "done", "again")
        self.assertEqual(self.rows()["Review standard"], "✅ again")

    def test_main_merged_in_asks_for_the_checks_only(self) -> None:
        self.built()
        self.commit(self.main, {"other": "z\n"})
        self.git(self.main, "push", "-q")
        self.assertEqual(self.rows()["Merge"], "⏳ not merged yet; 1 new on main")
        self.git(self.work, "merge", "-q", "--no-edit", "main")

        rows = self.rows()
        self.assertEqual(rows["Checks"], "⏳ run again: the code changed since")
        self.assertEqual(rows["Review"], "✅ review went well")
        self.assertEqual(rows["Merge"], "⏳ not merged yet")

    def test_uncommitted_files_have_a_row(self) -> None:
        self.built()
        (self.work / "left").write_text("x", encoding="utf-8")

        self.assertEqual(self.rows()["Commit"], "⏳ 1 uncommitted file")

    def test_a_merged_plan_follows_the_push_and_ci_then_ends(self) -> None:
        self.built()
        merged = self.merged()
        self.assertIn("--commit", self.status("set", "merge", "done", fails=True))
        self.status("set", "merge", "done", "--commit", merged)
        self.git(self.main, "worktree", "remove", "--force", str(self.work))
        self.git(self.main, "branch", "-q", "-D", "feat/x")
        self.assertEqual(self.rows()["Merge"], "⏳ not pushed yet")
        self.assertEqual(self.rows()["CI"], "⏳ after the push")

        self.git(self.main, "push", "-q")
        run = {"workflowName": "CI", "status": "in_progress", "conclusion": ""}
        self.runs([run])
        self.assertEqual(self.rows()["CI"], "⏳ running")
        self.runs([{**run, "status": "completed", "conclusion": "failure"}])
        self.assertEqual(self.rows()["CI"], "❌ CI")
        self.runs(None)
        self.assertEqual(self.rows()["CI"], "⏳ not known: gh gave no answer")
        self.runs([{**run, "status": "completed", "conclusion": "success"}])
        rows = self.rows()
        self.assertEqual((rows["Merge"], rows["CI"]), (f"✅ `{merged[:8]}`", "✅ passed"))
        self.assertEqual(rows["Checks"], "✅ checks went well")

        self.git(self.main, "switch", "-q", "-c", "feat/y")
        self.script(self.main, SCRIPT, "start", "Next")
        self.assertNotIn("Better x", self.script(self.main, SCRIPT), "one that ended leaves")

    def test_a_merge_nobody_recorded_shows(self) -> None:
        self.built()
        self.git(self.main, "merge", "-q", "--no-ff", "--no-edit", "feat/x")
        self.git(self.main, "push", "-q")

        self.assertTrue(self.rows()["Merge"].startswith("✅"))

    def test_a_branch_that_only_took_main_in_is_not_merged(self) -> None:
        self.status("start", "Better x")
        self.commit(self.main, {"other": "z\n"})
        self.git(self.main, "push", "-q")
        self.git(self.work, "merge", "-q", "--ff-only", "main")

        self.assertEqual(self.rows()["Merge"], "⏳ not merged yet")

    def test_a_plan_that_is_still_built_on_the_newest_main_is_not_merged(self) -> None:
        self.status("start", "Better x")
        self.commit(self.main, {"other": "z\n"})
        self.git(self.main, "push", "-q")
        self.git(self.work, "merge", "-q", "--ff-only", "main")
        self.status("set", "implement", "waiting", "0 of 2 points")

        self.assertEqual(self.rows()["Merge"], "⏳ not merged yet")

    def test_every_plan_under_way_has_its_table(self) -> None:
        self.status("start", "Better x")
        self.git(self.main, "switch", "-q", "-c", "feat/y")
        self.script(self.main, SCRIPT, "start", "Better y")

        shown = self.status()
        self.assertIn("**Better x** (`feat/x`)", shown)
        self.assertIn("**Better y** (`feat/y`)", shown)

    def two_plans(self) -> None:
        """`feat/x` in `self.work`, and `feat/y` in `self.main`."""
        self.status("start", "Better x")
        self.git(self.main, "switch", "-q", "-c", "feat/y")
        self.script(self.main, SCRIPT, "start", "Better y")

    def test_show_without_a_branch_is_the_script_without_arguments(self) -> None:
        self.assertEqual(self.status("show"), self.status())
        self.two_plans()

        shown = self.status("show")
        self.assertEqual(shown, self.status())
        self.assertIn("**Better x**", shown)
        self.assertIn("**Better y**", shown)

    def test_show_leaves_out_the_plans_of_other_branches_and_counts_them(self) -> None:
        self.two_plans()

        shown = self.status("show", "feat/x")
        self.assertIn("**Better x**", shown)
        self.assertNotIn("Better y", shown)
        last = "1 other plan: `/implementation-status all`"
        self.assertEqual(shown.splitlines()[-2:], ["", last])

        self.git(self.main, "switch", "-q", "-c", "feat/z")
        self.script(self.main, SCRIPT, "start", "Better z")
        shown = self.status("show", "feat/x")
        last = "2 other plans: `/implementation-status all`"
        self.assertEqual(shown.splitlines()[-1], last)

    def test_show_takes_several_branches_in_their_order(self) -> None:
        self.two_plans()

        shown = self.status("show", "feat/y", "feat/x", "feat/y")
        titles = [line for line in shown.splitlines() if line.startswith("**")]
        self.assertEqual(titles, ["**Better y** (`feat/y`)", "**Better x** (`feat/x`)"])
        self.assertNotIn("other plan", shown)

    def test_show_names_a_branch_without_a_plan(self) -> None:
        self.two_plans()

        shown = self.status("show", "feat/gone", "feat/x")
        self.assertEqual(shown.splitlines()[0], "No plan is recorded for `feat/gone`.")
        self.assertIn("**Better x**", shown)
        self.assertIn("1 other plan", shown)

    def test_show_does_not_count_a_plan_that_ended(self) -> None:
        self.two_plans()
        self.git(self.main, "switch", "-q", "main")
        self.git(self.main, "branch", "-q", "-D", "feat/y")

        self.assertNotIn("other plan", self.status("show", "feat/x"))
        shown = self.status("show", "feat/y")
        self.assertIn("**Better y**", shown)
        self.assertIn("the branch is gone", shown)
        self.assertIn("1 other plan", shown)

    def test_a_plan_that_ended_is_not_counted_when_gh_gives_no_answer(self) -> None:
        self.built()
        self.status("set", "merge", "done", "--commit", self.merged())
        self.git(self.main, "push", "-q")
        self.runs([{"workflowName": "CI", "status": "completed", "conclusion": "success"}])
        self.git(self.main, "switch", "-q", "-c", "feat/y")
        self.script(self.main, SCRIPT, "start", "Better y")
        self.assertNotIn("other plan", self.status("show", "feat/y"))

        self.runs(None)
        self.assertNotIn("other plan", self.status("show", "feat/y"))

    def test_the_count_comes_after_what_the_copy_of_the_standards_says(self) -> None:
        self.two_plans()
        said = "print('a newer version waits')\n"
        self.commit(self.work, {"docs/standards/update.py": said})

        shown = self.status("show", "feat/x").splitlines()
        last = "1 other plan: `/implementation-status all`"
        self.assertEqual(shown[-3:], ["a newer version waits", "", last])

    def test_a_remote_without_an_answer_is_named_before_the_count(self) -> None:
        self.two_plans()
        self.git(self.main, "remote", "set-url", "origin", str(self.temp / "gone.git"))

        shown = self.status("show", "feat/x").splitlines()
        self.assertTrue(shown[-3].startswith("The remote gave no answer"), shown)
        self.assertIn("1 other plan", shown[-1])
        self.assertIn("The remote gave no answer", self.status())

    def test_a_step_of_its_own_and_one_that_does_not_apply(self) -> None:
        self.built()
        self.status("set", "Trial in the app", "failed", "no | window\nshown")
        self.status("set", "review-standard", "skip")

        shown = self.status()
        self.assertIn("| ❌ | Trial in the app | no \\| window shown", shown)
        self.assertNotIn("Review standard", shown)

    def test_a_skipped_style_review_vouches_for_nothing(self) -> None:
        self.built()
        self.commit(self.work, {"new": "y\n"})
        self.status("set", "review-standard", "skip")

        self.assertEqual(self.rows()["Review"], "⏳ one more pass: the code changed since")

    def test_the_main_branch_holds_no_plan(self) -> None:
        self.assertIn("--branch", self.script(self.main, SCRIPT, "start", "x", fails=True))

    def python(self, code: str) -> tuple[str, ...]:
        return ("--", sys.executable, "-c", code)

    def test_a_run_records_what_the_command_said(self) -> None:
        self.status("start", "Better x")
        self.commit(self.work, {"new": "x\n"})
        failing = self.python("print('no good'); raise SystemExit(3)")
        said = self.status("run", "checks", *failing, fails=None)
        self.assertIn("failed, exit code 3", said)
        self.assertIn("no good", said)
        self.assertTrue(self.rows()["Checks"].startswith("❌"))

        self.commit(self.work, {"new": "y\n"})
        self.assertEqual(self.rows()["Checks"], "⏳ run again: the code changed since")
        self.assertIn("passed in", self.status("run", "checks", *self.python("pass")))
        self.assertTrue(self.rows()["Checks"].startswith("✅"))

    def test_a_command_that_passes_does_not_hide_one_that_failed(self) -> None:
        self.status("start", "Better x")
        flag = self.temp / "flag"
        flaky = self.python(f"import os; raise SystemExit(not os.path.exists({str(flag)!r}))")
        self.status("run", "checks", *flaky, fails=None)
        self.status("run", "checks", *self.python("pass"))
        self.assertTrue(self.rows()["Checks"].startswith("❌"))

        flag.touch()
        self.status("run", "checks", *flaky)
        self.assertEqual(self.rows()["Checks"], "✅ 2 commands passed")

    def test_checks_said_to_run_keep_the_results_they_have(self) -> None:
        self.status("start", "Better x")
        self.status("run", "checks", *self.python("raise SystemExit(1)"), fails=None)
        self.status("set", "checks", "waiting", "the tests run")
        self.assertEqual(self.rows()["Checks"], "⏳ the tests run")

        self.status("run", "checks", *self.python("pass"))
        self.assertTrue(self.rows()["Checks"].startswith("❌"))

        self.commit(self.work, {"new": "x\n"})
        self.status("set", "checks", "waiting", "the tests run")
        self.status("run", "checks", *self.python("pass"))
        self.assertTrue(self.rows()["Checks"].startswith("✅"), "the failure was on older code")

    def test_a_failure_set_by_hand_outlives_other_commands(self) -> None:
        self.status("start", "Better x")
        self.status("set", "checks", "failed", "no window")
        self.status("run", "checks", *self.python("pass"))
        self.assertEqual(self.rows()["Checks"], "❌ no window")
        self.status("set", "checks", "waiting", "the tests run")
        self.status("run", "checks", *self.python("raise SystemExit(1)"), fails=None)
        self.assertRegex(self.rows()["Checks"], "^❌ no window; `.*` failed$")
        self.status("run", "checks", *self.python("raise SystemExit(0)"))
        self.assertTrue(self.rows()["Checks"].startswith("❌ no window; "))

        self.commit(self.work, {"new": "x\n"})
        self.status("run", "checks", *self.python("pass"))
        self.assertTrue(self.rows()["Checks"].startswith("✅"), "the failure was on older code")

    def test_a_failure_set_by_hand_outlives_a_step_said_to_run(self) -> None:
        self.status("start", "Better x")
        self.status("set", "checks", "failed", "no window")
        self.status("set", "checks", "waiting", "the tests run")
        self.status("run", "checks", *self.python("pass"))
        self.assertEqual(self.rows()["Checks"], "❌ no window")

        self.status("set", "checks", "done", "the window shows")
        self.status("run", "checks", *self.python("pass"))
        self.assertTrue(self.rows()["Checks"].startswith("✅"))

    def test_a_failure_that_an_older_script_saved_outlives_other_commands(self) -> None:
        self.status("start", "Better x")
        self.status("set", "checks", "failed", "no window")
        plan = json.loads(self.record().read_text(encoding="utf-8"))
        del plan["steps"]["Checks"]["failure"]
        self.record().write_text(json.dumps(plan), encoding="utf-8")

        self.status("run", "checks", *self.python("pass"))
        self.assertEqual(self.rows()["Checks"], "❌ no window")

        # An older script drops the failure when it saves the plan, also beside a command.
        plan = json.loads(self.record().read_text(encoding="utf-8"))
        del plan["steps"]["Checks"]["failure"]
        self.record().write_text(json.dumps(plan), encoding="utf-8")
        self.status("run", "checks", *self.python("print()"))
        self.assertEqual(self.rows()["Checks"], "❌ no window")

    def test_a_run_needs_committed_code(self) -> None:
        self.status("start", "Better x")
        (self.work / "left").write_text("x", encoding="utf-8")

        said = self.status("run", "checks", *self.python("pass"), fails=True)
        self.assertIn("commit first", said)

    def record(self) -> Path:
        return self.main / ".git/implement-status/feat%2Fx.json"

    def test_a_plan_that_an_older_script_saved_is_read(self) -> None:
        tip = self.commit(self.work, {"new": "x\n"})
        step = {"state": "done", "note": "went well", "commit": tip}
        plan = {
            "title": "Better x",
            "branch": "feat/x",
            "start": self.git(self.main, "rev-parse", "HEAD"),
            "changed": "2026-01-01T00:00:00+00:00",
            "steps": {"Implement": step, "Checks": {**step, "runs": {"just check": True}}},
        }
        self.record().parent.mkdir()
        self.record().write_text(json.dumps(plan), encoding="utf-8")

        self.assertEqual(self.rows()["Checks"], "✅ went well")
        self.status("run", "checks", *self.python("pass"))
        self.assertEqual(self.rows()["Checks"], "✅ 2 commands passed")

    def test_an_older_script_can_read_what_is_saved(self) -> None:
        self.status("start", "Better x")
        self.status("set", "implement", "done", "all")
        self.status("run", "checks", *self.python("pass"))
        saved = json.loads(self.record().read_text(encoding="utf-8"))

        self.assertNotIn("ended", saved)
        # It takes a step without `runs` for one that was set by hand.
        self.assertEqual(set(saved["steps"]["Implement"]), {"state", "note", "commit"})
        self.assertEqual(
            set(saved["steps"]["Checks"]), {"state", "note", "commit", "runs", "passed"}
        )

    def test_a_record_that_cannot_be_read_is_named(self) -> None:
        self.status("start", "Better x")
        self.status("run", "checks", *self.python("pass"))
        plan = json.loads(self.record().read_text(encoding="utf-8"))
        checks = plan["steps"]["Checks"]
        damaged = [
            "{",
            {"title": "Better x"},
            {**plan, "steps": None},
            {**plan, "steps": [1]},
            {**plan, "ended": "no"},
            *(
                {**plan, "steps": {"Checks": {**checks, **change}}}
                for change in (
                    {"runs": ["x"]},
                    {"runs": {"x": "yes"}},
                    {"passed": {"x": 1}},
                    {"limited": 1},
                    {"failure": 1},
                )
            ),
        ]
        for one in damaged:
            with self.subTest(one):
                text = one if isinstance(one, str) else json.dumps(one)
                self.record().write_text(text, encoding="utf-8")
                self.assertIn("feat%2Fx.json holds no plan", self.status(fails=True))
                self.status("set", "review", "done", fails=True)
                self.assertEqual(self.record().read_text(encoding="utf-8"), text)

        self.record().write_bytes(b"\xff")
        self.assertIn("feat%2Fx.json holds no plan", self.status(fails=True))

    def written_days_ago(self, days: int) -> None:
        at = time.time() - days * 24 * 3600
        os.utime(self.record(), (at, at))

    def test_a_new_plan_clears_those_that_ended_long_ago(self) -> None:
        self.status("start", "Better x")
        plan = json.loads(self.record().read_text(encoding="utf-8"))
        log = self.record().with_name("feat%2Fx.checks.log")
        log.touch()
        self.git(self.main, "switch", "-q", "-c", "feat/y")

        def kept(*, days: int, ended: bool) -> bool:
            self.record().write_text(json.dumps({**plan, "ended": ended}), encoding="utf-8")
            self.written_days_ago(days)
            self.script(self.main, SCRIPT, "start", "Next")
            self.assertEqual(self.record().exists(), log.exists())
            return self.record().exists()

        self.assertTrue(kept(days=29, ended=True))
        self.assertTrue(kept(days=99, ended=False))
        self.assertFalse(kept(days=31, ended=True))

    def test_a_plan_that_another_process_reads_is_cleared_after_it(self) -> None:
        self.status("start", "Better x")
        plan = json.loads(self.record().read_text(encoding="utf-8"))
        self.record().write_text(json.dumps({**plan, "ended": True}), encoding="utf-8")
        self.written_days_ago(31)
        self.git(self.main, "switch", "-q", "-c", "feat/y")

        with self.record().open(encoding="utf-8") as reader:
            # Windows deletes no file that is open.
            Timer(2, reader.close).start()
            self.script(self.main, SCRIPT, "start", "Next")
        self.assertFalse(self.record().exists())

    def test_a_plan_that_an_older_script_deletes_meanwhile_stops_no_start(self) -> None:
        self.status("start", "Better x")
        plan = json.loads(self.record().read_text(encoding="utf-8"))
        self.record().write_text(json.dumps({**plan, "ended": True}), encoding="utf-8")
        self.git(self.main, "switch", "-q", "-c", "feat/y")
        # The record goes between the look at the plan and the look at the file's time.
        with (self.tools / "sitecustomize.py").open("a", encoding="utf-8") as python_start:
            python_start.write(
                "stat = Path.stat\n"
                "def late(self, **options):\n"
                "    if self.name == 'feat%2Fx.json':\n"
                "        self.unlink(missing_ok=True)\n"
                "    return stat(self, **options)\n"
                "Path.stat = late\n"
            )
        self.script(self.main, SCRIPT, "start", "Next")

        self.assertFalse(self.record().exists())
        self.assertIn("**Next**", self.script(self.main, SCRIPT, "show", "feat/y"))

    def test_a_plan_is_kept_from_its_end_on(self) -> None:
        self.built()
        self.git(self.main, "merge", "-q", "--no-ff", "--no-edit", "feat/x")
        self.git(self.main, "push", "-q")
        self.runs([{"workflowName": "CI", "status": "completed", "conclusion": "success"}])
        self.written_days_ago(31)
        self.status("show", "feat/x")

        self.git(self.main, "switch", "-q", "-c", "feat/y")
        self.script(self.main, SCRIPT, "start", "Next")
        self.assertIn("**Better x**", self.status("show", "feat/x"))

    def test_commands_at_the_same_time_lose_no_step(self) -> None:
        self.status("start", "Better x")
        steps = [f"Step {number}" for number in range(8)]
        with ThreadPoolExecutor(len(steps)) as pool:
            list(pool.map(lambda step: self.status("set", step, "done"), steps))
        self.assertLessEqual(set(steps), set(self.rows()))

        runs = [f"Run {number}" for number in range(8)]
        with ThreadPoolExecutor(len(runs)) as pool:
            list(pool.map(lambda step: self.status("run", step, *self.python("pass")), runs))
        self.assertLessEqual({*steps, *runs}, set(self.rows()))

    def test_the_last_plan_that_ended_stays_the_last(self) -> None:
        self.two_plans()
        self.git(self.main, "switch", "-q", "main")
        self.git(self.main, "worktree", "remove", "--force", str(self.work))
        self.git(self.main, "branch", "-q", "-D", "feat/x", "feat/y")

        for _ in range(3):
            self.assertIn("**Better y**", self.script(self.main, SCRIPT))

    def test_show_keeps_what_is_recorded_while_it_asks_for_ci(self) -> None:
        self.built()
        self.status("set", "merge", "done", "--commit", self.merged())
        self.git(self.main, "push", "-q")
        run = {"workflowName": "CI", "status": "completed", "conclusion": "success"}
        late = [PYTHON, str(ROOT / SCRIPT), "set", "trial", "done", "went well"]
        (self.tools / "gh.py").write_text(
            f"import subprocess\nsubprocess.run({late!r}, cwd={str(self.work)!r}, check=True, "
            "timeout=60)\n"
            f"print({json.dumps([run])!r})",
            encoding="utf-8",
        )
        self.status("show", "feat/x")

        self.runs([run])
        self.assertEqual(self.rows()["trial"], "✅ went well")
        self.assertTrue(json.loads(self.record().read_text(encoding="utf-8"))["ended"])

    def test_a_change_that_git_cannot_compare_needs_a_new_review(self) -> None:
        self.git(self.work, "checkout", "-q", "--orphan", "feat/apart")
        self.commit(self.work, {"code": "apart\n"})
        self.status("start", "Apart")
        self.status("set", "review", "done", "nothing found")
        self.assertEqual(self.rows()["Review"], "✅ nothing found")

        self.commit(self.work, {"code": "changed\n"})

        self.assertEqual(self.rows()["Review"], "⏳ one more pass: the code changed since")

    def test_a_merge_that_git_cannot_read_does_not_end_the_plan(self) -> None:
        self.status("start", "Better x")
        self.status("set", "merge", "done", "--commit", "HEAD")
        plan = json.loads(self.record().read_text(encoding="utf-8"))
        plan["steps"]["Merge"]["commit"] = "0" * 40
        self.record().write_text(json.dumps(plan), encoding="utf-8")

        self.assertEqual(self.rows()["CI"], "⏳ not known: git cannot read 00000000")
        self.assertFalse(json.loads(self.record().read_text(encoding="utf-8")).get("ended", False))
