from repos import RepoTest, crate, needs_cargo

SCRIPT = "skills/review/scope.py"
CODE = "".join(f"// line {line}\n" for line in range(1, 11))


@needs_cargo
class ScopeTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.project(
            {
                "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\nresolver = "3"\n',
                ".gitignore": "target/\nCargo.lock\n",
                "crates/base/Cargo.toml": crate("base"),
                "crates/base/src/lib.rs": CODE,
                "crates/base/src/part.rs": CODE,
                "crates/middle/Cargo.toml": crate("middle", "base"),
                "crates/middle/src/lib.rs": "",
                "crates/top/Cargo.toml": crate("top", "middle"),
                "crates/top/src/lib.rs": "",
                "crates/apart/Cargo.toml": crate("apart"),
                "crates/apart/src/lib.rs": "",
                "docs/notes.md": "notes\n",
            }
        )

    def scope(self, *args: str, fails: bool = False) -> str:
        return self.script(self.work, SCRIPT, *args, fails=fails)

    def test_a_branch_covers_what_is_committed_and_what_is_not(self) -> None:
        self.commit(self.work, {"crates/base/src/lib.rs": CODE.replace("line 3", "changed 3")})
        (self.work / "docs/notes.md").write_text("notes\nmore\n", encoding="utf-8")
        (self.work / "crates/apart/src/new é.rs").write_text("x\n", encoding="utf-8")

        said = self.scope()
        self.assertIn("- crates/base/src/lib.rs (changed, 1 new or changed line)", said)
        self.assertIn("- docs/notes.md (changed, 1 new or changed line)", said)
        self.assertIn("- crates/apart/src/new é.rs (untracked)", said)
        self.assertIn("Crates: apart, base", said)
        self.assertIn("Depend on them: middle, top", said)

    def test_what_main_got_since_is_not_the_branchs(self) -> None:
        self.commit(self.work, {"docs/notes.md": "mine\n"})
        self.commit(self.main, {"crates/base/src/lib.rs": "theirs\n"})
        self.git(self.main, "push", "-q")

        said = self.scope()
        self.assertNotIn("crates/base", said)
        self.assertNotIn("Crates:", said)

    def test_deleted_renamed_and_misleading_lines(self) -> None:
        self.git(self.work, "mv", "crates/base/src/part.rs", "crates/base/src/other.rs")
        self.git(self.work, "rm", "-q", "docs/notes.md")
        self.commit(self.work, {"tricky": "++ b/tricky\n@@ -1 +1 @@\nlast\n"})

        said = self.scope()
        self.assertIn("- crates/base/src/other.rs (renamed from ", said)
        self.assertIn("- docs/notes.md (deleted)", said)
        self.assertIn("- tricky (added, 3 new or changed lines)", said)

    def test_a_path_a_branch_and_a_range(self) -> None:
        self.commit(self.work, {"crates/top/src/lib.rs": "// one\n"})
        self.commit(self.work, {"crates/apart/src/lib.rs": "// two\n"})

        whole = self.scope("crates/top")
        self.assertIn("- crates/top/src/lib.rs (whole)", whole)
        self.assertIn("Crates: top", whole)
        self.assertIn("Crates: apart, top", self.scope("feat/x"))
        self.assertIn("Crates: apart", self.scope("HEAD~1..HEAD"))
        self.assertIn("check out", self.script(self.main, SCRIPT, "feat/x"))
        self.assertIn("nothing-such is no path", self.scope("nothing-such", fails=True))

    def test_a_pull_request(self) -> None:
        self.commit(self.work, {"crates/top/src/lib.rs": "// one\n"})
        self.git(self.work, "push", "-q", "origin", "HEAD:refs/pull/7/head")
        self.stand_in("gh", """print('{"baseRefName": "main", "title": "Better top"}')""")

        said = self.scope("#7")
        self.assertIn("Pull request 7, Better top: 1 file", said)
        self.assertIn("Crates: top", said)

        self.stand_in("gh", "print('{}')")
        self.assertIn("nothing readable of pull request 7", self.scope("#7", fails=True))

    def crates(self, title: str = "Crates") -> list[str]:
        lines = [line for line in self.scope().splitlines() if line.startswith(f"{title}: ")]
        return lines[0].removeprefix(f"{title}: ").split(", ") if lines else []

    def test_a_file_that_moved_counts_for_both_crates(self) -> None:
        self.git(self.work, "mv", "crates/base/src/part.rs", "crates/apart/src/part.rs")
        self.commit(self.work, {})

        self.assertIn("apart/src/part.rs (renamed from crates/base/src/part.rs)", self.scope())
        self.assertEqual(self.crates(), ["apart", "base"])

    def test_a_file_that_a_crate_embeds_counts_for_it(self) -> None:
        code = (
            'const NOTES: &str = include_str!("../../../docs/notes.md");\n'
            "const MORE: &str = include_str!(concat!(\n"
            '    env!("CARGO_MANIFEST_DIR"),\n    "/../../docs/more.md"\n));\n'
        )
        self.commit(self.main, {"crates/top/src/lib.rs": code, "docs/more.md": "more\n"})
        self.git(self.main, "push", "-q")
        self.git(self.work, "merge", "-q", "--ff-only", "main")

        for path in ("docs/notes.md", "docs/more.md"):
            (self.work / path).write_text("new\n", encoding="utf-8")
            self.assertEqual(self.crates(), ["top"], path)
            self.git(self.work, "restore", path)

    def test_a_crate_outside_the_workspace_that_depends_on_one(self) -> None:
        needs = '[dependencies]\nbase = { path = ".." }'
        fuzz = crate("base-fuzz").replace("[dependencies]", needs)
        self.commit(
            self.main,
            {
                "crates/base/fuzz/Cargo.toml": fuzz + "\n[workspace]\n",
                "crates/base/fuzz/src/lib.rs": "",
            },
        )
        self.git(self.main, "push", "-q")
        self.git(self.work, "merge", "-q", "--ff-only", "main")
        self.commit(self.work, {"crates/base/src/lib.rs": "// new\n"})

        self.assertEqual(self.crates("Depend on them"), ["base-fuzz", "middle", "top"])

    def test_what_every_crate_builds_with_is_said(self) -> None:
        self.assertNotIn("Every crate", self.scope())
        self.commit(self.work, {"rust-toolchain.toml": '[toolchain]\nchannel = "stable"\n'})

        self.assertIn("Every crate below it builds with rust-toolchain.toml", self.scope())

    def test_a_manifest_that_cargo_cannot_read_is_said(self) -> None:
        self.commit(self.work, {"old/Cargo.toml": "[package\n", "crates/top/src/lib.rs": "// x\n"})

        said = self.scope()
        self.assertIn("Cargo cannot read old/Cargo.toml", said)
        self.assertEqual(self.crates(), ["top"])
