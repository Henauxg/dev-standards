import importlib.util
import os
import shutil
import subprocess
import tomllib
import unittest

from repos import ROOT, RepoTest

PYTHON_IMPORT = "import 'docs/standards/just/python.just'\n"
IMPORT = "import 'docs/standards/just/rust.just'\n\ndefault:\n    @just --list\n"


@unittest.skipUnless(shutil.which("just"), "just is not installed")
class JustTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.folder = self.repo("project")
        shutil.copytree(ROOT / "standards", self.folder / "docs/standards")
        self.commit(self.folder, {"justfile": IMPORT, "sub/file": ""})

    def would_run(self, *recipe: str) -> list[str]:
        """The commands of a recipe, which just prints as errors."""
        done = subprocess.run(
            ["just", "--dry-run", *recipe],
            check=False,
            cwd=self.folder,
            env=self.env,
            capture_output=True,
            encoding="utf-8",
            timeout=60,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stderr.splitlines()

    def test_check_runs_every_shared_check(self) -> None:
        commands = [" ".join(line.split()[:2]) for line in self.would_run("check")]
        self.assertEqual(commands, ["cargo +nightly", "cargo clippy", "cargo doc", "cargo test"])

    def test_a_merge_checks_all_but_the_docs_and_the_tests(self) -> None:
        commands = [" ".join(line.split()[:2]) for line in self.would_run("check-merge")]
        self.assertEqual(commands, ["cargo +nightly", "cargo clippy"])

    def test_one_crates_tests(self) -> None:
        self.assertEqual(
            self.would_run("test-crate", "tiny"), ["cargo test -q -p tiny --all-features --locked"]
        )

    def test_the_projects_recipes_and_variables_replace_the_shared_ones(self) -> None:
        own = (
            'cargo_scope := "--workspace"\ncargo_fmt := "cargo fmt"\n\n'
            "check: check-rust check-js\n\ncheck-js:\n    deno lint\n\ntest:\n    own tests\n"
        )
        self.commit(self.folder, {"justfile": IMPORT + "\n" + own})

        commands = self.would_run("check")
        self.assertEqual(commands[0], "cargo fmt --all -- --check")
        self.assertTrue(commands[1].startswith("cargo clippy -q --workspace --all-targets "))
        self.assertEqual(commands[-2:], ["own tests", "deno lint"])

    def test_every_recipe_says_what_it_does(self) -> None:
        listed = self.run_in(self.folder, "just", "--list").splitlines()[1:]
        undescribed = [line.split()[0] for line in listed if "#" not in line]
        self.assertEqual(undescribed, ["default"])

    def test_update_standard_runs_from_any_folder(self) -> None:
        sub = self.folder / "sub"
        said = self.run_in(sub, "just", "update-standard", "no-such-ref", fails=True)
        self.assertIn("no-such-ref", said)
        self.assertIn("dev-standards: ", said)

    def test_python_code_joins_the_shared_recipes(self) -> None:
        own = (
            "\ncheck: check-rust check-python\n\nfmt: fmt-rust fmt-python\n"
            "\ncheck-merge: fmt-check clippy check-python\n"
        )
        self.commit(self.folder, {"justfile": PYTHON_IMPORT + IMPORT + own})
        for recipe, python in (("check", "ty check"), ("check-merge", "ty check"), ("fmt", "ruff")):
            commands = "\n".join(self.would_run(recipe))
            self.assertIn("cargo +nightly fmt", commands)
            self.assertIn(python, commands)

    def test_the_python_tools_leave_every_copy_alone(self) -> None:
        skills = {f".claude/skills/{one.name}" for one in (ROOT / "skills").iterdir()}
        for name, table in (("ruff.toml", None), ("ty.toml", "src")):
            text = (ROOT / "standards/python" / name).read_text(encoding="utf-8")
            settings = tomllib.loads(text)
            left = settings["extend-exclude"] if table is None else settings[table]["exclude"]
            self.assertEqual(set(left), {*skills, "docs/standards"})

    @unittest.skipUnless(importlib.util.find_spec("ensurepip"), "Python cannot install packages")
    def test_python_code_is_checked_beside_rust_code(self) -> None:
        good = "import sys\n\nprint(sys.argv)\n"
        files = {"justfile": PYTHON_IMPORT + IMPORT, "tool.py": good}
        copy = {".claude/skills/review/copy.py": 'import os\n\nn: int = ""\n'}
        tests = ("tests/tool.py", "test_tool.py", "tool_test.py", "conftest.py")
        asserts = dict.fromkeys(tests, 'assert len("a") == 1\n')
        self.commit(self.folder, {**files, **copy, **asserts})
        self.run_in(self.folder, "just", "check-python")
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")

        mistakes = {
            "unannotated-parameter": "def one(n) -> int:\n    return 1\n",
            "unspecified-encoding": 'from pathlib import Path\n\nprint(Path("x").read_text())\n',
            "banned-api": "from typing import Any\n\nnames: Any = 1\n",
            "missing-type-argument": "def one(n: list) -> int:\n    return len(n)\n",
            "assert": "import sys\n\nassert sys.argv\n",
        }
        on_one = 'import sys\n\nif sys.platform == "{}":\n    n: int = ""\n'
        systems = [
            ("invalid-assignment", on_one.format(one)) for one in ("linux", "darwin", "win32")
        ]
        for rule, code in (*mistakes.items(), *systems):
            with self.subTest(rule, code=code):
                self.commit(self.folder, {"tool.py": code})
                said = self.run_in(self.folder, "just", "check-python", fails=None)
                self.assertIn(rule, said)
                self.assertIn("error: recipe `check-python` failed", said.lower())

        self.commit(self.folder, {"tool.py": good, ".claude/skills/own/run.py": "import os\n"})
        said = self.run_in(self.folder, "just", "check-python", fails=None)
        self.assertIn("unused-import", said)
        self.git(self.folder, "rm", "-q", ".claude/skills/own/run.py")

        self.commit(self.folder, {"tool.py": "import sys\nimport os\nprint( os.name,sys.argv )\n"})
        self.run_in(self.folder, "just", "fmt-python")
        self.assertEqual(
            (self.folder / "tool.py").read_text(encoding="utf-8"),
            "import os\nimport sys\n\nprint(os.name, sys.argv)\n",
        )

    @unittest.skipUnless(shutil.which("cargo"), "cargo is not installed")
    def test_a_warning_fails_the_docs_and_clippy(self) -> None:
        manifest = '[package]\nname = "tiny"\nversion = "0.1.0"\nedition = "2024"\n'
        code = "//! Tiny.\n\n/// Adds one.\npub fn one(n: u32) -> u32 {\n    n + 1\n}\n"
        self.commit(self.folder, {"Cargo.toml": manifest, "src/lib.rs": code})
        self.run_in(self.folder, "cargo", "generate-lockfile", "-q")
        self.run_in(self.folder, "just", "docs")
        self.run_in(self.folder, "just", "clippy")

        self.commit(self.folder, {"src/lib.rs": code.replace("one.", "[`gone`].")})
        self.assertIn("unresolved link", self.run_in(self.folder, "just", "docs", fails=True))
        self.commit(self.folder, {"src/lib.rs": code.replace("n + 1", "return n + 1;")})
        self.assertIn("needless_return", self.run_in(self.folder, "just", "clippy", fails=True))

    def test_an_older_rust_fails_clippy(self) -> None:
        tools = self.temp / "tools"
        tools.mkdir()
        self.env["PATH"] = f"{tools}{os.pathsep}{self.env['PATH']}"
        for version, fails in (("1.9.0", True), ("1.99.1", True), ("1.100.0", False)):
            # The shell of the recipes starts the first on Windows, and the second elsewhere.
            (tools / "cargo.cmd").write_text(f"@echo cargo {version}\n", encoding="utf-8")
            (tools / "cargo").write_text(f"#!/bin/sh\necho cargo {version}\n", encoding="utf-8")
            (tools / "cargo").chmod(0o755)
            said = self.run_in(self.folder, "just", "clippy", fails=fails)
            self.assertIn("rustup update stable" if fails else "cargo 1.100.0", said)

    @unittest.skipUnless(shutil.which("cargo"), "cargo is not installed")
    def test_an_unused_dependency_fails_clippy(self) -> None:
        def manifest(name: str) -> str:
            return f'[package]\nname = "{name}"\nversion = "0.1.0"\nedition = "2024"\n'

        needs = '\n[dependencies]\ndep = { path = "dep" }\n'
        self.commit(
            self.folder,
            {
                "Cargo.toml": manifest("tiny") + needs,
                "src/lib.rs": "",
                "dep/Cargo.toml": manifest("dep"),
                "dep/src/lib.rs": "",
            },
        )
        self.run_in(self.folder, "cargo", "generate-lockfile", "-q")
        said = self.run_in(self.folder, "just", "clippy", fails=True)
        self.assertIn("unused dependency `dep`", said)

        self.commit(self.folder, {"src/lib.rs": "use dep as _;\n"})
        self.run_in(self.folder, "just", "clippy")
