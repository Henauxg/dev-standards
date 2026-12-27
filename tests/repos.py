"""Throwaway git repositories, and the scripts run in them."""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).parent.parent
PROGRAMS = ROOT / "tests/programs"

# In a virtual environment on Windows, `sys.executable` starts the real Python and waits for it, in
# a folder that then cannot be removed.
PYTHON = str(Path(sys.base_prefix) / "python.exe") if os.name == "nt" else sys.executable

needs_cargo = unittest.skipUnless(shutil.which("cargo"), "cargo is not installed")


def crate(name: str, *local: str) -> str:
    """A crate's manifest, with the local crates it depends on."""
    needs = "".join(f'{one} = {{ path = "../{one}" }}\n' for one in local)
    return f'[package]\nname = "{name}"\nedition = "2024"\n\n[dependencies]\n{needs}'


class RepoTest(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)
        self.env = {
            **{name: value for name, value in os.environ.items() if not name.startswith("GIT_")},
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.com",
            "PYTHONDONTWRITEBYTECODE": "1",
            "TEST_PYTHON": PYTHON,
        }

    def run_in(self, folder: Path, *command: str, fails: bool | None = False) -> str:
        """What it printed, its errors when it must fail, or both when it may do either."""
        done = subprocess.run(
            command,
            check=False,
            cwd=folder,
            env=self.env,
            capture_output=True,
            encoding="utf-8",
            timeout=300,
        )
        if fails is None:
            return done.stdout + done.stderr
        self.assertEqual(done.returncode != 0, fails, done.stdout + done.stderr)
        return (done.stderr if fails else done.stdout).strip()

    def git(self, folder: Path, *args: str) -> str:
        return self.run_in(folder, "git", *args)

    def script(self, folder: Path, script: str, *args: str, fails: bool | None = False) -> str:
        return self.run_in(folder, *self.command(script), *args, fails=fails)

    def command(self, script: str) -> list[str]:
        """What runs the script: its TypeScript version if there is one."""
        path = ROOT / script
        if not path.with_suffix(".ts").exists():
            return [PYTHON, str(path)]
        stand_in = self.temp / "tools/stand_in.ts"
        preload = ["--preload", str(stand_in)] if stand_in.exists() else []
        return ["deno", "run", "-A", "--no-config", *preload, str(path.with_suffix(".ts"))]

    def repo(self, name: str) -> Path:
        folder = self.temp / name
        folder.mkdir()
        self.git(folder, "init", "-q", "-b", "main")
        return folder

    def commit(self, folder: Path, files: dict[str, str], message: str = "change") -> str:
        for path, text in files.items():
            (folder / path).parent.mkdir(parents=True, exist_ok=True)
            (folder / path).write_text(text, encoding="utf-8")
        self.git(folder, "add", "-A")
        self.git(folder, "commit", "-q", "--allow-empty", "-m", message)
        return self.git(folder, "rev-parse", "HEAD")

    def stand_in(self, name: str, code: str) -> None:
        """Has the scripts run this code, `<name>.py` in `self.tools`, in place of the program."""
        self.tools = self.temp / "tools"
        self.tools.mkdir(exist_ok=True)
        shutil.copy(PROGRAMS / "sitecustomize.py", self.tools)
        shutil.copy(PROGRAMS / "stand_in.ts", self.tools)
        (self.tools / f"{name}.py").write_text(code, encoding="utf-8")
        self.env["PYTHONPATH"] = str(self.tools)

    def project(self, files: dict[str, str]) -> None:
        """A pushed repository in `self.main`, and the branch `feat/x` in `self.work`."""
        self.remote = self.temp / "remote.git"
        self.git(self.temp, "init", "-q", "--bare", "-b", "main", str(self.remote))
        self.main = self.repo("main")
        self.commit(self.main, files)
        self.git(self.main, "remote", "add", "origin", str(self.remote))
        self.git(self.main, "push", "-q", "-u", "origin", "main")
        self.work = self.temp / "work"
        self.git(self.main, "worktree", "add", "-q", "-b", "feat/x", str(self.work))
