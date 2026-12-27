"""Formats the new sqlx migrations, and checks that the merged ones never change.

    python migrations.py [--dialect sqlite] <folder>...            formats the new migrations
    python migrations.py --check [--dialect sqlite] <folder>...    checks their format

The check also fails if a merged migration was changed, renamed or deleted.

sqlx stores a checksum of each migration that it applies, and stops when the file changed, even in a
comment. A migration is merged when origin's default branch has it. This script never writes to it.

uv installs sqlfluff when there is a new migration, unless `SQL_TOOLS` names the folder that has it.

It needs git, Python 3.11 or later, and no package. SPDX-License-Identifier: MIT
"""

import argparse
import io
import os
import platform
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import NewType

HERE = Path(__file__).resolve().parent
SECONDS = 60
INSTALL_SECONDS = 600
FORMAT_SECONDS = 600
# What sqlfluff returns when it finds a mistake in the format.
FOUND = 1
CHECK_HELP = (
    "change nothing, and fail if a new migration is not formatted or a merged one has changed"
)
# sqlx only reads the files with such a name.
MIGRATION = re.compile(r"\d+_.*\.sql")

Commit = NewType("Commit", str)
# The hash of a file's content as git stores it.
Blob = NewType("Blob", str)
Files = Mapping[str, Blob]


class MigrationError(Exception):
    """A reason to stop, for the user."""


class SkipError(Exception):
    """Why git cannot tell which migrations are merged."""


@dataclass(frozen=True)
class Done:
    code: int
    output: str
    errors: str


@dataclass(frozen=True)
class Migrations:
    new: tuple[str, ...]
    # What happened to each merged one that is not as it was, by its path on the default branch.
    broken: Mapping[str, str]


def run(
    *command: str,
    stdin: str | None = None,
    env: Mapping[str, str] | None = None,
    timeout: float = SECONDS,
) -> Done:
    try:
        done = subprocess.run(
            command,
            check=False,
            # As bytes: in text mode, Windows changes the line endings.
            input=None if stdin is None else stdin.encode(),
            capture_output=True,
            timeout=timeout,
            env={**os.environ, **(env or {})},
        )
    except FileNotFoundError as error:
        raise MigrationError(f"{command[0]} is not installed") from error
    except subprocess.TimeoutExpired as error:
        raise MigrationError(f"{command[0]} did not end in {timeout:.0f} seconds") from error
    return Done(
        done.returncode, done.stdout.decode(errors="replace"), done.stderr.decode(errors="replace")
    )


def git(*args: str, stdin: str | None = None, env: Mapping[str, str] | None = None) -> str:
    done = run("git", "--literal-pathspecs", *args, stdin=stdin, env=env)
    if done.code != 0:
        raise MigrationError(done.errors.strip() or f"git {args[0]} failed")
    return done.output


def commit_of(name: str) -> Commit | None:
    done = run("git", "rev-parse", "--verify", "-q", f"{name}^{{commit}}")
    return Commit(done.output.strip()) if done.code == 0 else None


def default_branch() -> str:
    head = run("git", "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD").output.strip()
    for name in (head, "origin/main", "origin/master"):
        if name and commit_of(name) is not None:
            return name
    raise SkipError(
        "origin has no default branch in this clone. If it has a remote `origin`, run "
        "`git fetch origin`, then `git remote set-head origin --auto`"
    )


def merge_base(main: str) -> Commit:
    if git("rev-parse", "--is-shallow-repository").strip() == "true":
        raise SkipError("this clone is shallow. Run `git fetch --unshallow`")
    done = run("git", "merge-base", "HEAD", main)
    if done.code != 0:
        raise SkipError(f"HEAD and {main} have no commit in common")
    return Commit(done.output.strip())


def migrations_of(commit: str) -> Files:
    return files_from(git("ls-tree", "-r", "-z", "--full-tree", commit))


def files_from(listed: str) -> Files:
    """The migrations of any folder that `git ls-tree` or `git ls-files -s` listed."""
    files = {}
    for entry in listed.split("\0"):
        about, _, path = entry.partition("\t")
        if is_migration(path):
            # The hash is the longest word, but not at the same place in both lists.
            files[path] = Blob(max(about.split(), key=len))
    return files


def migrations_now() -> Files:
    """The migrations of any folder as git would store them now, with the uncommitted ones.

    They are added to a copy of the index, because git takes the line endings from the index too."""
    listed = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0")
    index = Path(git("rev-parse", "--git-path", "index").strip())
    with tempfile.TemporaryDirectory() as folder:
        copy = Path(folder) / "index"
        if index.exists():
            # Keeps its date, from which git tells which files may have changed since.
            shutil.copy2(index, copy)
        env = {"GIT_INDEX_FILE": str(copy)}
        # A sparse checkout leaves files out, which are not deleted.
        options = ("--add", "--remove", "--ignore-skip-worktree-entries", "-z", "--stdin")
        paths = "\0".join({path for path in listed if is_migration(path)})
        git("-c", "core.safecrlf=false", "update-index", *options, stdin=paths, env=env)
        return files_from(git("ls-files", "-s", "-z", env=env))


def is_migration(path: str) -> bool:
    """Whether sqlx would take the file for a migration, from its name."""
    return MIGRATION.fullmatch(PurePosixPath(path).name) is not None


def folder_of(path: str) -> str:
    return str(PurePosixPath(path).parent)


def sort_out(now: Files, base: Files, newer: Files, folders: tuple[str, ...]) -> Migrations:
    """`base` has the migrations of the merge base, and `newer` those of the default branch."""
    merged = {**newer, **base}
    gone = {path: blob for path, blob in merged.items() if path not in now}
    given = sorted(path for path in now if folder_of(path) in folders)
    added = [path for path in given if path not in merged]
    moved = moved_from(added, now, gone, base)
    broken = {path: "changed" for path in given if path in merged and now[path] != merged[path]}
    for old, path in moved.items():
        if not has_same_name(old, path):
            broken[old] = f"renamed to {path}"
        elif now[path] != gone[old]:
            broken[old] = f"moved to {path} and changed"
        elif folder_of(old) in folders:
            broken[old] = f"moved to {path}"
    # A folder that has another name now is checked under its old name too. A branch that is behind
    # never had the newer migrations.
    checked = {*folders, *map(folder_of, moved)}
    lost = {path for path in gone if path in base and folder_of(path) in checked}
    broken |= dict.fromkeys(lost - moved.keys(), "deleted")
    # A sparse checkout can leave out a new migration too.
    new = (path for path in added if path not in moved.values() and Path(path).exists())
    return Migrations(tuple(new), broken)


def moved_from(added: list[str], now: Files, gone: Files, base: Files) -> Mapping[str, str]:
    """The new path of each merged migration whose folder or file has a new name."""

    def is_moved(old: str, path: str) -> bool:
        return has_same_name(old, path) and gone[old] == now[path]

    def is_moved_and_changed(old: str, path: str) -> bool:
        # The branch never had the newer ones, so another file can have the same name.
        return has_same_name(old, path) and old in base

    def is_renamed(old: str, path: str) -> bool:
        return gone[old] == now[path]

    def in_common(old: str, path: str) -> int:
        return len(files_beside(old, gone).items() & files_beside(path, now).items())

    moved: dict[str, str] = {}
    # Two folders can have the same file, so each file has one match, the surest first.
    for matches in (is_moved, is_moved_and_changed, is_renamed):
        for path in added:
            if path not in moved.values():
                left = [old for old in gone if old not in moved and matches(old, path)]
                if len(left) > 1:
                    # Too slow to do for each file of a large folder.
                    left = [max(left, key=lambda old: in_common(old, path))]
                if left:
                    moved[left[0]] = path
    return moved


def files_beside(path: str, files: Files) -> Files:
    """The files in the same folder, by their name, with the file itself."""
    folder = folder_of(path)
    return {
        PurePosixPath(one).name: blob for one, blob in files.items() if folder_of(one) == folder
    }


def has_same_name(one: str, other: str) -> bool:
    return PurePosixPath(one).name == PurePosixPath(other).name


def sqlfluff(start: Path) -> Path:
    """The path of the pinned sqlfluff, installed for this checkout."""
    if given := os.environ.get("SQL_TOOLS", ""):
        return start / given / "sqlfluff"
    # Windows cannot use an environment that WSL made in the same checkout.
    place = start / ".sql-tools" / platform.system().lower()
    sync = ("uv", "sync", "-q", "--frozen", "--project", str(HERE))
    done = run(*sync, env={"UV_PROJECT_ENVIRONMENT": str(place)}, timeout=INSTALL_SECONDS)
    if done.code != 0:
        raise MigrationError(f"uv cannot install sqlfluff:\n{done.errors.strip()}")
    return place / ("Scripts" if os.name == "nt" else "bin") / "sqlfluff"


def format_new(new: tuple[str, ...], start: Path, dialect: str, *, check: bool) -> None:
    """Formats these migrations. With `check`, it changes nothing, and fails if one needs it."""
    if not new:
        return
    settings = ("--config", str(HERE / "sqlfluff.cfg"), "--ignore-local-config")
    output = ("--disregard-sqlfluffignores", "--disable-progress-bar", "--nocolor")
    command = (str(sqlfluff(start)), "lint" if check else "fix", *settings, *output)
    env = {"PYTHONUTF8": "1"}
    done = run(*command, "--dialect", dialect, *new, env=env, timeout=FORMAT_SECONDS)
    if done.code == 0:
        return
    said = (done.output + done.errors).strip()
    advice = "Run `just fmt` to format these migrations."
    if "unparsable" in said:
        said += (
            "\nCheck that `sql_dialect` in the justfile names the project's database. If it does "
            "and the statement is valid, add the line `-- noqa: disable=all` at the top of the "
            "file, or below `-- no-transaction`."
        )
        advice = "Then run `just fmt`."
    if check and done.code == FOUND:
        raise MigrationError(f"{said}\n{advice}")
    action = "checked" if check else "formatted"
    raise MigrationError(f"{said}\nsqlfluff failed, so at least one migration is not {action}.")


def needs_unchanged(broken: Mapping[str, str], main: str) -> None:
    if broken:
        lines = "\n".join(f"  {path} was {what}" for path, what in sorted(broken.items()))
        raise MigrationError(
            f"{main} already has these migrations, so they must not change:\n{lines}\n"
            "If a database already has one of them, sqlx can stop the program when it starts.\n"
            "- If you renamed or moved single files, move them back. Use `git mv` if git already "
            "tracks the new name.\n"
            "- If you changed or deleted a file, restore it with "
            f"`git restore --source={main} -- <file>`.\n"
            "- If you moved the whole folder, replace its old path with the new one in "
            "`migrations` in the justfile. Move each file that you restore into the new folder.\n"
            "Write a new migration for your change."
        )


def in_repository(folder: Path, prefix: str) -> str:
    """The folder's path from the root of the repository, as git writes it."""
    path = posixpath.normpath(posixpath.join(prefix, folder.as_posix()))
    if path.startswith("../") or path == ".." or Path(path).is_absolute():
        raise MigrationError(f"the folder {folder} is not in this repository")
    return path


def work(given: list[Path], dialect: str, *, check: bool) -> None:
    start = Path.cwd()
    prefix = git("rev-parse", "--show-prefix").strip()
    folders = tuple(in_repository(folder, prefix) for folder in given)
    os.chdir(git("rev-parse", "--show-toplevel").strip())
    main = default_branch()
    base, now = migrations_of(merge_base(main)), migrations_now()
    for folder in folders:
        if not any(folder_of(path) == folder for path in (*now, *base)):
            raise MigrationError(
                f"the folder {folder} has no migration, which is a file such as 0001_users.sql"
            )
    migrations = sort_out(now, base, migrations_of(main), folders)
    if check:
        needs_unchanged(migrations.broken, main)
    format_new(migrations.new, start, dialect, check=check)


def main() -> int:
    # A Windows console's own encoding may lack what a migration holds.
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Formats and checks the sqlx migrations.")
    parser.add_argument("folders", nargs="+", type=Path, metavar="folder")
    parser.add_argument("--dialect", default="sqlite", help="the database, as sqlfluff names it")
    parser.add_argument("--check", action="store_true", help=CHECK_HELP)
    args = parser.parse_args()
    try:
        work(args.folders, args.dialect, check=args.check)
    except SkipError as reason:
        done = "checked" if args.check else "formatted"
        print(f"The migrations are not {done}, because {reason}.")
    except MigrationError as error:
        print(f"migrations: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
