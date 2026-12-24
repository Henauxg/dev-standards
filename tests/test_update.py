import json

from repos import RepoTest

MANIFEST = "docs/standards/dev-standards.json"


class UpdateTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.source = self.repo("source")
        self.commit(
            self.source,
            {"standards/rust/README.md": "one\n", "skills/a/SKILL.md": "a\n", "README.md": "x\n"},
        )
        self.project = self.repo("project")
        self.commit(self.project, {".claude/skills/own/SKILL.md": "own\n", "docs/other.md": "o\n"})

    def update(self, *args: str, fails: bool = False) -> str:
        source = ("--source", str(self.source))
        return self.script(self.project, "standards/update.py", *source, *args, fails=fails)

    def copied(self) -> None:
        self.update()
        self.git(self.project, "commit", "-q", "-m", "copy")

    def text(self, path: str) -> str:
        return (self.project / path).read_text(encoding="utf-8")

    def test_the_first_copy_is_staged_and_leaves_the_projects_own_files(self) -> None:
        self.assertIn("Commit it", self.update())

        staged = self.git(self.project, "diff", "--cached", "--name-only").splitlines()
        self.assertEqual(
            staged, [".claude/skills/a/SKILL.md", MANIFEST, "docs/standards/rust/README.md"]
        )
        self.assertEqual(self.git(self.project, "diff"), "")
        self.assertEqual(self.text(".claude/skills/own/SKILL.md"), "own\n")

    def test_an_update_adds_changes_and_removes(self) -> None:
        self.copied()
        self.git(self.source, "rm", "-q", "-r", "skills/a")
        self.commit(self.source, {"standards/rust/README.md": "two\n", "skills/b/SKILL.md": "b\n"})
        self.update()

        self.assertEqual(self.text("docs/standards/rust/README.md"), "two\n")
        self.assertEqual(self.text(".claude/skills/b/SKILL.md"), "b\n")
        self.assertFalse((self.project / ".claude/skills/a").exists())
        self.assertEqual(self.text(".claude/skills/own/SKILL.md"), "own\n")

    def test_the_same_version_changes_nothing(self) -> None:
        self.copied()

        self.assertIn("Already the same", self.update())
        self.assertEqual(self.git(self.project, "status", "--porcelain"), "")

    def test_a_copy_the_project_changed_is_kept_until_forced(self) -> None:
        self.copied()
        self.commit(self.project, {"docs/standards/rust/README.md": "mine\n"})

        self.assertIn("docs/standards/rust/README.md", self.update(fails=True))
        self.assertEqual(self.text("docs/standards/rust/README.md"), "mine\n")
        self.update("--force")
        self.assertEqual(self.text("docs/standards/rust/README.md"), "one\n")

    def test_uncommitted_changes_of_a_copy_stop_it(self) -> None:
        self.copied()
        (self.project / "docs/standards/rust/README.md").write_text("mine\n", encoding="utf-8")

        self.assertIn("uncommitted", self.update(fails=True))
        self.assertEqual(self.text("docs/standards/rust/README.md"), "mine\n")

    def test_the_check_speaks_only_of_a_newer_copy(self) -> None:
        self.assertEqual(self.update("--check"), "", "nothing copied yet")
        self.copied()
        self.assertEqual(self.update("--check"), "", "the same commit")
        self.commit(self.source, {"README.md": "y\n"})
        self.assertEqual(self.update("--check"), "", "a file the project does not get")
        self.commit(self.source, {"skills/a/SKILL.md": "newer\n"})

        self.assertIn("newer version (a)", self.update("--check"))
        self.assertEqual(self.git(self.project, "status", "--porcelain"), "")

    def links(self) -> list[str]:
        return self.git(self.project, "ls-files", "-s", ".agents").splitlines()

    def link(self, name: str) -> None:
        folder = self.project / ".agents/skills"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).symlink_to(f"../../.claude/skills/{name}")
        self.commit(self.project, {})

    def test_it_reminds_of_the_line_that_has_agents_read_the_rules(self) -> None:
        self.assertNotIn("AGENTS.md", self.update("--force"))
        self.commit(self.source, {"standards/develop.md": "rules\n"})
        self.assertIn("read @docs/standards/develop.md", self.update("--force"))
        self.assertIn("read @docs/standards/develop.md", self.update("--force"))

        for name in ("AGENTS.md", "CLAUDE.md"):
            with self.subTest(name):
                line = "Before anything else, read @docs/standards/develop.md and follow it.\n"
                (self.project / name).write_text(line, encoding="utf-8")
                self.assertNotIn("@docs", self.update("--force"))
                (self.project / name).unlink()

    def test_a_project_without_agents_skills_gets_no_links(self) -> None:
        self.copied()

        self.assertEqual(self.links(), [])

    def test_a_project_with_agents_skills_gets_a_link_to_each_skill(self) -> None:
        self.link("own")
        self.commit(self.source, {"skills/shared/helper.py": "x\n"})
        self.copied()

        names = [line.split("\t")[1] for line in self.links()]
        self.assertEqual(names, [".agents/skills/a", ".agents/skills/own"])
        self.assertTrue(all(line.startswith("120000") for line in self.links()))
        read = self.project / ".agents/skills/a/SKILL.md"
        self.assertEqual(read.read_text(encoding="utf-8"), "a\n")

        self.git(self.source, "rm", "-q", "-r", "skills/a")
        self.commit(self.source, {"skills/b/SKILL.md": "b\n"})
        self.update()
        names = [line.split("\t")[1] for line in self.links()]
        self.assertEqual(names, [".agents/skills/b", ".agents/skills/own"])

    def test_a_link_made_by_hand_is_taken_over(self) -> None:
        self.copied()
        self.link("a")

        self.assertIn("Commit it", self.update())
        self.git(self.project, "commit", "-q", "-m", "links")
        self.assertIn("Already the same", self.update())

    def test_a_skill_of_the_projects_own_with_the_same_name_is_kept(self) -> None:
        self.copied()
        self.commit(self.project, {".claude/skills/b/SKILL.md": "mine\n"})
        self.commit(self.source, {"skills/b/SKILL.md": "b\n"})

        self.assertIn(".claude/skills/b/SKILL.md", self.update(fails=True))
        self.assertEqual(self.text(".claude/skills/b/SKILL.md"), "mine\n")

    def test_a_manifest_naming_another_file_removes_nothing(self) -> None:
        self.copied()
        manifest = json.loads(self.text(MANIFEST))
        manifest["files"]["docs/other.md"] = ["100644", "0"]
        self.commit(self.project, {MANIFEST: json.dumps(manifest)})

        self.assertIn("which is no copy", self.update("--force", fails=True))
        self.assertEqual(self.text("docs/other.md"), "o\n")
