import importlib.util
import shutil
import unittest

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

    def test_git_ignores_what_a_failure_leaves(self) -> None:
        (self.temp / "venv.py").write_text(BROKEN_VENV, encoding="utf-8")
        self.env["PYTHONPATH"] = str(self.temp)
        self.assertIn("python tools: ", self.install(fails=True))
        self.assertTrue((self.folder / ".python-tools/left").exists())
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")
