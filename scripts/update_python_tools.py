"""Moves the standard to the newest ruff and ty of nixos-unstable: writes their versions and hashes
in `standards/python/requirements.txt` and `standards/python/tools.nix`.
"""

import argparse
import base64
import hashlib
import http.client
import json
import re
import sys
import tarfile
import tempfile
import urllib.request
import zlib
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import NewType, assert_never

STANDARD = Path(__file__).resolve().parent.parent / "standards/python"
REQUIREMENTS = STANDARD / "requirements.txt"
NIX = STANDARD / "tools.nix"
TOOLS = ("ruff", "ty")
BRANCH = "nixos-unstable"
SECONDS = 60

Commit = NewType("Commit", str)
NixHash = NewType("NixHash", str)
Sha256 = NewType("Sha256", str)


class UpdateError(Exception):
    """A reason to stop, for the user."""


@dataclass(frozen=True)
class Wheel:
    """A file that pip can install."""

    day: str
    sha256: Sha256


@dataclass(frozen=True)
class Release:
    """A version of a tool on PyPI. `day` is that of its newest file."""

    name: str
    version: str
    day: str
    hashes: tuple[Sha256, ...]


@dataclass(frozen=True)
class File:
    data: bytes
    executable: bool


@dataclass(frozen=True)
class Link:
    target: str


@dataclass
class Folder:
    """It is not frozen, because `content_of` fills it while it reads the archive."""

    entries: dict[str, "File | Link | Folder"] = field(default_factory=dict)

    def folder(self, name: str) -> "Folder":
        match self.entries.setdefault(name, Folder()):
            case Folder() as found:
                return found
            case _:
                raise UpdateError(f"the archive has a file and a folder named {name}")


def read(address: str) -> bytes:
    if not address.startswith("https://"):
        raise UpdateError(f"not an https address: {address}")
    try:
        with urllib.request.urlopen(  # ruff: ignore[suspicious-url-open-usage] https, checked above
            address, timeout=SECONDS
        ) as response:
            return bytes(response.read())
    except (OSError, http.client.HTTPException) as error:
        raise UpdateError(f"{address}: {error}") from error


def read_json(address: str) -> object:
    data = read(address)
    try:
        return json.loads(data)
    except ValueError as error:
        raise UpdateError(f"{address} gives no JSON: {error}") from error


def newest_commit() -> Commit:
    match read_json(f"https://api.github.com/repos/NixOS/nixpkgs/commits/{BRANCH}"):
        case {"sha": str(sha)}:
            return Commit(sha)
        case _:
            raise UpdateError(f"GitHub names no commit for {BRANCH}")


def nix_version(name: str, commit: Commit) -> str:
    path = f"pkgs/by-name/{name[:2]}/{name}/package.nix"
    text = read(f"https://raw.githubusercontent.com/NixOS/nixpkgs/{commit}/{path}").decode()
    found = re.search(r'^\s*version = "([0-9.]+)";', text, re.MULTILINE)
    if found is None:
        raise UpdateError(f"{path} names no version")
    return str(found[1])


def release(name: str, version: str) -> Release:
    match read_json(f"https://pypi.org/pypi/{name}/{version}/json"):
        case {"urls": list(files)}:
            wheels = [wheel for file in files if (wheel := wheel_from(file)) is not None]
        case _:
            raise UpdateError(f"PyPI lists no files for {name} {version}")
    if not wheels:
        raise UpdateError(f"PyPI has nothing to install for {name} {version}")
    hashes = tuple(sorted(wheel.sha256 for wheel in wheels))
    return Release(name, version, max(wheel.day for wheel in wheels), hashes)


def wheel_from(about: object) -> Wheel | None:
    """`None` for the source code."""
    match about:
        case {"yanked": True, "filename": str(filename)}:
            raise UpdateError(f"its authors withdrew {filename}")
        case {
            "packagetype": "bdist_wheel",
            "upload_time": str(time),
            "digests": {"sha256": str(sha256)},
        } if re.fullmatch(r"[0-9a-f]{64}", sha256):
            return Wheel(time[:10], Sha256(sha256))
        case {"packagetype": "sdist"}:
            return None
        case _:
            raise UpdateError(f"PyPI describes a file that cannot be read: {about}")


def archive_address(commit: Commit) -> str:
    return f"https://github.com/NixOS/nixpkgs/archive/{commit}.tar.gz"


def content_of(archive: Path) -> Folder:
    """What the archive holds, without its outer folder."""
    root = Folder()
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            _, *parents = member.name.rstrip("/").split("/")
            if not parents:
                continue
            name = parents.pop()
            folder = root
            for parent in parents:
                folder = folder.folder(parent)
            if member.isdir():
                folder.folder(name)
            elif member.issym():
                folder.entries[name] = Link(member.linkname)
            elif (file := tar.extractfile(member)) is not None and member.isfile():
                folder.entries[name] = File(file.read(), executable=bool(member.mode & 0o100))
            else:
                raise UpdateError(f"the archive has an entry of another kind: {member.name}")
    return root


def nar_parts(node: File | Link | Folder) -> Iterator[bytes]:
    """The parts of the archive format of Nix, NAR, whose hash Nix compares."""
    yield from (b"(", b"type")
    match node:
        case File(data, executable):
            yield b"regular"
            if executable:
                yield from (b"executable", b"")
            yield from (b"contents", data)
        case Link(target):
            yield from (b"symlink", b"target", target.encode())
        case Folder(entries):
            yield b"directory"
            for name in sorted(entries, key=str.encode):
                yield from (b"entry", b"(", b"name", name.encode(), b"node")
                yield from nar_parts(entries[name])
                yield b")"
        case _:
            assert_never(node)
    yield b")"


def nix_hash(content: Folder) -> NixHash:
    digest = hashlib.sha256()
    for part in (b"nix-archive-1", *nar_parts(content)):
        digest.update(len(part).to_bytes(8, "little"))
        digest.update(part)
        digest.update(bytes(-len(part) % 8))
    return NixHash("sha256-" + base64.b64encode(digest.digest()).decode())


def requirements(releases: tuple[Release, ...]) -> str:
    lines = [
        "# Written by `just update-python-tools` of dev-standards. pip refuses any other file."
    ]
    for one in releases:
        lines.append(f"{one.name}=={one.version} \\")
        lines += [f"    --hash=sha256:{sha256} \\" for sha256 in one.hashes[:-1]]
        lines.append(f"    --hash=sha256:{one.hashes[-1]}")
    return "\n".join(lines) + "\n"


def with_commit(nix: str, commit: Commit, content: NixHash) -> str:
    """`tools.nix` with another commit of nixpkgs."""
    for pattern, value in (
        (r'(?<=url = ")[^"]+', archive_address(commit)),
        (r'(?<=sha256 = ")[^"]+', content),
    ):
        nix, count = re.subn(pattern, value, nix)
        if count != 1:
            raise UpdateError(f"{NIX.name} has {count} places for {value}")
    return nix


def update() -> None:
    commit = newest_commit()
    releases = tuple(release(name, nix_version(name, commit)) for name in TOOLS)
    with tempfile.TemporaryDirectory() as folder:
        archive = Path(folder) / "nixpkgs.tar.gz"
        archive.write_bytes(read(archive_address(commit)))
        try:
            content = nix_hash(content_of(archive))
        except (EOFError, tarfile.TarError, zlib.error) as error:
            raise UpdateError(f"the archive of nixpkgs cannot be read: {error}") from error
    nix = with_commit(NIX.read_text(encoding="utf-8"), commit, content)
    REQUIREMENTS.write_text(requirements(releases), encoding="utf-8", newline="\n")
    NIX.write_text(nix, encoding="utf-8", newline="\n")
    for one in releases:
        print(f"{one.name} {one.version}, released on {one.day}")
    print(f"nixpkgs {commit}")


def main() -> int:
    argparse.ArgumentParser(description=__doc__).parse_args()
    try:
        update()
    except (UpdateError, OSError, ValueError) as error:
        print(f"update python tools: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
