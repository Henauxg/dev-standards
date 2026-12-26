import shutil
import tomllib
import unittest

from repos import ROOT, RepoTest

SCRIPT = "standards/rust/workspace_hack.py"
WORKSPACE = '[workspace]\nmembers = ["crates/*"]\nresolver = "3"\n'
ANDROID = "[target.'cfg(not(target_os = \"android\"))'.dependencies]\n"
LINE = 'workspace_hack = { path = "../workspace_hack" }\n'


def manifest(name: str, needs: str = "") -> str:
    return f'[package]\nname = "{name}"\nversion = "0.1.0"\nedition = "2024"\n{needs}'


@unittest.skipUnless(shutil.which("cargo-hakari"), "cargo-hakari is not installed")
class WorkspaceHackTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.folder = self.repo("project")
        # Two crates that need other features of a third, all without the network.
        self.commit(
            self.folder,
            {
                "Cargo.toml": WORKSPACE + 'exclude = ["lib"]\n',
                "lib/Cargo.toml": manifest("lib", "[features]\na = []\nb = []\n"),
                "lib/src/lib.rs": "",
                "crates/one/Cargo.toml": manifest(
                    "one", '[dependencies]\nlib = { path = "../../lib", features = ["a"] }\n'
                ),
                "crates/one/src/lib.rs": "//! One.\n#![allow(\n    dead_code\n)]\n\nmod part;\n",
                "crates/one/src/part.rs": "",
                "crates/two/Cargo.toml": manifest(
                    "two", '[dependencies]\nlib = { path = "../../lib", features = ["b"] }\n'
                ),
                "crates/two/src/main.rs": "/// Starts.\nfn main() {}\n",
            },
        )

    def text(self, path: str) -> str:
        return (self.folder / path).read_text(encoding="utf-8")

    def hack(self, *args: str, fails: bool = False) -> str:
        return self.script(self.folder, SCRIPT, *args, fails=fails)

    def test_it_sets_up_a_workspace_that_builds(self) -> None:
        self.assertEqual(self.hack("--check"), "", "a project without the crate")

        self.assertIn("up to date", self.hack())

        self.hack("--check")
        self.run_in(self.folder, "cargo", "check", "-q", "--offline", "--workspace")
        for name in ("one", "two"):
            about = tomllib.loads(self.text(f"crates/{name}/Cargo.toml"))
            [table] = about["target"].values()
            self.assertEqual(
                table["dependencies"], {"workspace_hack": {"path": "../workspace_hack"}}
            )
        code = self.text("crates/one/src/lib.rs")
        self.assertTrue(code.startswith("//! One.\n#![allow(\n    dead_code\n)]\n\n// Cargo"), code)
        self.assertTrue(code.endswith("use workspace_hack as _;\n\nmod part;\n"), code)
        code = self.text("crates/two/src/main.rs")
        self.assertTrue(code.endswith("use workspace_hack as _;\n\n/// Starts.\nfn main() {}\n"))

    def test_a_second_run_changes_nothing(self) -> None:
        self.hack()
        self.commit(self.folder, {})
        self.hack()
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")

    def test_a_new_crate_is_named_then_added(self) -> None:
        self.hack()
        self.commit(
            self.folder,
            {
                "crates/three/Cargo.toml": manifest("three", ANDROID),
                "crates/three/src/lib.rs": "",
            },
        )
        said = self.hack("--check", fails=True)
        self.assertIn("three", said)
        self.assertIn("just update-workspace-hack", said)

        self.hack()
        self.hack("--check")
        self.assertIn(LINE, self.text("crates/three/Cargo.toml"))

    def test_a_line_that_a_crate_has_is_kept(self) -> None:
        self.hack()
        needs = ANDROID + LINE
        self.commit(
            self.folder,
            {"crates/three/Cargo.toml": manifest("three", needs), "crates/three/src/lib.rs": ""},
        )
        self.commit(self.folder, {"crates/three/src/lib.rs": "use workspace_hack as _;\n"})
        self.hack()
        self.assertEqual(self.text("crates/three/Cargo.toml"), manifest("three", needs))
        self.assertEqual(self.text("crates/three/src/lib.rs"), "use workspace_hack as _;\n")

    def test_the_ends_of_lines_are_kept(self) -> None:
        for path in ("crates/one/Cargo.toml", "crates/one/src/lib.rs"):
            file = self.folder / path
            file.write_bytes(file.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
        self.hack()
        for path in ("crates/one/Cargo.toml", "crates/one/src/lib.rs"):
            text = (self.folder / path).read_bytes()
            self.assertEqual(text.count(b"\n"), text.count(b"\r\n"), path)

    def test_a_single_crate_does_not_need_it(self) -> None:
        self.git(self.folder, "rm", "-q", "-r", "crates/two")
        self.assertIn("single crate", self.hack(fails=True))
        self.assertFalse((self.folder / "crates/workspace_hack").exists())


class SettingsTest(RepoTest):
    @unittest.skipUnless(shutil.which("cargo"), "cargo is not installed")
    def test_cargo_reads_the_shared_settings(self) -> None:
        folder = self.repo("project")
        shutil.copytree(ROOT / "standards", folder / "docs/standards")
        include = 'include = ["../docs/standards/rust/cargo_config.toml"]\n'
        code = 'fn main() {\n    println!("{}", env!("CLIPPY_CONF_DIR"));\n}\n'
        self.commit(
            folder,
            {"Cargo.toml": manifest("tiny"), "src/main.rs": code, ".cargo/config.toml": include},
        )
        self.env.pop("CLIPPY_CONF_DIR", None)
        said = self.run_in(folder, "cargo", "run", "-v", "--offline", fails=None)
        self.assertIn("debuginfo=line-tables-only", said)
        settings = said.splitlines()[0]
        self.assertTrue((folder / settings / "clippy.toml").exists(), said)
