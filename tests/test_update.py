import json
import os

from repos import RepoTest

MANIFEST = "docs/standards/dev-standards.json"
DECLINED = "docs/dev-standards-declined.toml"
SETTINGS = "docs/standards/rust/rustfmt.toml"
CLIPPY = "clippy:\n    cargo clippy -q -- -D warnings"


class UpdateTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.source = self.repo("source")
        self.commit(
            self.source,
            {"standards/rust/README.md": "one\n", "skills/a/SKILL.md": "a\n", "README.md": "x\n"},
        )
        self.folder = self.repo("project")
        self.commit(self.folder, {".claude/skills/own/SKILL.md": "own\n", "docs/other.md": "o\n"})

    def update(self, *args: str, fails: bool | None = False) -> str:
        source = ("--source", str(self.source))
        return self.script(self.folder, "standards/update.py", *source, *args, fails=fails)

    def copied(self) -> None:
        self.update()
        self.git(self.folder, "commit", "-q", "-m", "copy")

    def text(self, path: str) -> str:
        return (self.folder / path).read_text(encoding="utf-8")

    def test_the_first_copy_is_staged_and_leaves_the_projects_own_files(self) -> None:
        self.assertIn("Commit it", self.update())

        staged = self.git(self.folder, "diff", "--cached", "--name-only").splitlines()
        self.assertEqual(
            staged, [".claude/skills/a/SKILL.md", MANIFEST, "docs/standards/rust/README.md"]
        )
        self.assertEqual(self.git(self.folder, "diff"), "")
        self.assertEqual(self.text(".claude/skills/own/SKILL.md"), "own\n")

    def test_an_update_adds_changes_and_removes(self) -> None:
        self.copied()
        self.git(self.source, "rm", "-q", "-r", "skills/a")
        self.commit(self.source, {"standards/rust/README.md": "two\n", "skills/b/SKILL.md": "b\n"})
        self.update()

        self.assertEqual(self.text("docs/standards/rust/README.md"), "two\n")
        self.assertEqual(self.text(".claude/skills/b/SKILL.md"), "b\n")
        self.assertFalse((self.folder / ".claude/skills/a").exists())
        self.assertEqual(self.text(".claude/skills/own/SKILL.md"), "own\n")

    def test_the_same_version_changes_nothing(self) -> None:
        self.copied()

        self.assertIn("Already the same", self.update())
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")

    def test_a_copy_the_project_changed_is_kept_until_forced(self) -> None:
        self.copied()
        self.commit(self.folder, {"docs/standards/rust/README.md": "mine\n"})

        self.assertIn("docs/standards/rust/README.md", self.update(fails=True))
        self.assertEqual(self.text("docs/standards/rust/README.md"), "mine\n")
        self.update("--force")
        self.assertEqual(self.text("docs/standards/rust/README.md"), "one\n")

    def test_uncommitted_changes_of_a_copy_stop_it(self) -> None:
        self.copied()
        (self.folder / "docs/standards/rust/README.md").write_text("mine\n", encoding="utf-8")

        self.assertIn("uncommitted", self.update(fails=True))
        self.assertEqual(self.text("docs/standards/rust/README.md"), "mine\n")

    def test_the_check_speaks_only_of_a_newer_copy(self) -> None:
        self.assertEqual(self.update("--check"), "", "nothing copied yet")
        self.copied()
        self.assertEqual(self.update("--check"), "", "the same commit")
        self.commit(self.source, {"README.md": "y\n"})
        self.assertEqual(self.update("--check"), "", "a file the project does not get")
        self.commit(self.source, {"skills/a/SKILL.md": "newer\n"})

        said = self.update("--check")
        self.assertIn("newer version (a)", said)
        self.assertIn("/update-dev-standards", said)
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")

    def links(self) -> list[str]:
        return self.git(self.folder, "ls-files", "-s", ".agents").splitlines()

    def link(self, path: str, to: str) -> None:
        # Through the index, since Windows lets few users make a link.
        target = self.temp / "target"
        target.write_text(to, encoding="utf-8")
        blob = self.git(self.folder, "hash-object", "-w", str(target))
        self.git(self.folder, "update-index", "--add", "--cacheinfo", f"120000,{blob},{path}")
        self.git(self.folder, "checkout-index", "-f", path)
        self.git(self.folder, "commit", "-q", "-m", "link")

    def link_skill(self, name: str) -> None:
        self.link(f".agents/skills/{name}", f"../../.claude/skills/{name}")

    def test_it_reminds_of_the_line_that_has_agents_read_the_rules(self) -> None:
        self.assertNotIn("AGENTS.md", self.update("--force"))
        self.commit(self.source, {"standards/develop.md": "rules\n"})
        self.assertIn("read @docs/standards/develop.md", self.update("--force"))
        self.assertIn("read @docs/standards/develop.md", self.update("--check"))

        for name in ("AGENTS.md", "CLAUDE.md"):
            with self.subTest(name):
                line = "Before anything else, read @docs/standards/develop.md and follow it.\n"
                (self.folder / name).write_text(line, encoding="utf-8")
                self.assertNotIn("@docs", self.update("--force"))
                (self.folder / name).unlink()

    def test_a_project_without_agents_skills_gets_no_links(self) -> None:
        self.copied()

        self.assertEqual(self.links(), [])

    def test_a_project_with_agents_skills_gets_a_link_to_each_skill(self) -> None:
        self.link_skill("own")
        self.commit(self.source, {"skills/shared/helper.py": "x\n"})
        self.copied()

        names = [line.split("\t")[1] for line in self.links()]
        self.assertEqual(names, [".agents/skills/a", ".agents/skills/own"])
        self.assertTrue(all(line.startswith("120000") for line in self.links()))
        skill = self.folder / ".agents/skills/a"
        if os.name == "nt" and skill.is_file():
            # Where it may make no link, Git writes a file that holds the path.
            skill = skill.parent / skill.read_text(encoding="utf-8")
        self.assertEqual((skill / "SKILL.md").read_text(encoding="utf-8"), "a\n")

        self.git(self.source, "rm", "-q", "-r", "skills/a")
        self.commit(self.source, {"skills/b/SKILL.md": "b\n"})
        self.update()
        names = [line.split("\t")[1] for line in self.links()]
        self.assertEqual(names, [".agents/skills/b", ".agents/skills/own"])

    def test_a_link_made_by_hand_is_taken_over(self) -> None:
        self.copied()
        self.link_skill("a")

        self.assertIn("Commit it", self.update())
        self.git(self.folder, "commit", "-q", "-m", "links")
        self.assertIn("Already the same", self.update())

    def link_settings(self) -> None:
        self.link("rustfmt.toml", SETTINGS)

    def root_mode(self) -> str:
        return self.git(self.folder, "ls-files", "-s", "rustfmt.toml").split(" ")[0]

    def test_a_link_to_the_settings_becomes_a_copy_that_follows_them(self) -> None:
        self.commit(self.source, {"standards/rust/rustfmt.toml": "max_width = 100\n"})
        self.link_settings()
        self.copied()

        self.assertEqual(self.root_mode(), "100644")
        self.assertFalse((self.folder / "rustfmt.toml").is_symlink())
        self.assertEqual(self.text("rustfmt.toml"), "max_width = 100\n")
        self.assertIn("Already the same", self.update())

        self.commit(self.source, {"standards/rust/rustfmt.toml": "max_width = 90\n"})
        self.copied()
        self.assertEqual(self.text("rustfmt.toml"), "max_width = 90\n")
        self.assertEqual(self.git(self.folder, "status", "--porcelain"), "")

    def test_the_check_speaks_of_a_link_left_at_the_same_version(self) -> None:
        self.commit(self.source, {"standards/rust/rustfmt.toml": "max_width = 100\n"})
        self.copied()
        self.link_settings()

        self.assertIn("(rustfmt.toml)", self.update("--check"))
        self.copied()
        self.assertEqual(self.root_mode(), "100644")
        self.assertEqual(self.update("--check"), "")

    def test_a_copy_of_the_settings_follows_them(self) -> None:
        self.commit(self.source, {"standards/rust/rustfmt.toml": "max_width = 100\n"})
        self.copied()
        self.commit(self.folder, {"rustfmt.toml": "max_width = 100\n"})
        self.commit(self.source, {"README.md": "y\n"})
        self.assertEqual(self.update("--check"), "")

        self.commit(self.source, {"standards/rust/rustfmt.toml": "max_width = 90\n"})
        self.copied()
        self.assertEqual(self.text("rustfmt.toml"), "max_width = 90\n")

        self.commit(self.folder, {"rustfmt.toml": "max_width = 80\n"})
        self.assertIn("\nrustfmt.toml", self.update(fails=True))
        self.assertEqual(self.text("rustfmt.toml"), "max_width = 80\n")

    def test_settings_of_the_projects_own_are_left_alone(self) -> None:
        self.commit(self.source, {"standards/rust/rustfmt.toml": "max_width = 100\n"})
        self.copied()
        self.assertFalse((self.folder / "rustfmt.toml").exists())

        self.commit(self.folder, {"rustfmt.toml": "max_width = 80\n"})
        self.commit(self.source, {"standards/rust/rustfmt.toml": "max_width = 90\n"})
        self.copied()
        self.assertEqual(self.text("rustfmt.toml"), "max_width = 80\n")
        self.assertNotIn("rustfmt.toml", json.loads(self.text(MANIFEST))["files"])

    def test_a_skill_of_the_projects_own_with_the_same_name_is_kept(self) -> None:
        self.copied()
        self.commit(self.folder, {".claude/skills/b/SKILL.md": "mine\n"})
        self.commit(self.source, {"skills/b/SKILL.md": "b\n"})

        self.assertIn(".claude/skills/b/SKILL.md", self.update(fails=True))
        self.assertEqual(self.text(".claude/skills/b/SKILL.md"), "mine\n")

    def test_a_manifest_naming_another_file_removes_nothing(self) -> None:
        self.copied()
        manifest = json.loads(self.text(MANIFEST))
        manifest["files"]["docs/other.md"] = ["100644", "0"]
        self.commit(self.folder, {MANIFEST: json.dumps(manifest)})

        self.assertIn("which is no copy", self.update("--force", fails=True))
        self.assertEqual(self.text("docs/other.md"), "o\n")

    def test_a_manifest_that_cannot_be_read_stops_it(self) -> None:
        self.copied()
        for text in ("{", "{}", '{"commit": "x", "files": {"docs/other.md": "100644"}}'):
            self.commit(self.folder, {MANIFEST: text})
            self.assertIn(f"{MANIFEST} cannot be read", self.update(fails=True))

        (self.folder / MANIFEST).write_text("{}", encoding="utf-16")
        self.commit(self.folder, {})
        self.assertIn(f"{MANIFEST} cannot be read", self.update(fails=True))

    def test_python_code_that_no_recipe_checks_is_named(self) -> None:
        self.commit(self.source, {"standards/just/python.just": "", "skills/a/run.py": "\n"})
        self.assertNotIn("Python", self.update(), "the copies are no code of the project's own")
        self.commit(self.folder, {"tools/own.py": "\n", "Justfile": "check:\n"})
        self.assertIn("Python code yet, such as tools/own.py", self.update())
        self.assertIn("Python code yet, such as tools/own.py", self.update("--check"))
        for other in (
            "# To do: import python.just\n",
            "mod py 'docs/standards/just/python.just'\n",
        ):
            self.commit(self.folder, {"Justfile": other})
            self.assertIn("Python code yet", self.update())

        recipes = "import '../docs/standards/just/python.just'\n"
        dev = {"Justfile": "import 'just/dev.just'\n", "just/dev.just": f"\ufeff{recipes}"}
        self.commit(self.folder, dev)
        self.assertNotIn("Python", self.update())
        self.assertEqual(self.update("--check"), "")

    def test_a_clippy_command_without_the_lints_is_named(self) -> None:
        self.commit(
            self.source, {"standards/rust/lints.txt": "", "standards/just/rust.just": CLIPPY}
        )
        self.assertNotIn("clippy", self.update(), "the copy is no recipe of the project's own")
        self.commit(self.folder, {"justfile": CLIPPY})
        said = self.update()
        self.assertIn("  cargo clippy -q -- -D warnings", said)
        self.assertIn("Import docs/standards/just/rust.just first", said)
        self.assertIn('  clippy-lints-clippy = "<reason>"', said)

        start = "import 'docs/standards/just/rust.just'\n"
        start += "all-shared := '-- -D warnings ' + clippy_lints\n"
        good = "# Not cargo clippy.\na:\n    cargo clippy {{ all-shared }}\n"
        good += "    cargo clippy {{ clippy_lints }}\n"
        self.commit(self.folder, {"justfile": f"{start}{good}b:\n    cargo clippy -p b # →\n"})
        said = self.update("--check")
        named = [line for line in said.splitlines() if "cargo clippy" in line]
        self.assertEqual(named, ["  cargo clippy -p b # →"])
        self.assertNotIn("Import", said)

        self.commit(self.folder, {"justfile": start + good})
        self.assertEqual(self.update("--check"), "")

    def test_the_clippy_command_of_one_recipe_can_be_declined(self) -> None:
        self.commit(self.source, {"standards/rust/lints.txt": ""})
        self.update()
        recipes = (
            "@fuzz *args: a\n    cargo clippy -p f\n[unix]\nb:\n    cd b\n\n    cargo clippy -p b\n"
        )
        self.commit(self.folder, {"justfile": recipes, DECLINED: 'clippy-lints-fuzz = "x"\n'})

        said = self.update("--check")
        self.assertIn("`b` runs Clippy", said)
        self.assertIn('  clippy-lints-b = "<reason>"', said)
        self.assertNotIn("fuzz", said)
        self.assertNotIn("-p f", said)

    def test_the_suggestions_need_no_network(self) -> None:
        self.commit(self.source, {"standards/rust/cargo_config.toml": ""})
        self.copied()
        self.commit(self.folder, {"Cargo.toml": "[package]\n"})
        self.source.rename(self.temp / "gone")

        said = self.update("--check", fails=None)
        self.assertIn('  cargo-settings = "<reason>"', said)
        self.assertIn("dev-standards: ", said)

    def test_a_project_that_lacks_the_settings_of_cargo_is_told(self) -> None:
        self.commit(self.source, {"standards/rust/cargo_config.toml": ""})
        self.assertNotIn("Cargo", self.update(), "a project without Rust code")
        self.commit(self.folder, {"Cargo.toml": "[package]\n"})
        line = 'include = ["../docs/standards/rust/cargo_config.toml"]'
        self.assertIn(line, self.update("--check"))

        for other in (f"# {line}\n", f"[env]\n{line}\n", "include = 1\n", "[\n"):
            self.commit(self.folder, {".cargo/config.toml": other})
            self.assertIn(line, self.update("--check"), other)

        # Cargo reads this table, but Python does not.
        newer = "[env]\nA = {\n    value = 'x',\n}\n"
        self.commit(self.folder, {".cargo/config.toml": newer})
        self.assertIn(line, self.update("--check"))
        self.commit(self.folder, {".cargo/config.toml": f"{line}\n{newer}"})
        self.assertEqual(self.update("--check"), "")

        self.commit(self.folder, {".cargo/config.toml": line + "\n"})
        self.assertEqual(self.update("--check"), "")

    def test_a_suggestion_that_the_project_declined_is_left_out(self) -> None:
        self.commit(
            self.source,
            {"standards/rust/cargo_config.toml": "", "standards/just/python.just": ""},
        )
        self.commit(self.folder, {"Cargo.toml": "[package]\n", "own.py": "\n"})
        said = self.update()
        self.assertIn("Cargo does not read", said)
        self.assertIn("Python code yet", said)
        self.assertIn(f'{DECLINED}, with the reason:\n  python-recipes = "<reason>"\n', said)

        self.commit(self.folder, {DECLINED: '\ufeffcargo-settings = "x"\nother-point = "y"\n'})
        for said in (self.update("--check"), self.update()):
            self.assertNotIn("Cargo", said)
            self.assertNotIn("cargo-settings", said)
            self.assertIn('  python-recipes = "<reason>"', said)

        both = 'cargo-settings = "x"\npython-recipes = "y"\n'
        self.commit(self.folder, {DECLINED: both})
        self.assertEqual(self.update("--check"), "")

    def test_the_line_on_the_rules_can_be_declined(self) -> None:
        self.commit(self.source, {"standards/develop.md": "rules\n"})
        self.assertIn('  shared-rules = "<reason>"', self.update())
        self.commit(self.folder, {DECLINED: 'shared-rules = "x"\n'})
        self.assertNotIn("Agents", self.update())

    def test_a_suggestion_is_declined_only_with_a_reason_in_a_valid_file(self) -> None:
        self.commit(self.source, {"standards/rust/cargo_config.toml": ""})
        self.commit(self.folder, {"Cargo.toml": "[package]\n"})
        self.update()
        for reason in ('""', '" "', "true", '{ reason = "x" }'):
            self.commit(self.folder, {DECLINED: f"cargo-settings = {reason}\n"})
            self.assertIn("Cargo does not read", self.update("--check"), reason)
        self.commit(self.folder, {DECLINED: "cargo-settings = no\n"})
        said = self.update("--check")
        self.assertIn(f"{DECLINED} cannot be read", said)
        self.assertIn("Cargo does not read", said)

        self.git(self.folder, "rm", "-q", "Cargo.toml")
        self.commit(self.folder, {})
        said = self.update("--check")
        self.assertIn(f"{DECLINED} cannot be read", said, "nothing else to say")
        self.assertNotIn("<reason>", said)

    def test_a_workspace_without_the_helper_crate_is_told(self) -> None:
        self.commit(self.source, {"standards/rust/workspace_hack.py": ""})
        self.commit(self.folder, {"a/Cargo.toml": "[package]\n", "Cargo.toml": "[workspace]\n"})
        self.assertNotIn("update-workspace-hack", self.update(), "a single crate")
        self.commit(
            self.folder,
            {
                "Cargo.toml": '[workspace]\nexclude = ["tools"]\n',
                "a/fuzz/Cargo.toml": "[package]\n[workspace]\n",
                "tools/b/Cargo.toml": "[package]\n",
                "c/Cargo.toml": "[package\n",
            },
        )
        self.assertEqual(self.update("--check"), "", "crates outside the workspace")
        single = {"Cargo.toml": "[package]\n", "tests/fixture/Cargo.toml": "[package]\n"}
        self.commit(self.folder, single)
        self.assertEqual(self.update("--check"), "", "a project without a workspace")
        self.commit(self.folder, {"Cargo.toml": "[workspace]\n"})
        self.git(self.folder, "rm", "-q", "-r", "tests")
        self.commit(self.folder, {"b/Cargo.toml": "[package]\n"})
        self.assertIn("just update-workspace-hack", self.update("--check"))

        self.commit(self.folder, {".config/hakari.toml": ""})
        self.assertEqual(self.update("--check"), "")

    def test_migrations_that_no_recipe_checks_are_named(self) -> None:
        self.commit(self.source, {"standards/migrations/migrations.py": ""})
        self.copied()
        diesel = {"migrations/2026-01-02-030405_users/up.sql": "", "data/1_users.sql": ""}
        self.commit(self.folder, diesel)
        self.assertNotIn("migrations", self.update())

        paths = ("migrations/0001_users.sql", "crates/app/migrations/2_titles.up.sql")
        self.commit(self.folder, dict.fromkeys(paths, ""))
        self.assertIn('migrations := "crates/app/migrations migrations"', self.update("--check"))
        self.assertIn('  sqlx-migrations = "<reason>"', self.update("--check"))
        self.commit(self.folder, {DECLINED: 'sqlx-migrations = "x"\n'})
        self.assertNotIn("migrations", self.update("--check"))

        self.git(self.folder, "rm", "-q", DECLINED)
        self.commit(self.folder, {"justfile": 'migrations := "migrations"\n'})
        self.assertNotIn("migrations", self.update())

    def test_an_own_clippy_recipe_that_skips_the_helper_crate_is_named(self) -> None:
        self.commit(self.source, {"standards/rust/workspace_hack.py": ""})
        self.update()
        self.commit(self.folder, {".config/hakari.toml": "", "justfile": "clippy := 'x'\n"})
        self.assertNotIn("check-workspace-hack", self.update("--check"))
        self.commit(self.folder, {"justfile": "clippy-fuzz:\n"})
        self.assertNotIn("check-workspace-hack", self.update("--check"))
        for recipe in ("clippy:\n", "@clippy *args: fmt\n", 'clippy args="":\n'):
            self.commit(self.folder, {"justfile": recipe})
            self.assertIn("Add `check-workspace-hack`", self.update("--check"))
        self.commit(self.folder, {"justfile": "clippy: check-workspace-hack\n"})
        self.assertNotIn("check-workspace-hack", self.update("--check"))
