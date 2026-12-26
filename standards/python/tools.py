"""Installs the versions of ruff and ty that `requirements.txt` names, in `.python-tools` of the
folder it runs in. It does nothing when they are there already. When `PYTHON_TOOLS` names a folder
that has both, as in a Nix shell, it only checks their versions. SPDX-License-Identifier: MIT
"""

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

REQUIREMENTS = Path(__file__).with_name("requirements.txt")
FOLDER = Path(".python-tools")
PYTHON = FOLDER / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
SECONDS = 300


def pinned(requirements: str) -> list[tuple[str, str]]:
    """Each tool with its version."""
    found = re.finditer(r"^([\w-]+)==([\w.]+)", requirements, re.MULTILINE)
    return [(str(one[1]), str(one[2])) for one in found]


def wrong_versions(folder: Path, wanted: str) -> list[str]:
    """The tools of this folder that are missing or have another version."""
    wrong = []
    for name, version in pinned(wanted):
        program = shutil.which(name, path=str(folder))
        if program is None:
            wrong.append(f"{folder} has no {name}")
            continue
        said = subprocess.run(
            [program, "--version"],
            check=True,
            capture_output=True,
            encoding="utf-8",
            timeout=SECONDS,
        ).stdout.split()
        if said[:2] != [name, version]:
            wrong.append(
                f"{folder} has {' '.join(said[:2])}, but {REQUIREMENTS.name} pins {version}"
            )
    return wrong


def check_given(folder: Path, wanted: str) -> int:
    try:
        wrong = wrong_versions(folder, wanted)
    except (OSError, subprocess.SubprocessError) as error:
        wrong = [str(error)]
    for problem in wrong:
        print(f"python tools: {problem}", file=sys.stderr)
    if wrong:
        print("Open the Nix shell again, or unset PYTHON_TOOLS", file=sys.stderr)
    return 1 if wrong else 0


def main() -> int:
    installed = FOLDER / "installed.txt"
    wanted = REQUIREMENTS.read_text(encoding="utf-8")
    if given := os.environ.get("PYTHON_TOOLS", ""):
        return check_given(Path(given), wanted)
    # Another system's Python can share the folder, as in WSL.
    if PYTHON.exists() and installed.exists() and installed.read_text(encoding="utf-8") == wanted:
        return 0
    tools = ", ".join(f"{name} {version}" for name, version in pinned(wanted))
    print(f"Installing {tools} in {FOLDER}")
    pip = (
        "-m",
        "pip",
        "install",
        "-q",
        "--disable-pip-version-check",
        "--require-hashes",
        "-r",
        str(REQUIREMENTS),
    )
    try:
        try:
            # `--clear` leaves what cannot be removed, such as a link that WSL made, for Windows.
            subprocess.run(
                [sys.executable, "-m", "venv", "--clear", str(FOLDER)], check=True, timeout=SECONDS
            )
        finally:
            # Also after a failure, so that git ignores what it leaves.
            FOLDER.mkdir(exist_ok=True)
            (FOLDER / ".gitignore").write_text("*\n", encoding="utf-8")
        subprocess.run([str(PYTHON), *pip], check=True, timeout=SECONDS)
    except (OSError, subprocess.SubprocessError) as error:
        print(f"python tools: {error}", file=sys.stderr)
        return 1
    # Last, so that an installation that stopped halfway starts again.
    installed.write_text(wanted, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
