import os
import sys
from pathlib import Path
from unittest import mock

from repos import ROOT, RepoTest

sys.path.insert(0, str(ROOT / "skills/implementation"))

import merge
from commands import (
    SECONDS,
    Branch,
    Commit,
)

SCRIPT = "skills/implementation/merge.py"
STATUS = "skills/implementation-status/implementation_status.py"


class MergeTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.project({"code": "old\n"})
        self.commit(self.work, {"code": "new\n"}, "Better code\n\nIt is better.")

    def merge(self, *args: str, fails: bool = False) -> str:
        return self.script(self.main, SCRIPT, "feat/x", *args, fails=fails)

    def on_remote(self) -> str:
        return self.git(self.remote, "log", "--format=%s", "main")

    def assert_untouched(self) -> None:
        self.assertEqual(self.on_remote(), "change")
        self.assertEqual(self.git(self.main, "log", "--format=%s"), "change")
        self.assertTrue(self.work.exists())

    def test_the_branch_becomes_one_pushed_commit_and_leaves(self) -> None:
        said = self.merge()

        self.assertIn("Removed the branch and its worktree", said)
        self.assertEqual(self.on_remote(), "Better code\nchange")
        self.assertEqual(
            self.git(self.main, "log", "-1", "--format=%B"), "Better code\n\nIt is better."
        )
        self.assertEqual((self.main / "code").read_text(encoding="utf-8"), "new\n")
        self.assertEqual(self.git(self.main, "status", "--porcelain"), "")
        self.assertEqual(self.git(self.main, "branch", "--format=%(refname:short)"), "main")
        self.assertFalse(self.work.exists())

    def test_it_runs_from_the_branchs_own_folder(self) -> None:
        said = self.script(self.work, SCRIPT, "feat/x")

        self.assertIn("is gone: move to another one", said)
        self.assertFalse(self.work.exists())

    def test_several_commits_need_a_message(self) -> None:
        self.commit(self.work, {"more": "x\n"}, "Fix it")
        self.assertIn("2 commits", self.merge(fails=True))
        self.assert_untouched()

        text = self.temp / "message"
        text.write_text("Better code, whole\n", encoding="utf-8")
        self.merge("-F", str(text))
        self.assertEqual(self.on_remote(), "Better code, whole\nchange")

    def test_uncommitted_files_stop_it(self) -> None:
        for folder in (self.work, self.main):
            left = folder / "left"
            left.write_text("x", encoding="utf-8")
            self.assertIn("uncommitted files", self.merge(fails=True))
            left.unlink()
        self.assert_untouched()

    def test_a_default_branch_that_moved_stops_it(self) -> None:
        other = self.temp / "other"
        self.git(self.temp, "clone", "-q", str(self.remote), str(other))
        self.commit(other, {"theirs": "x\n"}, "Theirs")
        self.git(other, "push", "-q")

        self.assertIn("1 commit(s) the branch lacks", self.merge(fails=True))
        self.git(self.work, "merge", "-q", "--no-edit", "origin/main")
        self.merge()
        self.assertEqual(self.on_remote(), "Better code\nTheirs\nchange")
        self.assertTrue((self.main / "theirs").exists())

    def test_unpushed_commits_of_the_default_branch_stop_it(self) -> None:
        self.commit(self.main, {"mine": "x\n"})

        self.assertIn("not pushed", self.merge(fails=True))
        self.assertTrue(self.work.exists())

    def test_a_refused_push_changes_nothing(self) -> None:
        hook = self.remote / "hooks/pre-receive"
        hook.write_text("#!/bin/sh\necho closed\nexit 1\n", encoding="utf-8")
        hook.chmod(0o755)

        self.assertIn("closed", self.merge(fails=True))
        self.assert_untouched()

    def cannot_record(self, spoil: str) -> None:
        """Merges, with a command for `sh` that spoils the plan's record during the push."""
        self.script(self.work, STATUS, "set", "implement", "done", "all")
        record = self.main / ".git/implement-status/feat%2Fx.json"
        hook = self.remote / "hooks/post-receive"
        hook.write_text(f"#!/bin/sh\nrecord='{record.as_posix()}'\n{spoil}\n", encoding="utf-8")
        hook.chmod(0o755)

        self.assertIn("record the merge: ", self.merge("--unfinished"))
        self.assertFalse(self.work.exists())

    def test_a_merge_with_a_damaged_record_still_cleans_up(self) -> None:
        self.cannot_record("echo '{' > \"$record\"")

    def test_a_merge_with_a_record_that_no_one_can_open_still_cleans_up(self) -> None:
        self.cannot_record('rm "$record"; mkdir "$record"')

    def test_a_step_that_is_not_done_stops_it(self) -> None:
        self.script(self.work, STATUS, "set", "implement", "done", "all")
        self.assertIn("Checks: not recorded", self.merge(fails=True))
        self.assert_untouched()

        self.merge("--unfinished")
        self.assertIn("| ✅ | Merge ", self.script(self.main, STATUS))

    def test_ci_that_has_not_run_does_not_stop_it(self) -> None:
        self.commit(self.work, {".github/workflows/ci.yml": "on: push\n"}, "Add CI")
        for step in ("implement", "checks", "review", "review-standard"):
            self.script(self.work, STATUS, "set", step, "done")
        self.assertIn("| ⏳ | CI ", self.script(self.work, STATUS))
        text = self.temp / "message"
        text.write_text("Better code\n", encoding="utf-8")

        self.assertIn("and pushed it", self.merge("-F", str(text)))

    def test_a_branch_of_the_only_checkout_goes_back_to_main(self) -> None:
        self.git(self.main, "worktree", "remove", str(self.work))
        self.git(self.main, "switch", "-q", "feat/x")
        self.merge()

        self.assertEqual(self.git(self.main, "branch", "--show-current"), "main")
        self.assertEqual((self.main / "code").read_text(encoding="utf-8"), "new\n")
        self.assertEqual(self.git(self.main, "branch", "--format=%(refname:short)"), "main")

    def test_what_is_left_is_said(self) -> None:
        self.git(self.work, "push", "-q", "origin", "feat/x")

        self.assertIn("origin still has the branch feat/x", self.merge())

    def test_a_worktree_that_cannot_go_does_not_hide_the_merge(self) -> None:
        self.git(self.main, "worktree", "lock", str(self.work))
        said = self.merge()

        self.assertIn("and pushed it", said)
        self.assertIn("Left to do by hand", said)
        self.assertEqual(self.on_remote(), "Better code\nchange")
        self.assertTrue(self.work.exists())

    def test_a_worktree_with_a_large_build_folder_has_time_to_go(self) -> None:
        self.addCleanup(os.chdir, Path.cwd())
        branch, name = Branch("feat/x"), Branch("main")
        folders = {name: self.main, branch: self.work}
        with mock.patch.object(merge, "need") as need:
            left = merge.clean_up(branch, name, Commit("0" * 40), self.main, folders)

        self.assertEqual(left, [])
        limits = {call.args[1:3]: call.kwargs["seconds"] for call in need.call_args_list}
        self.assertGreaterEqual(limits["worktree", "remove"], 5 * SECONDS)

    def test_a_message_file_that_is_missing(self) -> None:
        self.assertIn("cannot be read", self.merge("-F", "nowhere", fails=True))
        self.assert_untouched()

    def test_no_such_branch(self) -> None:
        self.assertIn("no branch main", self.script(self.main, SCRIPT, "main", fails=True))
