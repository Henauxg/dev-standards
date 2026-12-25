from repos import RepoTest, crate, needs_cargo

SCRIPT = "skills/implementation/repeat_test.py"
# `beside` fails only when `noisy` ran in the same process, as it does before it: on one thread, the
# tests run by name.
CODE = """
#[cfg(test)]
mod tests {
    mod quiet {
        #[test]
        fn steady() {}

        #[test]
        fn beside() {
            assert!(!super::super::NOISE.load(std::sync::atomic::Ordering::SeqCst), "noise");
        }
    }

    #[test]
    fn noisy() {
        super::NOISE.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

#[cfg(test)]
static NOISE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
"""


@needs_cargo
class RepeatTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.env["RUST_TEST_THREADS"] = "1"
        self.project(
            {
                "Cargo.toml": crate("demo"),
                ".gitignore": "target/\nCargo.lock\n",
                "src/lib.rs": CODE,
                "tests/more.rs": "#[test]\nfn outer() {}\n",
            }
        )

    def repeat(self, test: str, *args: str, fails: bool | None = False) -> str:
        return self.script(self.work, SCRIPT, "demo", test, "--times", "3", *args, fails=fails)

    def test_a_steady_test_passes_every_round(self) -> None:
        said = self.repeat("tests::quiet::steady")

        self.assertEqual(
            said.splitlines(),
            [
                "Alone: 3 of 3 passed",
                "With tests::quiet: 3 of 3 passed",
                "With its whole binary: 3 of 3 passed",
            ],
        )

    def test_a_test_that_fails_beside_others(self) -> None:
        said = self.repeat("tests::quiet::beside", fails=None)

        self.assertIn("Alone: 3 of 3 passed", said)
        self.assertIn("With tests::quiet: 3 of 3 passed", said)
        self.assertIn("With its whole binary: 0 of 3 passed", said)
        self.assertIn("The first failure, with its whole binary", said)
        self.assertIn("noise", said)

    def test_a_test_of_another_binary_has_no_module(self) -> None:
        self.assertEqual(len(self.repeat("outer").splitlines()), 2)

    def test_a_name_that_is_not_whole_runs_nothing(self) -> None:
        self.assertIn("no test has the name steady", self.repeat("steady", fails=True))

    def test_the_default_branch_is_tried_too_and_leaves_nothing(self) -> None:
        broken = CODE.replace("fn steady() {}", "fn steady() { panic!() }")
        self.commit(self.work, {"src/lib.rs": broken})

        said = self.repeat("tests::quiet::steady", "--main", fails=None)
        mine, theirs = said.split("On origin/main")
        self.assertIn("Alone: 0 of 3 passed", mine)
        self.assertIn("Alone: 3 of 3 passed", theirs)
        self.assertEqual(len(self.git(self.main, "worktree", "list").splitlines()), 2)
        self.assertEqual([one.name for one in self.temp.glob("work-main-*")], [])

    def test_a_default_branch_that_cannot_be_checked_out_says_why(self) -> None:
        self.git(self.main, "remote", "remove", "origin")
        self.git(self.main, "branch", "-q", "-m", "main", "trunk")

        said = self.repeat("tests::quiet::steady", "--main", fails=None)
        self.assertIn("invalid reference: master", said)
        self.assertEqual([one.name for one in self.temp.glob("work-main-*")], [])
