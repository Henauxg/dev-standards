import os
import shutil
import unittest
from pathlib import Path

from repos import RepoTest

SCRIPT = "standards/migrations/migrations.py"

# Notes the files that it gets, and takes two spaces in a row for a mistake.
SQLFLUFF = """
import sys
from pathlib import Path

action, *args = sys.argv[1:]
files = args[args.index("--dialect") + 2 :]
with (Path(__file__).parent / "asked").open("a", encoding="utf-8") as log:
    print(action, args[args.index("--dialect") + 1], *files, file=log)
code = 0
for file in map(Path, files):
    text = file.read_text(encoding="utf-8")
    if action == "fix":
        file.write_text(text.replace("  ", " "), encoding="utf-8")
    elif "  " in text:
        print(f"{file.as_posix()} has two spaces")
        code = 1
sys.exit(code)
"""

FIRST = "migrations/0001_users.sql"
SECOND = "migrations/0002_titles.sql"
OLD = "CREATE TABLE  users (id INTEGER);\n"
NEW = "CREATE TABLE  titles (id INTEGER);\n"
FORMATTED = "CREATE TABLE titles (id INTEGER);\n"

needs_sqlfluff = unittest.skipUnless(
    shutil.which("uv") or os.environ.get("SQL_TOOLS"), "uv is not installed"
)


class MigrationsTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.project({FIRST: OLD, "schema.sql": OLD})
        self.stand_in("sqlfluff", SQLFLUFF)
        self.env["SQL_TOOLS"] = str(self.tools)

    def format(self, *args: str, fails: bool = False) -> str:
        return self.script(self.work, SCRIPT, *(args or ("migrations",)), fails=fails)

    def check(self, *args: str, fails: bool = False) -> str:
        return self.format("--check", *(args or ("migrations",)), fails=fails)

    def asked(self) -> list[str]:
        log = self.tools / "asked"
        return log.read_text(encoding="utf-8").splitlines() if log.exists() else []

    def text(self, path: str) -> str:
        return (self.work / path).read_text(encoding="utf-8")

    def write(self, files: dict[str, str]) -> None:
        for path, text in files.items():
            (self.work / path).parent.mkdir(parents=True, exist_ok=True)
            (self.work / path).write_text(text, encoding="utf-8")

    def push_from_main(self, files: dict[str, str]) -> None:
        self.commit(self.main, files)
        self.git(self.main, "push", "-q")

    def test_only_the_new_migrations_are_formatted(self) -> None:
        third = "migrations/0003_games.sql"
        self.commit(self.work, {SECOND: NEW})
        others = ("other.sql", "migrations/seeds/dev.sql", "migrations/notes.md")
        self.write({third: NEW, **dict.fromkeys(others, NEW)})
        self.assertIn(f"{SECOND} has two spaces", self.check(fails=True))
        self.assertIn("just fmt", self.check(fails=True))
        self.assertEqual(self.text(SECOND), NEW)

        self.format()
        for path in (SECOND, third):
            self.assertEqual(self.text(path), FORMATTED)
        for path in others:
            self.assertEqual(self.text(path), NEW)
        self.assertEqual(self.text(FIRST), OLD)
        self.assertEqual(self.asked()[-1], f"fix sqlite {SECOND} {third}")
        self.assertEqual(self.check(), "")

    def test_without_a_new_migration_no_tool_runs(self) -> None:
        self.assertEqual(self.format() + self.check(), "")
        self.assertEqual(self.asked(), [])

    def test_the_dialect_is_passed_on(self) -> None:
        self.write({SECOND: FORMATTED})
        self.check("--dialect", "postgres", "migrations")
        self.assertEqual(self.asked(), [f"lint postgres {SECOND}"])

    def test_a_merged_migration_that_changed_fails_the_check(self) -> None:
        self.write({FIRST: f"-- Users.\n{OLD}"})
        said = self.check(fails=True)
        self.assertIn(f"{FIRST} was changed", said)
        self.assertIn("git restore --source=origin/main", said)
        self.commit(self.work, {})
        self.assertIn(f"{FIRST} was changed", self.check(fails=True))

        self.format()
        self.assertEqual(self.text(FIRST), f"-- Users.\n{OLD}")

    def test_a_merged_migration_that_is_gone_fails_the_check(self) -> None:
        (self.work / FIRST).unlink()
        self.assertIn(f"{FIRST} was deleted", self.check(fails=True))

        self.write({SECOND: OLD})
        self.assertIn(f"{FIRST} was renamed to {SECOND}", self.check(fails=True))
        self.format()
        self.assertEqual(self.text(SECOND), OLD)

    def test_a_branch_that_is_behind_did_not_delete_the_newer_migrations(self) -> None:
        self.push_from_main({SECOND: NEW})
        self.assertEqual(self.check(), "")

    def test_a_migration_of_a_merged_branch_that_goes_on_is_merged(self) -> None:
        self.commit(self.work, {SECOND: NEW})
        self.push_from_main({SECOND: NEW, "other": "x\n"})
        self.format()
        self.assertEqual(self.text(SECOND), NEW)
        self.assertEqual(self.check(), "")

        self.write({SECOND: FORMATTED})
        self.assertIn(f"{SECOND} was changed", self.check(fails=True))

        third = "migrations/0003_titles.sql"
        self.git(self.work, "restore", SECOND)
        self.git(self.work, "mv", SECOND, third)
        self.assertIn(f"{SECOND} was renamed to {third}", self.check(fails=True))
        self.format()
        self.assertEqual(self.text(third), NEW)

    def test_the_line_endings_of_the_checkout_do_not_matter(self) -> None:
        lf, crlf = OLD.encode(), OLD.replace("\n", "\r\n").encode()
        for name, stored in (("lf", lf), ("crlf", crlf)):
            with self.subTest(name):
                self.git(self.main, "config", "core.autocrlf", "false")
                (self.main / FIRST).write_bytes(stored)
                self.push_from_main({"more": name})
                self.git(self.work, "reset", "-q", "--hard", "origin/main")
                self.git(self.main, "config", "core.autocrlf", "true")

                (self.work / FIRST).write_bytes(crlf)
                self.assertEqual(self.check(), "")
                self.git(self.work, "mv", "migrations", "db")
                (self.work / "db/0001_users.sql").write_bytes(crlf)
                self.assertEqual(self.check("db"), "")

        # Git stores a new file with \n, whatever the old one had.
        self.git(self.work, "rm", "-q", "--cached", "-r", "db")
        self.assertIn("and changed", self.check("db", fails=True))

    def test_a_change_in_the_second_of_the_checkout_is_seen(self) -> None:
        self.git(self.work, "config", "core.trustctime", "false")
        index = Path(self.git(self.work, "rev-parse", "--absolute-git-dir"), "index")
        file, date = self.work / FIRST, 1_700_000_000
        os.utime(file, (date, date))
        self.git(self.work, "update-index", "--refresh")
        os.utime(index, (date, date))
        file.write_bytes(file.read_bytes().replace(b"users", b"games"))
        os.utime(file, (date, date))
        self.assertIn(f"{FIRST} was changed", self.check(fails=True))

    def test_a_sparse_checkout_did_not_delete_its_migrations(self) -> None:
        self.write({"db/0001_users.sql": FORMATTED})
        self.commit(self.work, {SECOND: NEW})
        self.git(self.work, "sparse-checkout", "set", "db")
        self.assertFalse((self.work / FIRST).exists())
        self.assertEqual(self.check("migrations", "db"), "")
        self.assertEqual(self.asked(), ["lint sqlite db/0001_users.sql"])

    def test_a_removed_file_that_was_no_migration_does_not_matter(self) -> None:
        self.git(self.work, "mv", "schema.sql", SECOND)
        self.assertIn(f"{SECOND} has two spaces", self.check(fails=True))
        self.format()
        self.assertEqual(self.text(SECOND), OLD.replace("  ", " "))

    def test_a_new_name_in_another_case_is_a_new_name(self) -> None:
        renamed = "migrations/0001_Users.sql"
        self.git(self.work, "mv", FIRST, renamed)
        self.assertIn(f"{FIRST} was renamed to {renamed}", self.check(fails=True))
        self.format()
        self.assertEqual(self.text(renamed), OLD)

    def test_a_folder_that_moved_keeps_its_merged_migrations(self) -> None:
        self.git(self.work, "mv", "migrations", "db")
        self.write({"db/0002_titles.sql": NEW})
        self.format("db")
        self.assertEqual(self.text("db/0001_users.sql"), OLD)
        self.assertEqual(self.text("db/0002_titles.sql"), FORMATTED)
        self.assertEqual(self.check("db"), "")
        said = self.check("migrations", "db", fails=True)
        self.assertIn(f"{FIRST} was moved to db/0001_users.sql\n", said)

        self.write({"db/0001_users.sql": FORMATTED})
        said = self.check("db", fails=True)
        self.assertIn(f"{FIRST} was moved to db/0001_users.sql and changed", said)

    def test_a_migration_that_a_moved_folder_lacks_fails_the_check(self) -> None:
        self.push_from_main({SECOND: NEW})
        self.git(self.work, "merge", "-q", "origin/main")
        self.git(self.work, "mv", "migrations", "db")
        self.git(self.work, "rm", "-q", "-f", "db/0002_titles.sql")
        self.assertIn(f"{SECOND} was deleted", self.check("db", fails=True))

    def test_folders_that_share_a_file_can_move_together(self) -> None:
        files = {f"db/{one}/0002_titles.sql": NEW for one in ("one", "two", "unused")}
        files |= {"db/one/0001_a.sql": OLD, "db/two/0001_a.sql": NEW, "db/unused/0001_a.sql": ""}
        self.push_from_main(files)
        self.git(self.work, "merge", "-q", "origin/main")
        # In the order of their names, each old file would get the wrong new one.
        (self.work / "sql").mkdir()
        self.git(self.work, "mv", "db/one", "sql/two")
        self.git(self.work, "mv", "db/two", "sql/one")
        self.git(self.work, "rm", "-q", "-r", "db/unused")
        self.assertEqual(self.check("sql/one", "sql/two"), "")
        self.assertEqual(self.asked(), [])

    def test_a_folder_that_moved_is_not_taken_for_a_removed_one(self) -> None:
        files = {f"db/{one}/0002_titles.sql": NEW for one in ("one", "two")}
        self.push_from_main({**files, "db/one/0001_a.sql": OLD, "db/two/0001_a.sql": NEW})
        self.git(self.work, "merge", "-q", "origin/main")
        for removed, moved in (("one", "two"), ("two", "one")):
            with self.subTest(removed=removed):
                self.git(self.work, "rm", "-q", "-r", f"db/{removed}")
                self.git(self.work, "mv", f"db/{moved}", "sql")
                self.assertEqual(self.check("sql"), "")
                self.git(self.work, "reset", "-q", "--hard")

    def test_a_newer_migration_with_the_same_name_in_another_folder_does_not_matter(self) -> None:
        self.push_from_main({SECOND: OLD})
        self.write({"db/0002_titles.sql": NEW})
        self.format("migrations", "db")
        self.assertEqual(self.text("db/0002_titles.sql"), FORMATTED)
        self.assertEqual(self.check("migrations", "db"), "")

    def test_several_folders_from_a_folder_of_the_repository(self) -> None:
        self.write({"app/one/0001_a.sql": NEW, "app/two/0001_b.sql": NEW, "app/x": ""})
        app = self.work / "app"
        self.script(app, SCRIPT, "one", "./two", "../migrations")
        self.assertEqual(self.asked(), ["fix sqlite app/one/0001_a.sql app/two/0001_b.sql"])
        self.assertIn("not in this repository", self.format("../elsewhere", fails=True))

    def test_a_folder_without_a_migration_is_a_mistake(self) -> None:
        self.write({"db/sqlite/0001_users.sql": NEW})
        for folder in ("migration", "db"):
            said = self.check("migrations", folder, fails=True)
            self.assertIn(f"the folder {folder} has no migration", said)

    def assert_skipped(self, folder: Path, reason: str) -> None:
        (folder / SECOND).write_text(NEW, encoding="utf-8")
        for args, action in (((), "formatted"), (("--check",), "checked")):
            said = self.script(folder, SCRIPT, *args, "migrations")
            self.assertIn(f"The migrations are not {action}, because {reason}", said)
            self.assertEqual(len(said.splitlines()), 1)
        self.assertEqual((folder / SECOND).read_text(encoding="utf-8"), NEW)

    def test_without_a_remote_nothing_is_formatted(self) -> None:
        alone = self.repo("alone")
        self.commit(alone, {FIRST: OLD})
        self.assert_skipped(alone, "origin has no default branch")

    def test_in_a_shallow_clone_nothing_is_formatted(self) -> None:
        self.push_from_main({"other": "x\n"})
        shallow = self.temp / "shallow"
        source = f"file://{'/' if os.name == 'nt' else ''}{self.remote.as_posix()}"
        self.git(self.temp, "clone", "-q", "--depth", "1", source, str(shallow))
        self.assert_skipped(shallow, "this clone is shallow")

    def test_without_a_commit_in_common_nothing_is_formatted(self) -> None:
        self.git(self.work, "switch", "-q", "--orphan", "other")
        self.commit(self.work, {FIRST: OLD})
        self.assert_skipped(self.work, "HEAD and origin/main have no commit in common")


@needs_sqlfluff
class SqlfluffTest(RepoTest):
    """The pinned sqlfluff, with the settings of the standard."""

    def setUp(self) -> None:
        super().setUp()
        self.project({FIRST: OLD})

    def run_on(self, text: str, *args: str, fails: bool | None = False) -> str:
        (self.work / SECOND).write_text(text, encoding="utf-8")
        return self.script(self.work, SCRIPT, *args, "migrations", fails=fails)

    def test_the_columns_stay_aligned_and_the_comments_stay_as_they_are(self) -> None:
        comment = f"-- {'A long comment   stays on its line. ' * 5}\n"
        text = (
            f"{comment}CREATE TABLE owned_titles (\n"
            "  user_id INTEGER NOT NULL,\n"
            "    title_id TEXT NOT NULL,   -- the title, {{ as it is }}\n"
            "    acquired_at INTEGER NOT NULL,\n"
            "    PRIMARY KEY(user_id,title_id)\n);\n"
            "select Id from users;\n"
        )
        self.assertIn("aligned", self.run_on(text, "--check", fails=True))
        self.run_on(text)
        self.assertEqual(
            (self.work / SECOND).read_text(encoding="utf-8"),
            f"{comment}CREATE TABLE owned_titles (\n"
            "    user_id     INTEGER NOT NULL,\n"
            "    title_id    TEXT    NOT NULL,   -- the title, {{ as it is }}\n"
            "    acquired_at INTEGER NOT NULL,\n"
            "    PRIMARY KEY (user_id, title_id)\n);\n"
            "select Id from users;\n",
        )
        self.assertEqual(self.script(self.work, SCRIPT, "--check", "migrations"), "")
        self.assertEqual(
            self.git(self.work, "status", "--porcelain"), f"?? {SECOND}", "git ignores the tools"
        )

    def test_a_large_migration_is_not_left_out(self) -> None:
        text = "INSERT INTO users (id) VALUES (1);\n" * 1000 + "SELECT  id FROM users;\n"
        self.assertIn("L:1001", self.run_on(text, "--check", fails=True).replace(" ", ""))

    def test_a_statement_that_sqlfluff_cannot_read_can_be_left_out(self) -> None:
        text = "SELEC  wat FROM;\n"
        for args in ((), ("--check",)):
            said = self.run_on(text, *args, fails=None)
            self.assertIn("unparsable", said)
            self.assertIn("add the line `-- noqa: disable=all`", said)
            self.assertNotIn("Run `just fmt`", said)
            self.run_on(f"-- noqa: disable=all\n{text}", *args)

    def test_the_users_own_settings_are_not_read(self) -> None:
        own = "[sqlfluff:indentation]\ntab_space_size = 2\n"
        (self.work / ".sqlfluff").write_text(own, encoding="utf-8")
        (self.work / ".sqlfluffignore").write_text("migrations\n", encoding="utf-8")
        self.run_on("CREATE TABLE titles (\n    id INTEGER\n);\n", "--check")
        self.assertIn("LT01", self.run_on("SELECT  id FROM users;\n", "--check", fails=True))
