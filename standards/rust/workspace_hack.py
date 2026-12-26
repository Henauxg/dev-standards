"""Makes every Cargo command of a workspace build the libraries with the same features.

    python workspace_hack.py            sets up the helper crate, or updates it
    python workspace_hack.py --check    fails when it is out of date, and changes nothing

The helper crate, `workspace_hack`, depends on the libraries with every feature that the workspace
needs, and every other crate depends on it. `cargo hakari` writes its dependencies. Run this again
after a change to the dependencies, and for a new crate.

It needs Cargo, `cargo-hakari`, Python 3.11 or later, and no package. SPDX-License-Identifier: MIT
"""

import argparse
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tomllib
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

NAME = "workspace_hack"
SETTINGS = Path(".config/hakari.toml")
INSTALL = "cargo install cargo-hakari --locked"
SECONDS = 600

# A phone app and a web page must not get the features of the desktop programs.
WHERE = 'cfg(not(any(target_os = "android", target_os = "ios", target_family = "wasm")))'
TABLE = f"[target.'{WHERE}'.dependencies]"
USE = f"// Cargo reports a dependency that no code names.\n#[{WHERE}]\nuse {NAME} as _;\n"

NEW_SETTINGS = f"""\
# The settings of `cargo hakari`, which writes the dependencies of the crate {NAME}.
hakari-package = "{NAME}"
dep-format-version = "4"
resolver = "3"
# Without these, it leaves out the libraries that only one system uses, such as windows-sys.
platforms = ["x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu", "aarch64-apple-darwin"]
"""
NEW_CRATE = f"""\
[package]
name = "{NAME}"
version = "0.1.0"
edition = "2024"
publish = false
description = "Makes every Cargo command build the libraries with the same features"

# No code uses these dependencies.
[lints.cargo]
unused_dependencies = "allow"

# `cargo hakari generate` writes the lines between the two markers.

### BEGIN HAKARI SECTION
### END HAKARI SECTION
"""
NEW_CODE = (
    "//! Makes every Cargo command build the libraries with the same features. It has no code.\n"
)


class HackError(Exception):
    """A reason to stop, for the user."""


@dataclass(frozen=True)
class Crate:
    """A crate of the workspace, with the file that its code starts from."""

    name: str
    manifest: Path
    root: Path


def cargo(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ("cargo", *args),
        check=False,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=SECONDS,
    )


def crate_from(about: object) -> Crate:
    match about:
        case {"name": str(name), "manifest_path": str(manifest), "targets": list(targets)}:
            return Crate(name, Path(manifest), root_from(name, targets))
        case _:
            raise HackError(f"cargo metadata gave a crate that cannot be read: {about}")


def root_from(name: str, targets: Iterable[object]) -> Path:
    """The library's file, or a program's in a crate without one."""
    programs = []
    for target in targets:
        match target:
            case {"kind": ["bin"], "src_path": str(path)}:
                programs.append(Path(path))
            case {"kind": ["example" | "test" | "bench" | "custom-build"]}:
                pass
            case {"src_path": str(path)}:
                return Path(path)
            case _:
                raise HackError(f"cargo metadata gave a target of {name} that cannot be read")
    if not programs:
        raise HackError(f"{name} has no library and no program")
    return programs[0]


def crates() -> tuple[Crate, ...]:
    """The crates of the workspace, whose root becomes the current folder."""
    done = cargo("metadata", "--no-deps", "--format-version", "1")
    if done.returncode != 0:
        raise HackError(done.stderr.strip())
    match json.loads(done.stdout):
        case {"packages": list(packages), "workspace_root": str(root)}:
            os.chdir(root)
            return tuple(crate_from(package) for package in packages)
        case _:
            raise HackError("cargo metadata gave an answer that cannot be read")


def needs_hakari() -> None:
    if shutil.which("cargo-hakari") is None:
        raise HackError(f"cargo-hakari is not installed. Run `{INSTALL}`.")


def read(path: Path) -> str:
    # Keeps the ends of lines as they are.
    return path.read_bytes().decode("utf-8")


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


def has_dependency(manifest: str) -> bool:
    about = tomllib.loads(manifest)
    tables = [about, *about.get("target", {}).values()]
    return any(NAME in table.get("dependencies", {}) for table in tables)


def with_dependency(manifest: str, path: str) -> str:
    end = "\r\n" if "\r\n" in manifest else "\n"
    line = f'{NAME} = {{ path = "{path}" }}{end}'
    if WHERE in tomllib.loads(manifest).get("target", {}):
        head = manifest.find(TABLE)
        after = manifest.find("\n", head) + 1
        if head >= 0 and after > 0:
            return manifest[:after] + line + manifest[after:]
    return f"{manifest.rstrip()}{end}{end}{TABLE}{end}{line}"


def with_use(code: str) -> str:
    """The code with the helper named after the comments and the attributes of the file."""
    end = "\r\n" if "\r\n" in code else "\n"
    lines = code.splitlines(keepends=True)
    at = 0
    depth = 0
    for number, line in enumerate(lines, start=1):
        text = line.strip()
        if depth > 0 or text.startswith("#!["):
            depth += text.count("[") - text.count("]")
            at = number
        elif text.startswith("//!") or not text:
            at = number
        elif not text.startswith("//") or text.startswith("///"):
            break
    head = "".join(lines[:at]).rstrip()
    rest = "".join(lines[at:]).lstrip("\r\n")
    parts = [part for part in (head, USE.rstrip().replace("\n", end), rest.rstrip()) if part]
    return (end * 2).join(parts) + end


def folder_for(others: Iterable[Crate]) -> Path:
    """Where most crates are."""
    parents = Counter(crate.manifest.parent.parent for crate in others)
    return parents.most_common(1)[0][0] / NAME


def update() -> None:
    needs_hakari()
    found = crates()
    others = [crate for crate in found if crate.name != NAME]
    if len(others) <= 1:
        raise HackError("a workspace with a single crate does not need the helper crate")
    helpers = [crate.manifest.parent for crate in found if crate.name == NAME]
    helper = helpers[0] if helpers else folder_for(others)
    if not (helper / "Cargo.toml").exists():
        write(helper / "Cargo.toml", NEW_CRATE)
        write(helper / "src/lib.rs", NEW_CODE)
        print(f"Made the crate {NAME}.")
    if not SETTINGS.exists():
        write(SETTINGS, NEW_SETTINGS)
        print(f"Made {SETTINGS.as_posix()}.")
    for crate in others:
        manifest = read(crate.manifest)
        if not has_dependency(manifest):
            path = Path(os.path.relpath(helper, crate.manifest.parent)).as_posix()
            changed = with_dependency(manifest, path)
            if not has_dependency(changed):
                raise HackError(f"add {NAME} to the dependencies of {crate.name} by hand")
            write(crate.manifest, changed)
            print(f"Added {NAME} to the dependencies of {crate.name}.")
        code = read(crate.root)
        if re.search(rf"^\s*use {NAME} as _;", code, re.MULTILINE) is None:
            write(crate.root, with_use(code))
    done = cargo("hakari", "generate")
    # It ends with 1 when it wrote something.
    if done.returncode not in {0, 1}:
        raise HackError(done.stderr.strip())
    if problem := out_of_date():
        raise HackError(problem)
    print(f"{NAME} is up to date.")


def out_of_date() -> str:
    """What `cargo hakari` would change, or nothing."""
    for args in (("generate", "--diff"), ("manage-deps", "--dry-run")):
        done = cargo("hakari", *args)
        if done.returncode != 0:
            return (done.stdout + done.stderr).strip()
    return ""


def check() -> None:
    if not SETTINGS.exists():
        return
    needs_hakari()
    if problem := out_of_date():
        raise HackError(f"{problem}\n{NAME} is out of date. Run `just update-workspace-hack`.")


def main() -> int:
    # A Windows console's own encoding may lack what cargo prints.
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Sets up or updates the crate workspace_hack.")
    parser.add_argument(
        "--check", action="store_true", help="change nothing, and fail when it is out of date"
    )
    args = parser.parse_args()
    try:
        if args.check:
            check()
        else:
            update()
    except HackError as error:
        print(f"workspace_hack: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
