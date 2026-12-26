import hashlib
import importlib.util
import os
import shutil
import unittest
import zipfile

from repos import PYTHON, ROOT, RepoTest

needs_pip = unittest.skipUnless(
    importlib.util.find_spec("ensurepip"), "Python cannot install packages"
)

# A Python without `ensurepip` fails halfway like this.
BROKEN_VENV = """
import pathlib, sys
folder = pathlib.Path(sys.argv[-1])
folder.mkdir(exist_ok=True)
(folder / "left").touch()
sys.exit(1)
"""


class ToolsTest(RepoTest):
    """`tools.py`, copied beside requirements that need no network."""

    def setUp(self) -> None:
        super().setUp()
        self.folder = self.repo("project")
        shutil.copy(ROOT / "standards/python/tools.py", self.temp / "tools.py")
        self.env.pop("PYTHON_TOOLS", None)
        self.require("# none\n")

    def require(self, text: str) -> None:
        (self.temp / "requirements.txt").write_text(text, encoding="utf-8")

    def install(self, *, fails: bool | None = False) -> str:
        return self.run_in(self.folder, PYTHON, str(self.temp / "tools.py"), fails=fails)

    @needs_pip
    def test_it_installs_once_for_each_set_of_versions(self) -> None:
        self.assertIn("Installing", self.install())
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")
        self.assertEqual(self.install(), "")

        self.require("# others\n")
        self.assertIn("Installing", self.install())
        self.assertEqual(self.install(), "")

    @needs_pip
    def test_one_that_failed_starts_again(self) -> None:
        self.require("./missing\n")
        self.assertIn("python tools: ", self.install(fails=True))
        self.assertIn("Installing", self.install(fails=None))

    def give(self, name: str, says: str) -> None:
        """A tool of the Nix shell that only says its version."""
        folder = self.temp / "given"
        folder.mkdir(exist_ok=True)
        self.env["PYTHON_TOOLS"] = str(folder)
        if os.name == "nt":
            (folder / f"{name}.cmd").write_text(f"@echo {says}\n", encoding="utf-8")
        else:
            (folder / name).write_text(f"#!/bin/sh\necho '{says}'\n", encoding="utf-8")
            (folder / name).chmod(0o755)

    @needs_pip
    def test_pip_refuses_a_file_without_its_hash(self) -> None:
        wheel = self.folder / "one-1.0-py3-none-any.whl"
        with zipfile.ZipFile(wheel, "w") as files:
            about = "one-1.0.dist-info"
            files.writestr(f"{about}/METADATA", "Metadata-Version: 2.1\nName: one\nVersion: 1.0\n")
            files.writestr(f"{about}/WHEEL", "Wheel-Version: 1.0\nTag: py3-none-any\n")
            files.writestr(f"{about}/RECORD", "")
        sha256 = hashlib.sha256(wheel.read_bytes()).hexdigest()

        self.require(f"./{wheel.name}\n")
        self.assertIn("Hashes are required", self.install(fails=True))
        self.require(f"./{wheel.name} --hash=sha256:{sha256[::-1]}\n")
        self.assertIn("DO NOT MATCH", self.install(fails=True))
        self.require(f"./{wheel.name} --hash=sha256:{sha256}\n")
        self.install()

    @needs_pip
    def test_an_empty_folder_name_counts_as_none(self) -> None:
        self.env["PYTHON_TOOLS"] = ""
        self.assertIn("Installing", self.install())

    def test_the_tools_of_a_nix_shell_are_only_checked(self) -> None:
        self.require("one==1.2\ntwo==3.4\n")
        self.give("one", "one 1.2")
        self.assertIn("has no two", self.install(fails=True))

        self.give("two", "two 3.5 (build)")
        self.assertIn("has two 3.5, but requirements.txt pins 3.4", self.install(fails=True))

        self.give("two", "two 3.4 (build)")
        self.assertEqual(self.install(), "")
        self.assertFalse((self.folder / ".python-tools").exists())

    def test_git_ignores_what_a_failure_leaves(self) -> None:
        (self.temp / "venv.py").write_text(BROKEN_VENV, encoding="utf-8")
        self.env["PYTHONPATH"] = str(self.temp)
        self.assertIn("python tools: ", self.install(fails=True))
        self.assertTrue((self.folder / ".python-tools/left").exists())
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")
