"""Throwaway git repositories, and the scripts run in them."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).parent.parent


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
        }

    def run_in(self, folder: Path, *command: str, fails: bool = False) -> str:
        done = subprocess.run(
            command, cwd=folder, env=self.env, capture_output=True, encoding="utf-8", timeout=60
        )
        self.assertEqual(done.returncode != 0, fails, done.stdout + done.stderr)
        return (done.stderr if fails else done.stdout).strip()

    def git(self, folder: Path, *args: str) -> str:
        return self.run_in(folder, "git", *args)

    def script(self, folder: Path, script: str, *args: str, fails: bool = False) -> str:
        return self.run_in(folder, sys.executable, str(ROOT / script), *args, fails=fails)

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
