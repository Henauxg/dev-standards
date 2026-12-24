"""Says what a review covers: the files that changed, the crates they are in, and the crates that
depend on those.

    python scope.py [target]

The target is what `/review` takes: nothing for the current branch, with what is not committed; a
pull request's number or URL; a path, for all of its files; a branch; or a range, such as `a..b`.
"""

import argparse
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "shared"))

from commands import Stop, ask, commit_of, main_branch, need  # noqa: E402

PULL_REQUEST = re.compile(r"(?:https?://\S+/pull/)?#?(\d+)(?:/\S*)?")
STATES = {"A": "added", "D": "deleted", "R": "renamed", "C": "copied"}


@dataclass
class File:
    path: str
    state: str
    # How many lines are new or changed.
    added: int = 0


@dataclass(frozen=True)
class Crate:
    name: str
    folder: Path


@dataclass
class Scope:
    title: str
    # How to read the changes, for a target that has any.
    diff: str | None
    # The commit under review, or `None` for the files as they are in this folder.
    head: str | None
    files: list[File]
    crates: list[Crate] = field(default_factory=list)
    dependents: list[Crate] = field(default_factory=list)


def find(target: str | None) -> Scope:
    root = Path(need("git", "rev-parse", "--show-toplevel"))
    scope = files_under_review(target, root)
    scope.crates, scope.dependents = crates_of(scope.files, root)
    return scope


# The files


def files_under_review(target: str | None, root: Path) -> Scope:
    if target is None:
        main = main_branch()
        base = need("git", "merge-base", "HEAD", main)
        files = changes(root, base) + untracked(root)
        return Scope(f"The current branch since {main}", f"git diff {base[:12]}", None, files)
    if Path(target).exists():
        return Scope(f"All of {target}", None, None, all_of(target, root))
    if pull_request := PULL_REQUEST.fullmatch(target):
        return of_pull_request(pull_request[1], root)
    if ".." in target:
        old, dots, new = target.partition("..." if "..." in target else "..")
        base, head = existing(old or "HEAD"), existing(new or "HEAD")
        if dots == "...":
            base = need("git", "merge-base", base, head)
        return between(target, base, head, root)
    head = existing(target)
    main = main_branch()
    return between(f"{target} since {main}", need("git", "merge-base", main, head), head, root)


def existing(name: str) -> str:
    commit = commit_of(name)
    if commit is None:
        raise Stop(f"{name} is no path, pull request, branch or commit")
    return commit


def between(title: str, base: str, head: str, root: Path) -> Scope:
    diff = f"git diff {base[:12]} {head[:12]}"
    return Scope(title, diff, head, changes(root, base, head))


def of_pull_request(number: str, root: Path) -> Scope:
    about = json.loads(need("gh", "pr", "view", number, "--json", "baseRefName,title"))
    need("git", "fetch", "-q", "origin", about["baseRefName"])
    main = need("git", "rev-parse", "FETCH_HEAD")
    need("git", "fetch", "-q", "origin", f"pull/{number}/head")
    head = need("git", "rev-parse", "FETCH_HEAD")
    title = f"Pull request {number}, {about['title']}"
    return between(title, need("git", "merge-base", main, head), head, root)


def changes(root: Path, *commits: str) -> list[File]:
    diff = ("git", "diff", "--no-ext-diff", "-M", "-z")
    files = []
    entries = iter(need(*diff, "--name-status", *commits, cwd=root).split("\0"))
    for state in entries:
        if state:
            path = next(entries)
            if state[0] in "RC":
                path = next(entries)
            files.append(File(path, STATES.get(state[0], "changed")))
    # Both lists hold the same files, in the same order.
    counts = [
        entry.split("\t")[0]
        for entry in need(*diff, "--numstat", *commits, cwd=root).split("\0")
        if entry.count("\t") >= 2
    ]
    for file, count in zip(files, counts, strict=True):
        file.added = int(count) if count.isdigit() else 0  # A binary file has no lines.
    return files


def untracked(root: Path) -> list[File]:
    listed = need("git", "ls-files", "--others", "--exclude-standard", "-z", cwd=root)
    return [File(path, "untracked") for path in listed.split("\0") if path]


def all_of(target: str, root: Path) -> list[File]:
    listed = need(
        "git", "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--full-name", target
    )
    paths = sorted({path for path in listed.split("\0") if path and (root / path).exists()})
    return [File(path, "whole") for path in paths]


# The crates


def crates_of(files: list[File], root: Path) -> tuple[list[Crate], list[Crate]]:
    """The crates the files are in, and those that depend on them, straight or through others."""
    touched: dict[Path, Crate] = {}
    known: dict[Path, Crate] = {}
    needs: dict[Path, set[Path]] = {}
    for manifest in sorted({found for file in files if (found := manifest_of(file, root))}):
        if manifest.parent not in known:
            read_workspace(manifest, known, needs)
        # The manifest of a workspace may hold no crate itself.
        if manifest.parent in known:
            touched[manifest.parent] = known[manifest.parent]
    dependents: dict[Path, Crate] = {}
    grew = True
    while grew:
        reached = touched.keys() | dependents.keys()
        new = [folder for folder, on in needs.items() if folder not in reached and on & reached]
        dependents |= {folder: known[folder] for folder in new}
        grew = bool(new)
    return by_name(touched), by_name(dependents)


def by_name(crates: dict[Path, Crate]) -> list[Crate]:
    return sorted(crates.values(), key=lambda crate: crate.name)


def manifest_of(file: File, root: Path) -> Path | None:
    """The nearest `Cargo.toml` above the file, inside the repository."""
    for folder in (root / file.path).parents:
        if (folder / "Cargo.toml").is_file():
            return folder / "Cargo.toml"
        if folder == root:
            return None
    return None


def read_workspace(
    manifest: Path, known: dict[Path, Crate], needs: dict[Path, set[Path]]
) -> None:
    """Adds the crates of the manifest's workspace, and the local crates each depends on."""
    command = ("cargo", "metadata", "--no-deps", "--format-version", "1", "--manifest-path")
    about = json.loads(need(*command, str(manifest)))
    for package in about["packages"]:
        folder = Path(package["manifest_path"]).parent
        known[folder] = Crate(package["name"], folder)
        needs[folder] = {Path(on["path"]) for on in package["dependencies"] if on.get("path")}


# The text


def describe(scope: Scope) -> str:
    said = [f"{scope.title}: {len(scope.files)} file{'' if len(scope.files) == 1 else 's'}"]
    if scope.diff is not None:
        said.append(f"The changes: {scope.diff}")
    if scope.head is not None and scope.head != commit_of("HEAD"):
        said.append(
            f"Not what this folder holds: check out {scope.head[:12]} to build it. The crates "
            "below are read from this folder."
        )
    said += ["", "Files:"]
    for file in scope.files:
        lines = f", {file.added} new or changed line{'' if file.added == 1 else 's'}"
        said.append(f"- {file.path} ({file.state}{lines if file.added else ''})")
    for title, crates in (("Crates", scope.crates), ("Depend on them", scope.dependents)):
        if crates:
            said += ["", f"{title}: {', '.join(crate.name for crate in crates)}"]
    return "\n".join(said)


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Says what a review covers.")
    parser.add_argument("target", nargs="?", help="a pull request, a path, a branch or a range")
    args = parser.parse_args()
    try:
        print(describe(find(args.target)))
    except Stop as reason:
        print(f"scope: {reason}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
