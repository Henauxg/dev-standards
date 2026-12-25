import json
import os
import sys

from repos import RepoTest

SCRIPT = "skills/implementation-status/implementation_status.py"
WORKFLOW = {".github/workflows/ci.yml": "on: push\n"}


class StatusTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.project({"code": "".join(f"{line}\n" for line in range(30)), **WORKFLOW})
        self.runs([])

    def runs(self, runs: list[dict] | None) -> None:
        """Puts a `gh` first on the path that lists these runs, or fails without any."""
        tools = self.temp / "tools"
        tools.mkdir(exist_ok=True)
        answer = tools / "answer.py"
        body = "raise SystemExit(1)" if runs is None else f"print({json.dumps(runs)!r})"
        answer.write_text(body, encoding="utf-8")
        gh = tools / "gh"
        gh.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{answer}"\n', encoding="utf-8")
        gh.chmod(0o755)
        self.env["PATH"] = f"{tools}{os.pathsep}{os.environ['PATH']}"

    def status(self, *args: str, fails: bool = False) -> str:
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
        for step in ("implement", "checks", "review", "review-style"):
            self.status("set", step, "done", f"{step} went well")

    def merged(self) -> str:
        self.git(self.main, "merge", "-q", "--squash", "feat/x")
        return self.commit(self.main, {}, "Better x")

    def test_nothing_recorded_shows_no_table(self) -> None:
        self.assertEqual(self.status(), "No implementation is recorded in this repository.")

    def test_a_new_plan_waits_for_every_step(self) -> None:
        self.status("start", "Better x")

        waits = dict.fromkeys(
            ["Implement", "Checks", "Review", "Review style", "Merge"], "⏳ not started"
        )
        self.assertEqual(self.rows(), {**waits, "CI": "⏳ after the push"})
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
        self.assertEqual(rows["Review style"], "⏳ one more pass: the code changed since")

    def test_the_style_reviews_fixes_do_not_ask_for_the_first_review_again(self) -> None:
        self.built()
        self.commit(self.work, {"new": "styled\n"})
        self.status("set", "review style", "done", "1 fix")

        rows = self.rows()
        self.assertEqual(rows["Review"], "✅ review went well")
        self.assertEqual(rows["Checks"], "⏳ run again: the code changed since")

    def test_main_merged_in_asks_for_the_checks_only(self) -> None:
        self.built()
        self.commit(self.main, {"other": "z\n"})
        self.git(self.main, "push", "-q")
        self.assertEqual(self.rows()["Merge"], "⏳ not started; 1 new on main")
        self.git(self.work, "merge", "-q", "--no-edit", "main")

        rows = self.rows()
        self.assertEqual(rows["Checks"], "⏳ run again: the code changed since")
        self.assertEqual(rows["Review"], "✅ review went well")
        self.assertEqual(rows["Merge"], "⏳ not started")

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

        self.assertEqual(self.rows()["Merge"], "⏳ not started")

    def test_every_plan_under_way_has_its_table(self) -> None:
        self.status("start", "Better x")
        self.git(self.main, "switch", "-q", "-c", "feat/y")
        self.script(self.main, SCRIPT, "start", "Better y")

        shown = self.status()
        self.assertIn("**Better x** (`feat/x`)", shown)
        self.assertIn("**Better y** (`feat/y`)", shown)

    def test_a_step_of_its_own_and_one_that_does_not_apply(self) -> None:
        self.built()
        self.status("set", "Trial in the app", "failed", "no | window\nshown")
        self.status("set", "review-style", "skip")

        shown = self.status()
        self.assertIn("| ❌ | Trial in the app | no \\| window shown", shown)
        self.assertNotIn("Review style", shown)

    def test_a_skipped_style_review_vouches_for_nothing(self) -> None:
        self.built()
        self.commit(self.work, {"new": "y\n"})
        self.status("set", "review-style", "skip")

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

    def test_a_run_needs_committed_code(self) -> None:
        self.status("start", "Better x")
        (self.work / "left").write_text("x", encoding="utf-8")

        said = self.status("run", "checks", *self.python("pass"), fails=True)
        self.assertIn("commit first", said)


if __name__ == "__main__":
    import unittest

    unittest.main()
