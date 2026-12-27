"""Finds the work that is lost when git removes a worktree with submodules.

Git refuses to remove such a worktree without `--force`, and with it, git checks nothing. The
repository of each submodule is deleted with the worktree, because it is in the worktree's own
folder under `.git/worktrees`.
"""

import sys
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "shared"))

from commands import (  # ruff: ignore[module-import-not-at-top-of-file] the path is set above
    Commit,
    Stop,
    need,
)

SUBMODULE_MODE = "160000"
# How many commits of a submodule to list.
SHOWN = 10


@dataclass(frozen=True)
class Submodules:
    """Those of a worktree, nested ones too."""

    # Each folder that has files checked out.
    folders: tuple[Path, ...]
    # Each repository with its name. A repository can remain after the submodule's folder is gone.
    repositories: Mapping[Path, str]


@dataclass(frozen=True)
class LocalCommits:
    """Each commit as its short hash and its subject."""

    commits: tuple[str, ...]
    # False if git cannot read a remote, which may have some of them.
    is_certain: bool


def submodules_of(worktree: Path) -> Submodules | None:
    """The worktree's submodules, or `None` if git can remove it without `--force`."""
    folders = tuple(checked_out(worktree))
    names = {git_dir(folder): folder.relative_to(worktree).as_posix() for folder in folders}
    own = git_dir(worktree)
    if not folders and not (own / "modules").is_dir():
        return None
    for start in (own, *names):
        for repository in repositories_in(start / "modules"):
            names.setdefault(repository, repository.relative_to(start / "modules").as_posix())
    return Submodules(folders, names)


def checked_out(folder: Path) -> Iterator[Path]:
    for entry in need("git", "ls-files", "-s", "-z", cwd=folder).split("\0"):
        about, _, path = entry.partition("\t")
        if about.startswith(SUBMODULE_MODE) and (folder / path / ".git").exists():
            yield folder / path
            yield from checked_out(folder / path)


def git_dir(folder: Path) -> Path:
    return Path(need("git", "rev-parse", "--absolute-git-dir", cwd=folder)).resolve()


def repositories_in(modules: Path) -> Iterator[Path]:
    """The repositories in a folder `modules` of git. The name of a submodule can have slashes."""
    if not modules.is_dir():
        return
    for folder in modules.iterdir():
        if (folder / "HEAD").is_file():
            yield folder.resolve()
            yield from repositories_in(folder / "modules")
        elif folder.is_dir():
            yield from repositories_in(folder)


def work_in(worktree: Path, submodules: Submodules) -> list[str]:
    """What the removal of the worktree could lose, as one text for each problem found."""
    work = []
    for folder in (worktree, *submodules.folders):
        # The loop checks each submodule's own files. For the parent, git then only reports a
        # submodule that is not at the commit that the parent records.
        options = ("--untracked-files=normal", "--ignore-submodules=dirty")
        if files := need("git", "status", "--porcelain", *options, cwd=folder):
            name = "the worktree" if folder == worktree else folder.relative_to(worktree).as_posix()
            work.append(f"{name} has uncommitted files:\n{files}")
    for repository, name in submodules.repositories.items():
        found = local_commits(repository)
        if found.commits:
            shown = "\n".join(found.commits[:SHOWN])
            hidden = len(found.commits) - SHOWN
            more = f"\nand {hidden} more" if hidden > 0 else ""
            what = "its remote does not have" if found.is_certain else "its remote may not have"
            work.append(f"{name} has commits that {what}:\n{shown}{more}")
            if not found.is_certain:
                work.append(f"git cannot read the remote of {name} to check them")
    return work


def in_repository(repository: Path, *args: str, stdin: str | None = None) -> str:
    # Without a folder given, git stops if the one in the repository's settings is gone.
    place = (f"--git-dir={repository}", f"--work-tree={repository}")
    return need("git", *place, *args, cwd=repository, stdin=stdin)


def local_commits(repository: Path) -> LocalCommits:
    """The commits that only this repository has, as far as its remotes show, with the stashes."""
    shallow = repository / "shallow"
    # A shallow clone ends at commits that come from the remote.
    lines = shallow.read_text(encoding="utf-8").split() if shallow.exists() else []
    fetched = [Commit(line) for line in lines]
    commits, is_certain = commits_without(repository, fetched), True
    if commits:
        # A tag's commit can be on no branch. Only the remote says which tags it has.
        for remote in in_repository(repository, "remote").splitlines():
            try:
                listed = in_repository(repository, "ls-remote", remote)
            except Stop:
                is_certain = False
            else:
                fetched += [Commit(line.split()[0]) for line in listed.splitlines()]
        commits = commits_without(repository, fetched)
    return LocalCommits(commits, is_certain=is_certain)


def commits_without(repository: Path, fetched: list[Commit]) -> tuple[str, ...]:
    # `git submodule update` leaves a commit that is on no branch to the reflog.
    refs = ("--all", "--reflog", "--not", "--remotes")
    known = "".join(f"^{commit}\n" for commit in fetched)
    command = ("log", "--topo-order", "--format=%h %s", "--ignore-missing", *refs, "--stdin")
    return tuple(in_repository(repository, *command, stdin=known).splitlines())
