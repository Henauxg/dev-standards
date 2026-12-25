import shutil
import subprocess
import sys

from repos import ROOT, RepoTest


class RunTest(RepoTest):
    """`run.py`, copied beside tests made up here."""

    def run_tests(self, code: str, *args: str) -> subprocess.CompletedProcess[str]:
        shutil.copy(ROOT / "tests/run.py", self.temp / "run.py")
        case = "import unittest\n\n\nclass Case(unittest.TestCase):\n"
        (self.temp / "test_it.py").write_text(case + code, encoding="utf-8")
        command = [sys.executable, "run.py", *args]
        return subprocess.run(
            command,
            check=False,
            cwd=self.temp,
            env=self.env,
            capture_output=True,
            encoding="utf-8",
            timeout=60,
        )

    def test_it_counts_and_names_what_was_skipped(self) -> None:
        done = self.run_tests(
            "    def test_a(self): pass\n    def test_b(self): self.skipTest('no tool')\n"
        )
        self.assertEqual(done.returncode, 0)
        self.assertIn("test_b", done.stdout)
        self.assertIn("2 tests, 0 failed, 1 skipped", done.stdout)

    def test_a_failure_shows_whatever_its_text(self) -> None:
        done = self.run_tests("    def test_a(self): self.assertEqual('é✅', 'x')\n")
        self.assertEqual(done.returncode, 1)
        self.assertIn("é✅", done.stdout)
        self.assertIn("1 tests, 1 failed, 0 skipped", done.stdout)

    def test_a_file_that_cannot_be_loaded_fails_every_run(self) -> None:
        (self.temp / "test_broken.py").write_text("import nothing_here\n", encoding="utf-8")
        done = self.run_tests("    def test_a(self): pass\n", "test_a")
        self.assertEqual(done.returncode, 1)
        self.assertIn("No module named 'nothing_here'", done.stdout)

    def test_a_name_that_no_test_has_fails(self) -> None:
        done = self.run_tests("    def test_a(self): pass\n", "other")
        self.assertEqual(done.returncode, 1)
        self.assertIn("'other'", done.stdout)
