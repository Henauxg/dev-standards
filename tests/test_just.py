import os
import shutil
import subprocess
import tomllib
import unittest

from repos import PYTHON, ROOT, RepoTest

PYTHON_IMPORT = "import 'docs/standards/just/python.just'\n"
TYPESCRIPT_IMPORT = "import 'docs/standards/just/typescript.just'\n"
IMPORT = "import 'docs/standards/just/rust.just'\n\ndefault:\n    @just --list\n"

# What the standard allows, though a lint is about it.
ALLOWED = """
use std::time::Duration;

#[derive(Clone, Copy)]
pub enum Shape {
    Round,
    Square,
}

impl Shape {
    pub fn sides(self) -> u32 {
        use Shape::*;
        match self {
            Round => 0,
            Square => 4,
        }
    }
}

pub fn left(limit: Duration, spent: Duration) -> Duration {
    limit.saturating_sub(spent)
}

mod shapes {
    pub fn area() -> u32 {
        1
    }
}

#[cfg_attr(not(test), expect(clippy::wildcard_imports, reason = "a sample"))]
use shapes::*;

pub fn twice() -> u32 {
    area() * 2
}

#[expect(clippy::indexing_slicing, reason = "an array of three has a first item")]
pub fn first(items: &[u8; 3], at: usize) -> u8 {
    items[at % 3]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_counts() {
        let sides = [Shape::Square.sides()];
        assert_eq!(sides[0], *[4, 5].first().unwrap());
    }
}
"""

# As the standard says for the files under `tests/`: Clippy checks their helpers in a workspace.
ALLOWED_TESTS = """
#![cfg(test)]

mod support;

fn helper(items: &[u8]) -> u8 {
    if items.len() > 9 {
        panic!("too many");
    }
    items[0] + *items.first().unwrap() + support::last(items)
}

#[test]
fn it_adds() {
    assert_eq!(helper(&[1]), 3);
}
"""

ALLOWED_SUPPORT = """
pub fn last(items: &[u8]) -> u8 {
    *items.last().expect("an item")
}
"""

# Each lint of the standard at least once, and some of the functions it bans.
FORBIDDEN = """
mod folder;

use std::collections::*;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

#[allow(clippy::len_zero)]
pub fn silenced(map: &HashMap<u8, u8>) -> bool {
    map.len() == 0
}

pub fn panics(at: usize, items: &[u8]) -> u8 {
    match at {
        0 => todo!(),
        1 => unimplemented!(),
        2 => unreachable!(),
        3 => panic!("no"),
        4 => *items.first().unwrap(),
        5 => *items.first().expect("no"),
        _ => items[at],
    }
}

pub fn left(limit: Duration, spent: Duration) -> Duration {
    limit - spent
}

pub fn save(is_damaged: bool, may_replace: bool) -> bool {
    is_damaged && may_replace
}

pub fn named(name: &Option<String>) -> bool {
    name.is_some()
}

pub fn show(items: &[u8]) {
    items.iter().for_each(|item| println!("{item}"));
}

pub fn read(at: &u8) -> u8 {
    unsafe { std::ptr::read(at) }
}

pub fn banned(count: &Mutex<u8>) -> u8 {
    let _ = std::panic::catch_unwind(|| 1);
    let _ = std::env::set_current_dir("/");
    *count.lock().unwrap_or_else(PoisonError::into_inner)
}
"""


@unittest.skipUnless(shutil.which("just"), "just is not installed")
class JustTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.folder = self.repo("project")
        shutil.copytree(ROOT / "standards", self.folder / "docs/standards")
        self.commit(self.folder, {"justfile": IMPORT, "sub/file": ""})
        self.env["RUSTC_WRAPPER"] = ""

    def would_run(self, *recipe: str, wrapper: str = "sccache") -> list[str]:
        """The commands of a recipe, which just prints as errors."""
        done = subprocess.run(
            ["just", "--dry-run", *recipe],
            check=False,
            cwd=self.folder,
            env={**self.env, "RUSTC_WRAPPER": wrapper},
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

    def test_only_a_project_with_the_helper_crate_checks_it(self) -> None:
        command = "docs/standards/rust/workspace_hack.py --check"
        for recipe in ("check", "check-merge"):
            self.assertNotIn(command, "\n".join(self.would_run(recipe)))
        self.commit(self.folder, {".config/hakari.toml": ""})
        for recipe in ("check", "check-merge"):
            self.assertIn(command, "\n".join(self.would_run(recipe)))

    def test_only_a_project_with_migrations_checks_and_formats_them(self) -> None:
        script = "docs/standards/databases/migrations.py"
        recipes = {"check": " --check", "check-merge": " --check", "fmt": ""}
        for recipe in recipes:
            self.assertNotIn(script, "\n".join(self.would_run(recipe)))

        own = '\nmigrations := "db/one db/two"\nsql_dialect := "postgres"\n'
        for more in ("", "\nfmt: fmt-rust\n\ncheck-merge: fmt-check clippy\n"):
            self.commit(self.folder, {"justfile": IMPORT + own + more})
            for recipe, option in recipes.items():
                command = f"{script}{option} --dialect postgres db/one db/two"
                self.assertIn(command, "\n".join(self.would_run(recipe)))

    def test_the_recipe_runs_the_script_of_the_migrations(self) -> None:
        own = '\nmigrations := "migrations"\n'
        self.commit(self.folder, {"justfile": IMPORT + own, "migrations/0001_a.sql": "SELECT 1;\n"})
        self.assertIn("are not formatted", self.run_in(self.folder, "just", "fmt-migrations"))

    def test_the_recipes_use_sccache_where_it_is_installed(self) -> None:
        show = "\nshow:\n    @{{ python }} show.py\n"
        code = "import os\n\nprint(repr(os.environ['RUSTC_WRAPPER']))\n"
        self.commit(self.folder, {"justfile": IMPORT + show, "show.py": code})
        folders = self.env["PATH"].split(os.pathsep)
        without = [one for one in folders if shutil.which("sccache", path=one) is None]
        self.env["PATH"] = os.pathsep.join(without)
        del self.env["RUSTC_WRAPPER"]
        just = shutil.which("just") or "just"
        self.assertEqual(self.run_in(self.folder, just, "show"), "''")

        tools = self.temp / "tools"
        tools.mkdir()
        # Windows finds the first, and other systems the second.
        (tools / "sccache.cmd").write_text("", encoding="utf-8")
        (tools / "sccache").write_text("#!/bin/sh\n", encoding="utf-8")
        (tools / "sccache").chmod(0o755)
        self.env["PATH"] = os.pathsep.join([str(tools), *without])
        self.assertIn("sccache", self.run_in(self.folder, just, "show"))

        for chosen in ("", "mine"):
            self.env["RUSTC_WRAPPER"] = chosen
            self.assertEqual(self.run_in(self.folder, just, "show"), repr(chosen))

    def test_a_build_goes_on_when_the_server_of_sccache_ends(self) -> None:
        name = "SCCACHE_IGNORE_SERVER_IO_ERROR"
        self.env.pop(name, None)
        self.assertEqual(self.run_in(self.folder, "just", "--evaluate", name), "1")

    def test_worktrees_share_the_libraries_in_the_cache(self) -> None:
        for name, value in (
            ("SCCACHE_BASEDIRS_GIT_ROOT", "true"),
            ("SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS", "CARGO_MANIFEST_DIR,CARGO_MANIFEST_PATH"),
        ):
            self.env.pop(name, None)
            self.assertEqual(self.run_in(self.folder, "just", "--evaluate", name), value)
            self.env[name] = "mine"
            self.assertEqual(self.run_in(self.folder, "just", "--evaluate", name), "mine")

    def test_a_build_without_sccache_says_so_once(self) -> None:
        said = "sccache is not installed"
        for wrapper, count in (("", 1), ("sccache", 0)):
            for recipe, times in (
                (["check"], count),
                (["test-crate", "tiny"], count),
                (["fmt"], 0),
            ):
                commands = "\n".join(self.would_run(*recipe, wrapper=wrapper))
                self.assertEqual(commands.count(said), times, recipe)

    def test_one_crates_tests(self) -> None:
        self.assertEqual(
            self.would_run("test-crate", "tiny"), ["cargo test -q -p tiny --all-features --locked"]
        )

    def test_the_projects_recipes_and_variables_replace_the_shared_ones(self) -> None:
        own = (
            'cargo_scope := "--workspace"\ncargo_fmt := "cargo fmt"\n\n'
            "check: check-rust check-links\n\ncheck-links:\n    own links\n\ntest:\n    own tests\n"
        )
        self.commit(self.folder, {"justfile": IMPORT + "\n" + own})

        commands = self.would_run("check")
        self.assertEqual(commands[0], "cargo fmt --all -- --check")
        self.assertTrue(commands[1].startswith("cargo clippy -q --workspace --all-targets "))
        self.assertEqual(commands[-2:], ["own tests", "own links"])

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

    def test_typescript_code_joins_the_shared_recipes(self) -> None:
        own = (
            "\ncheck: check-ts check-rust\n\nfmt: fmt-rust fmt-ts\n"
            "\ncheck-merge: check-ts fmt-check clippy\n"
        )
        files = {"justfile": TYPESCRIPT_IMPORT + IMPORT + own, "deno.json": "{}\n"}
        self.commit(self.folder, files)
        for recipe, deno in (
            ("check", "deno check --quiet --frozen"),
            ("check-merge", "deno lint"),
            ("fmt", "deno fmt --quiet"),
        ):
            commands = "\n".join(self.would_run(recipe))
            self.assertIn("cargo +nightly fmt", commands)
            self.assertIn(deno, commands)

    @unittest.skipUnless(shutil.which("deno"), "deno is not installed")
    def test_typescript_code_is_checked_beside_rust_code(self) -> None:
        settings = '{ "exclude": ["docs/standards", "web"], "fmt": { "include": ["**/*.ts"] } }\n'
        good = "export const count: number = 1;\n"
        # The settings must keep Deno away from the last two files.
        files = {
            "justfile": TYPESCRIPT_IMPORT + IMPORT,
            "page.md": "* one\n",
            "web/page.ts": "document.title = 1\n",
        }
        tool = self.folder / "tool.ts"
        # Deno refuses the line ends that Python writes on Windows.
        tool.write_text(good, encoding="utf-8", newline="\n")
        self.commit(self.folder, files)
        for recipe in ("check-ts", "fmt-ts"):
            said = self.run_in(self.folder, "just", recipe, fails=True)
            self.assertIn("add a deno.json", said)

        self.commit(self.folder, {"deno.json": settings})
        self.run_in(self.folder, "just", "check-ts")
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")

        mistakes = {
            "not formatted": "export const count = 1\n",
            "no-explicit-any": 'export const count: any = "";\n',
            "not assignable": 'export const count: number = "";\n',
        }
        self.env["NO_COLOR"] = "1"
        for name, code in mistakes.items():
            tool.write_text(code, encoding="utf-8", newline="\n")
            self.assertIn(name, self.run_in(self.folder, "just", "check-ts", fails=True))

        tool.write_text("export const count = 1\n", encoding="utf-8", newline="\n")
        self.run_in(self.folder, "just", "fmt-ts")
        self.assertEqual(tool.read_text(encoding="utf-8"), "export const count = 1;\n")
        self.assertEqual(self.git(self.folder, "status", "--porcelain").split(), ["M", "tool.ts"])

    def test_the_python_recipes_alone_name_the_python_to_run(self) -> None:
        own = "\nshow:\n    {{ python }} tool.py\n"
        self.commit(self.folder, {"justfile": PYTHON_IMPORT + own})
        [command] = self.would_run("show")
        self.assertRegex(command, r"^python3? tool\.py$")

    def test_a_nix_shell_names_the_folder_of_the_python_tools(self) -> None:
        self.commit(self.folder, {"justfile": PYTHON_IMPORT + IMPORT})
        for given, start in (("", ".python-tools/"), ("nix/tools/bin", "nix/tools/bin/")):
            self.env["PYTHON_TOOLS"] = given
            for recipe, count in (("check-python", 5), ("fmt-python", 2)):
                commands = self.would_run(recipe)
                installs = [line for line in commands if line.startswith("uv sync ")]
                self.assertEqual(len(installs), 0 if given else 1)
                tools = [line for line in commands if line.startswith(start)]
                self.assertEqual(len(tools), count)
                self.assertEqual(len(commands), len(installs) + len(tools))

    @unittest.skipUnless(shutil.which("uv"), "uv is not installed")
    def test_the_users_environments_do_not_disturb_the_python_tools(self) -> None:
        self.commit(
            self.folder,
            {"justfile": PYTHON_IMPORT + IMPORT, "tool.py": "import own\n\nprint(own)\n"},
        )
        self.run_in(self.folder, PYTHON, "-m", "venv", "--without-pip", ".venv")
        packages = next((self.folder / ".venv").rglob("site-packages"))
        (packages / "own.py").write_text("", encoding="utf-8")
        other = self.temp / "other"
        self.env |= {
            "PYTHON_TOOLS": "",
            "UV_DEFAULT_INDEX": "https://mirror.invalid/simple",
            "UV_EXCLUDE_NEWER": "2026-01-01",
            "UV_PROJECT_ENVIRONMENT": str(other),
        }
        # ty prefers an active environment to the project's own.
        for active in ("VIRTUAL_ENV", "CONDA_PREFIX"):
            self.env.pop(active, None)
        # ty also finds the project's own packages.
        self.run_in(self.folder, "just", "check-python")
        self.assertFalse(other.exists())

    def test_the_python_tools_leave_every_copy_alone(self) -> None:
        skills = {f".claude/skills/{one.name}" for one in (ROOT / "skills").iterdir()}
        for name, table in (("ruff.toml", None), ("ty.toml", "src")):
            text = (ROOT / "standards/python" / name).read_text(encoding="utf-8")
            settings = tomllib.loads(text)
            left = settings["extend-exclude"] if table is None else settings[table]["exclude"]
            self.assertEqual(set(left), {*skills, "docs/standards"})

    @unittest.skipUnless(
        shutil.which("uv") or os.environ.get("PYTHON_TOOLS"), "uv is not installed"
    )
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

    @unittest.skipUnless(shutil.which("cargo"), "cargo is not installed")
    def test_clippy_has_the_standards_lints(self) -> None:
        self.env["CLIPPY_CONF_DIR"] = str(ROOT / "standards/rust")
        manifest = '[package]\nname = "tiny"\nversion = "0.1.0"\nedition = "2024"\n'
        files = {
            "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\nresolver = "3"\n',
            "crates/tiny/Cargo.toml": manifest,
            "crates/tiny/src/lib.rs": ALLOWED,
            "crates/tiny/tests/whole.rs": ALLOWED_TESTS,
            "crates/tiny/tests/support/mod.rs": ALLOWED_SUPPORT,
        }
        self.commit(self.folder, files)
        self.run_in(self.folder, "cargo", "generate-lockfile", "-q")
        self.run_in(self.folder, "just", "clippy")

        source = "crates/tiny/src"
        self.commit(self.folder, {f"{source}/lib.rs": FORBIDDEN, f"{source}/folder/mod.rs": ""})
        said = self.run_in(self.folder, "just", "clippy", fails=True)
        lints = (ROOT / "standards/rust/lints.txt").read_text(encoding="utf-8").split()
        for lint in lints:
            self.assertIn(f"`-D clippy::{lint.replace('_', '-')}`", said)
        for banned in (
            "panic::catch_unwind",
            "sync::PoisonError::into_inner",
            "env::set_current_dir",
        ):
            self.assertIn(f"disallowed method `std::{banned}`", said)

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
