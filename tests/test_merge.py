import os
import shutil
import stat
import sys
from collections.abc import Callable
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
LOCAL = "commits that its remote does not have:\n"
STATUS = "skills/implementation-status/implementation_status.py"


def delete_read_only(delete: Callable[[str], object], path: str, _: object) -> None:
    """Git makes its files read-only, and Windows does not delete those."""
    Path(path).chmod(stat.S_IWRITE)
    delete(path)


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

    def with_submodules(self) -> Path:
        """Gives the branch a submodule in `libs/outer`, which has one in `inner`. Returns the
        folder of the first."""
        # Git clones no submodule from a folder without this.
        settings = self.temp / "gitconfig"
        settings.write_text('[protocol "file"]\n\tallow = always\n', encoding="utf-8")
        self.env["GIT_CONFIG_GLOBAL"] = str(settings)
        for name in ("inner", "outer"):
            self.commit(self.repo(name), {"text": "one\n", ".gitignore": "built\n"})
        self.git(self.temp / "outer", "submodule", "add", "-q", "../inner", "inner")
        self.git(self.temp / "outer", "commit", "-q", "-m", "inner")
        source = (self.temp / "outer").as_posix()
        self.git(self.work, "submodule", "add", "-q", source, "libs/outer")
        self.git(self.work, "submodule", "update", "-q", "--init", "--recursive")
        self.git(self.work, "commit", "-q", "--amend", "--no-edit")
        return self.work / "libs/outer"

    def assert_kept(self, *reasons: str) -> str:
        said = self.merge()
        self.assertIn("and pushed it", said)
        for reason in ("stays, because its removal could lose work", *reasons):
            self.assertIn(reason, said)
        self.assertTrue((self.work / "libs/outer/text").exists())
        self.assertIn("feat/x", self.git(self.main, "branch"))
        return said

    def test_a_worktree_with_submodules_leaves(self) -> None:
        outer = self.with_submodules()
        for folder in (outer, outer / "inner"):
            (folder / "built").write_text("x", encoding="utf-8")

        self.assertIn("Removed the branch and its worktree", self.merge())
        self.assertFalse(self.work.exists())
        self.assertEqual(self.git(self.main, "branch", "--format=%(refname:short)"), "main")
        self.assertEqual(self.git(self.main, "worktree", "list").count("\n"), 0)

    def test_a_worktree_with_uncommitted_files_in_a_submodule_stays(self) -> None:
        outer = self.with_submodules()
        # So that git does not report these files before the merge.
        self.git(self.work, "config", "diff.ignoreSubmodules", "all")
        (outer / "text").write_text("two\n", encoding="utf-8")
        (outer / "inner/new").write_text("x", encoding="utf-8")

        self.assert_kept(
            "libs/outer has uncommitted files:\nM text",
            "libs/outer/inner has uncommitted files:\n?? new",
        )

    def test_a_worktree_with_a_submodules_only_copy_of_a_commit_stays(self) -> None:
        outer = self.with_submodules()
        for folder in (outer, outer / "inner"):
            before = self.git(folder, "rev-parse", "HEAD")
            self.commit(folder, {"text": "two\n"})
            self.git(folder, "branch", "mine")
            self.git(folder, "checkout", "-q", "--detach", before)
            self.git(folder, "submodule", "update", "-q")

        self.assert_kept(
            f"libs/outer has {LOCAL}",
            f"libs/outer/inner has {LOCAL}",
        )

    def test_a_worktree_with_a_submodules_commit_on_no_branch_stays(self) -> None:
        outer = self.with_submodules()
        self.git(outer, "checkout", "-q", "--detach")
        for number in range(12):
            self.commit(outer, {"text": f"{number}\n"}, f"Step {number}")
        self.git(self.work, "submodule", "update", "-q")

        said = self.assert_kept(f"libs/outer has {LOCAL}")
        self.assertIn("Step 11\n", said)
        self.assertIn("and 2 more", said)

    def test_a_worktree_with_uncommitted_files_that_git_status_hides_stays(self) -> None:
        outer = self.with_submodules()
        self.commit(self.temp / "outer", {"text": "newer\n"})
        self.git(outer, "fetch", "-q")
        self.git(outer, "checkout", "-q", "--detach", "origin/main")
        self.git(self.work, "config", "diff.ignoreSubmodules", "all")
        self.git(self.work, "config", "status.showUntrackedFiles", "no")
        (self.work / "new").write_text("x", encoding="utf-8")

        self.assert_kept("the worktree has uncommitted files:\nM libs/outer\n?? new")

    def test_a_worktree_with_a_stash_in_a_submodule_stays(self) -> None:
        outer = self.with_submodules()
        (outer / "inner/text").write_text("two\n", encoding="utf-8")
        self.git(outer / "inner", "stash", "-q")

        self.assertRegex(self.assert_kept(), rf"libs/outer/inner has {LOCAL}(.+\n)?.+ WIP on")

    def test_a_worktree_with_commits_of_a_submodule_without_its_folder_stays(self) -> None:
        outer = self.with_submodules()
        self.commit(outer / "inner", {"text": "two\n"})
        self.git(self.work, "submodule", "deinit", "-q", "--force", "libs/outer")

        said = self.merge()
        self.assertIn(f"inner has {LOCAL}", said)
        self.assertTrue(self.work.exists())

    def test_commits_that_the_remote_of_a_submodule_has_do_not_keep_the_worktree(self) -> None:
        outer = self.with_submodules()
        source = self.temp / "outer"
        self.git(source, "switch", "-q", "--detach")
        self.commit(source, {"text": "released\n"})
        self.git(source, "tag", "-a", "v1", "-m", "v1")
        self.git(source, "switch", "-q", "main")
        self.git(outer, "fetch", "-q", "--tags")
        self.git(outer, "checkout", "-q", "v1")
        self.commit(self.work, {}, "Use the release")
        text = self.temp / "message"
        text.write_text("Better code\n", encoding="utf-8")

        self.assertIn("Removed the branch and its worktree", self.merge("-F", str(text)))

    def test_a_remote_that_git_cannot_read_leaves_a_doubt(self) -> None:
        outer = self.with_submodules()
        self.git(outer, "checkout", "-q", "--detach")
        self.commit(outer, {"text": "two\n"}, "Mine")
        self.git(self.work, "submodule", "update", "-q")
        self.git(outer, "remote", "set-url", "origin", str(self.temp / "gone"))

        said = self.assert_kept("libs/outer has commits that its remote may not have:\n")
        self.assertIn("git cannot read the remote of libs/outer", said)

    def test_a_shallow_submodule_does_not_keep_the_worktree(self) -> None:
        outer = self.with_submodules()
        self.commit(self.temp / "outer", {"text": "newer\n"})
        self.git(self.work, "submodule", "deinit", "-q", "--force", "libs/outer")
        repository = Path(self.git(self.work, "rev-parse", "--absolute-git-dir"), "modules")
        shutil.rmtree(repository, onerror=delete_read_only)
        source = f"file://{'/' if os.name == 'nt' else ''}{(self.temp / 'outer').as_posix()}"
        self.git(self.temp / "outer", "config", "uploadpack.allowAnySHA1InWant", "true")
        self.git(self.work, "config", "submodule.libs/outer.url", source)
        self.git(self.work, "submodule", "update", "-q", "--init", "--depth", "1")
        self.assertEqual(self.git(outer, "rev-parse", "--is-shallow-repository"), "true")

        self.assertIn("Removed the branch and its worktree", self.merge())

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
