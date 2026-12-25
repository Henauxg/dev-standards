import shutil
import subprocess
import sys

from repos import ROOT, RepoTest


class RunTest(RepoTest):
    """`run.py`, copied beside tests made up here."""

    def run_tests(self, code: str, *args: str) -> tuple[int, str]:
        """The exit code, and what it said."""
        shutil.copy(ROOT / "tests/run.py", self.temp / "run.py")
        case = "import unittest\n\n\nclass Case(unittest.TestCase):\n"
        (self.temp / "test_it.py").write_text(case + code, encoding="utf-8")
        command = [sys.executable, "run.py", *args]
        done = subprocess.run(
            command, cwd=self.temp, env=self.env, capture_output=True, encoding="utf-8", timeout=60
        )
        return done.returncode, done.stdout

    def test_it_counts_and_names_what_was_skipped(self) -> None:
        code, said = self.run_tests(
            "    def test_a(self): pass\n    def test_b(self): self.skipTest('no tool')\n"
        )
        self.assertEqual(code, 0)
        self.assertIn("test_b", said)
        self.assertIn("2 tests, 0 failed, 1 skipped", said)

    def test_a_failure_shows_whatever_its_text(self) -> None:
        code, said = self.run_tests("    def test_a(self): self.assertEqual('é✅', 'x')\n")
        self.assertEqual(code, 1)
        self.assertIn("é✅", said)
        self.assertIn("1 tests, 1 failed, 0 skipped", said)

    def test_a_file_that_cannot_be_loaded_fails_every_run(self) -> None:
        (self.temp / "test_broken.py").write_text("import nothing_here\n", encoding="utf-8")
        code, said = self.run_tests("    def test_a(self): pass\n", "test_a")
        self.assertEqual(code, 1)
        self.assertIn("No module named 'nothing_here'", said)

    def test_a_name_that_no_test_has_fails(self) -> None:
        code, said = self.run_tests("    def test_a(self): pass\n", "other")
        self.assertEqual(code, 1)
        self.assertIn("'other'", said)
