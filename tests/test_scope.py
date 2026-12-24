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
        self.assertIn("- crates/base/src/other.rs (renamed)", said)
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
