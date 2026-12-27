import re
import shutil
import tomllib
import unittest

from repos import ROOT, RepoTest

SCRIPT = "standards/rust/workspace_hack.py"
WORKSPACE = '[workspace]\nmembers = ["crates/*"]\nresolver = "3"\n'
ANDROID = "[target.'cfg(not(target_os = \"android\"))'.dependencies]\n"
TABLE = (
    '[target.\'cfg(not(any(target_os = "android", target_os = "ios", '
    'target_family = "wasm", target_env = "musl")))\'.dependencies]'
)
LINE = 'workspace_hack = { path = "../workspace_hack" }\n'
HELPER = "crates/workspace_hack/Cargo.toml"
ATTRIBUTES = "crates/workspace_hack/.gitattributes"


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
        self.run_in(self.folder, "cargo", "fmt", "--check", "-p", "two")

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
        lock = self.text("Cargo.lock")
        self.assertIn("just update-workspace-hack", self.hack("--check", fails=True))
        self.assertEqual(self.text("Cargo.lock"), lock)

        self.run_in(self.folder, "cargo", "metadata", "-q", "--offline", "--format-version", "1")
        said = self.hack("--check", fails=True)
        self.assertIn("three", said)
        self.assertIn("workspace_hack is out of date", said)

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

    def test_the_line_endings_are_kept(self) -> None:
        for path in ("crates/one/Cargo.toml", "crates/one/src/lib.rs"):
            file = self.folder / path
            file.write_bytes(file.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
        self.hack()
        for path in ("crates/one/Cargo.toml", "crates/one/src/lib.rs"):
            text = (self.folder / path).read_bytes()
            self.assertEqual(text.count(b"\n"), text.count(b"\r\n"), path)

    def checkout_on_windows(self) -> bytes:
        """What git for Windows writes when it checks out the manifest of the helper crate."""
        self.commit(self.folder, {})
        self.git(self.folder, "config", "core.autocrlf", "true")
        (self.folder / HELPER).unlink()
        self.git(self.folder, "checkout", "--", HELPER)
        return (self.folder / HELPER).read_bytes()

    def test_git_for_windows_keeps_the_line_endings_of_the_helper_crate(self) -> None:
        self.hack()
        self.assertNotIn(b"\r", self.checkout_on_windows())
        self.hack("--check")

    def test_a_helper_crate_without_attributes_gets_them(self) -> None:
        self.hack()
        (self.folder / ATTRIBUTES).unlink()
        self.hack()
        self.assertNotIn(b"\r", self.checkout_on_windows())

    def test_a_helper_crate_with_windows_line_endings_is_repaired(self) -> None:
        self.hack()
        file = self.folder / HELPER
        (self.folder / ATTRIBUTES).unlink()
        before = file.read_bytes()
        file.write_bytes(before.replace(b"\n", b"\r\n"))

        said = self.hack("--check", fails=True)
        self.assertIn(f"{HELPER} has Windows line endings", said)
        self.assertIn("just update-workspace-hack", said)

        self.hack()
        self.assertEqual(file.read_bytes(), before)
        self.hack("--check")
        self.assertNotIn(b"\r", self.checkout_on_windows())

    def test_windows_line_endings_that_cargo_hakari_accepts_pass(self) -> None:
        self.hack()
        file = self.folder / HELPER
        file.write_bytes(file.read_bytes().replace(b"\n", b"\r\n", 1))
        self.hack("--check")

    def test_the_attributes_that_the_folder_has_are_kept(self) -> None:
        self.hack()
        # `cargo hakari init` writes the second one. Git ignores its `-crlf` if a file sets `text`.
        for rule in ("*.rs diff=rust", "Cargo.toml merge=binary -crlf"):
            with self.subTest(rule):
                self.commit(self.folder, {".gitattributes": "* text=auto\n", ATTRIBUTES: rule})
                self.hack()
                self.hack()
                text = self.text(ATTRIBUTES)
                self.assertTrue(text.startswith(f"{rule}\n\n#"), text)
                self.assertEqual(text.count("eol=lf"), 1, text)
                self.assertNotIn(b"\r", self.checkout_on_windows())

    def test_a_folder_that_is_not_in_the_workspace_is_replaced(self) -> None:
        members = 'members = ["crates/one", "crates/two"]'
        self.commit(
            self.folder,
            {
                "Cargo.toml": WORKSPACE.replace('members = ["crates/*"]', members),
                HELPER: manifest("other"),
            },
        )
        self.hack()
        self.assertIn('name = "workspace_hack"', self.text(HELPER))
        self.hack("--check")

    def test_some_systems_build_without_it(self) -> None:
        self.hack()
        for system, count in (
            ("x86_64-pc-windows-msvc", 2),
            ("x86_64-unknown-linux-gnu", 2),
            ("x86_64-unknown-linux-musl", 0),
            ("aarch64-linux-android", 0),
            ("aarch64-apple-ios", 0),
            ("wasm32-unknown-unknown", 0),
        ):
            tree = self.run_in(
                self.folder,
                "cargo",
                "tree",
                "--offline",
                "--target",
                system,
                "-p",
                "one",
                "-p",
                "two",
            )
            self.assertEqual(tree.count("── workspace_hack"), count, system)

    def test_the_line_goes_after_the_head_of_the_file(self) -> None:
        body = "/// Starts.\nfn main() {}\n"
        for head in (
            "",
            "\ufeff//! Two.\n",
            "#!/usr/bin/env run\n",
            "// A licence.\n\n",
            "/* A licence. /* Nested. */ */\n\n",
            "/*! Two. */\n",
            '#![doc = "]"]\n#![allow(dead_code /* ] */)] // ]\n',
            '#![doc = r#"a "] b"#]\n//! More.\n',
        ):
            with self.subTest(head):
                self.commit(self.folder, {"crates/two/src/main.rs": head + body})
                self.hack()
                code = self.text("crates/two/src/main.rs")
                self.assertTrue(code.startswith(head.rstrip()), code)
                self.assertTrue(code.endswith(f"use workspace_hack as _;\n\n{body}"), code)
                self.run_in(self.folder, "cargo", "check", "-q", "--offline", "-p", "two")

    def test_a_comment_about_the_first_item_stays_with_it(self) -> None:
        for body in ("// Starts.\nfn main() {}\n", "/** Starts. */\nfn main() {}\n"):
            self.commit(self.folder, {"crates/two/src/main.rs": f"\ufeff{body}"})
            self.hack()
            code = self.text("crates/two/src/main.rs")
            self.assertTrue(code.endswith(f"use workspace_hack as _;\n\n{body}"), code)

    def test_a_crate_that_the_settings_leave_out_stays_without_it(self) -> None:
        self.commit(self.folder, {"crates/three/src/lib.rs": ""})
        self.commit(self.folder, {"crates/three/Cargo.toml": manifest("three")})
        others = {
            "crates/four/Cargo.toml": manifest("four", f"{TABLE}\n\n[features]\na = []\n"),
            "crates/four/src/lib.rs": "//! Four.\n\nmod part;\n",
            "crates/four/src/part.rs": "",
        }
        self.commit(self.folder, others)
        self.hack()
        self.assertIn("workspace_hack", self.text("crates/three/Cargo.toml"))
        self.assertIn("workspace_hack", self.text("crates/four/Cargo.toml"))

        settings = self.text(".config/hakari.toml")
        left_out = '\n[final-excludes]\nworkspace-members = ["three", "four"]\n'
        self.commit(self.folder, {".config/hakari.toml": settings + left_out})
        for _ in range(2):
            self.hack()
            self.hack("--check")
            self.assertEqual(self.text("crates/three/Cargo.toml"), manifest("three"))
            self.assertEqual(self.text("crates/three/src/lib.rs"), "")
            self.assertEqual(
                self.text("crates/four/Cargo.toml"), manifest("four", "\n[features]\na = []\n")
            )
            self.assertEqual(self.text("crates/four/src/lib.rs"), "//! Four.\n\nmod part;\n")

        self.commit(
            self.folder, {"crates/three/Cargo.toml": manifest("three", TABLE + "\n" + LINE)}
        )
        self.commit(self.folder, {"crates/three/src/lib.rs": "use workspace_hack as _;\n"})
        self.assertIn("to delete by hand", self.hack(fails=True))

    def test_a_crate_that_is_left_out_gets_its_files_back(self) -> None:
        self.commit(self.folder, {"crates/three/Cargo.toml": manifest("three")})
        self.commit(self.folder, {"crates/three/src/lib.rs": ""})
        self.hack()
        settings = self.text(".config/hakari.toml")
        left_out = '\n[final-excludes]\nworkspace-members = ["three"]\n'
        extra = '[dependencies]\nworkspace_hack-extra = { path = "../../lib", package = "lib" }\n'
        for code in ("//! Docs only.\n", "\ufefffn a() {}\n", "\ufeff//! A.\n", "", "fn a() {}\n"):
            for by_hand in (False, True):
                with self.subTest(code, by_hand=by_hand):
                    before = {
                        ".config/hakari.toml": settings,
                        "crates/three/Cargo.toml": manifest("three", extra),
                        "crates/three/src/lib.rs": code,
                    }
                    self.commit(self.folder, before)
                    self.hack()
                    self.assertIn("use workspace_hack", self.text("crates/three/src/lib.rs"))
                    after = {".config/hakari.toml": settings + left_out}
                    if by_hand:
                        after["crates/three/Cargo.toml"] = manifest("three", extra)
                    self.commit(self.folder, after)
                    self.hack()
                    self.assertEqual(self.text("crates/three/Cargo.toml"), manifest("three", extra))
                    self.assertEqual(self.text("crates/three/src/lib.rs"), code)

    def test_the_settings_of_another_helper_crate_are_kept(self) -> None:
        settings = 'hakari-package = "my-hack"\n'
        self.commit(self.folder, {".config/hakari.toml": settings})
        self.assertIn("my-hack", self.hack(fails=True))
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")

        self.commit(self.folder, {".config/hakari.toml": "[final-excludes]\n"})
        self.assertIn('lacks the line `hakari-package = "workspace_hack"`', self.hack(fails=True))

    def test_nothing_is_changed_when_cargo_cannot_read_the_result(self) -> None:
        # The same table in another spelling, which TOML does not allow twice.
        table = re.sub(r"'(.*)'", r'"\1"', TABLE.replace('"', '\\"'))
        self.commit(self.folder, {"crates/two/Cargo.toml": manifest("two", f"{table}\n")})
        said = self.hack(fails=True)
        self.assertIn("the script restored them", said)
        self.assertIn("crates", said)
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")
        self.assertFalse((self.folder / "crates/workspace_hack").exists())
        self.assertFalse((self.folder / ".config").exists())

    def test_the_helper_crate_stays_inside_the_workspace(self) -> None:
        self.commit(
            self.folder,
            {
                "Cargo.toml": manifest("root") + '[workspace]\nmembers = ["one"]\n',
                "src/lib.rs": "",
                "one/Cargo.toml": manifest("one"),
                "one/src/lib.rs": "",
            },
        )
        self.hack()
        self.assertTrue((self.folder / "workspace_hack/Cargo.toml").exists())
        self.assertIn('{ path = "workspace_hack" }', self.text("Cargo.toml"))

    def test_the_helper_crate_is_not_in_an_excluded_folder(self) -> None:
        crates = {
            f"tools/{name}/{path}": text
            for name in ("a", "b")
            for path, text in (("Cargo.toml", manifest(name)), ("src/lib.rs", ""))
        }
        members = '[workspace]\nmembers = ["tools/a", "tools/b"]\nexclude = ["tools", {}]\n'
        everything = members.format('"workspace_hack"')
        self.commit(self.folder, {"Cargo.toml": everything, **crates})
        self.assertIn("Change `exclude`", self.hack(fails=True))
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")

        self.commit(self.folder, {"Cargo.toml": members.format("")})
        self.hack()
        self.hack("--check")
        self.assertTrue((self.folder / "workspace_hack/Cargo.toml").exists())

    def test_a_crate_may_be_beside_the_workspace(self) -> None:
        self.commit(
            self.folder,
            {
                "main/Cargo.toml": '[workspace]\nmembers = ["a", "../beside"]\n',
                "main/a/Cargo.toml": manifest("a"),
                "main/a/src/lib.rs": "",
                "beside/Cargo.toml": manifest("beside") + 'workspace = "../main"\n',
                "beside/src/lib.rs": "",
            },
        )
        said = self.script(self.folder / "main", SCRIPT)
        self.assertIn("Changed ../beside/Cargo.toml", said)
        self.assertIn("up to date", said)

    def test_the_file_that_names_the_crate(self) -> None:
        programs = (
            '[features]\nx = []\n[[bin]]\nname = "a"\npath = "a.rs"\nrequired-features = ["x"]\n'
            '[[bin]]\nname = "b"\npath = "b.rs"\n'
        )
        self.commit(
            self.folder,
            {
                "crates/two/Cargo.toml": manifest("two", programs),
                "crates/two/a.rs": "fn main() {}\n",
                "crates/two/b.rs": "fn main() {}\n",
                "crates/three/Cargo.toml": manifest("three"),
                "crates/three/tests/it.rs": "",
            },
        )
        self.git(self.folder, "rm", "-q", "-r", "crates/two/src")
        self.hack()
        self.assertIn("use workspace_hack", self.text("crates/two/b.rs"))
        self.assertNotIn("use workspace_hack", self.text("crates/two/a.rs"))
        self.assertIn("use workspace_hack", self.text("crates/three/tests/it.rs"))

    def test_a_single_crate_does_not_need_it(self) -> None:
        self.git(self.folder, "rm", "-q", "-r", "crates/two")
        self.assertIn("single crate", self.hack(fails=True))
        self.assertFalse((self.folder / "crates/workspace_hack").exists())

    def test_a_crate_that_is_left_alone_is_told_what_to_delete(self) -> None:
        self.hack()
        left_out = '\n[final-excludes]\nworkspace-members = ["two"]\n'
        settings = self.text(".config/hakari.toml") + left_out
        self.commit(self.folder, {".config/hakari.toml": settings})
        self.assertIn("Delete workspace_hack, .config/hakari.toml", self.hack(fails=True))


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
