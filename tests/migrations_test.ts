import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { assertIncludes, assertLacks, exists, type Files, has, Project, write } from "./repos.ts";

const SCRIPT = "standards/databases/migrations.ts";

// Notes the files that it gets, and takes two spaces in a row for a mistake.
const SQLFLUFF = `
import { join } from "node:path";

const [action, ...args] = Deno.args;
const at = args.indexOf("--dialect");
const files = args.slice(at + 2);
const log = join(import.meta.dirname ?? "", "asked");
Deno.writeTextFileSync(log, [action, args[at + 1], ...files].join(" ") + "\\n", { append: true });
for (const file of files) {
  const text = Deno.readTextFileSync(file);
  if (action === "fix") {
    Deno.writeTextFileSync(file, text.replaceAll("  ", " "));
  } else if (text.includes("  ")) {
    console.log(file + " has two spaces");
    Deno.exitCode = 1;
  }
}
`;

const FIRST = "migrations/0001_users.sql";
const SECOND = "migrations/0002_titles.sql";
const OLD = "CREATE TABLE  users (id INTEGER);\n";
const NEW = "CREATE TABLE  titles (id INTEGER);\n";
const FORMATTED = "CREATE TABLE titles (id INTEGER);\n";

function test(name: string, fn: (project: Project) => Promise<void>): void {
  Deno.test(name, async () => {
    await using project = await Project.of({ [FIRST]: OLD, "schema.sql": OLD });
    await project.standIn("sqlfluff", SQLFLUFF);
    project.env.SQL_TOOLS = project.tools;
    await fn(project);
  });
}

/** Formats the migrations of these folders, in `migrations` without one. */
function format(project: Project, ...args: readonly string[]): Promise<string> {
  const given = args.length > 0 ? args : ["migrations"];
  return project.run(project.work, ...project.script(SCRIPT, ...given));
}

function check(project: Project, ...args: readonly string[]): Promise<string> {
  return format(project, "--check", ...(args.length > 0 ? args : ["migrations"]));
}

/** What the check printed. It must fail. */
function refused(project: Project, ...args: readonly string[]): Promise<string> {
  const given = args.length > 0 ? args : ["migrations"];
  return project.fails(project.work, ...project.script(SCRIPT, "--check", ...given));
}

/** The commands that sqlfluff got. */
async function asked(project: Project): Promise<string[]> {
  const log = join(project.tools, "asked");
  return exists(log) ? (await Deno.readTextFile(log)).trimEnd().split("\n") : [];
}

function text(project: Project, path: string): Promise<string> {
  return Deno.readTextFile(join(project.work, path));
}

async function pushFromMain(project: Project, files: Files): Promise<void> {
  await project.commit(project.main, files);
  await project.git(project.main, "push", "-q");
}

test("only the new migrations are formatted", async (project) => {
  const third = "migrations/0003_games.sql";
  await project.commit(project.work, { [SECOND]: NEW });
  const others = ["other.sql", "migrations/seeds/dev.sql", "migrations/notes.md"];
  await write(project.work, Object.fromEntries([third, ...others].map((path) => [path, NEW])));
  assertIncludes(await refused(project), `${SECOND} has two spaces`);
  assertIncludes(await refused(project), "just fmt");
  assert.equal(await text(project, SECOND), NEW);

  await format(project);
  for (const path of [SECOND, third]) assert.equal(await text(project, path), FORMATTED, path);
  for (const path of others) assert.equal(await text(project, path), NEW, path);
  assert.equal(await text(project, FIRST), OLD);
  assert.equal((await asked(project)).at(-1), `fix sqlite ${SECOND} ${third}`);
  assert.equal(await check(project), "");
});

test("without a new migration no tool runs", async (project) => {
  assert.equal(await format(project), "");
  assert.equal(await check(project), "");
  assert.deepEqual(await asked(project), []);
});

test("the dialect is passed on", async (project) => {
  await write(project.work, { [SECOND]: FORMATTED });
  await check(project, "--dialect", "postgres", "migrations");
  assert.deepEqual(await asked(project), [`lint postgres ${SECOND}`]);
});

test("a merged migration that changed fails the check", async (project) => {
  await write(project.work, { [FIRST]: `-- Users.\n${OLD}` });
  const said = await refused(project);
  assertIncludes(said, `${FIRST} was changed`);
  assertIncludes(said, "git restore --source=origin/main");
  await project.commit(project.work, {});
  assertIncludes(await refused(project), `${FIRST} was changed`);

  await format(project);
  assert.equal(await text(project, FIRST), `-- Users.\n${OLD}`);
});

test("a merged migration that is gone fails the check", async (project) => {
  await Deno.remove(join(project.work, FIRST));
  assertIncludes(await refused(project), `${FIRST} was deleted`);

  await write(project.work, { [SECOND]: OLD });
  assertIncludes(await refused(project), `${FIRST} was renamed to ${SECOND}`);
  await format(project);
  assert.equal(await text(project, SECOND), OLD);
});

test("a branch that is behind did not delete the newer migrations", async (project) => {
  await pushFromMain(project, { [SECOND]: NEW });
  assert.equal(await check(project), "");
});

test("a migration of a merged branch that goes on is merged", async (project) => {
  await project.commit(project.work, { [SECOND]: NEW });
  await pushFromMain(project, { [SECOND]: NEW, other: "x\n" });
  await format(project);
  assert.equal(await text(project, SECOND), NEW);
  assert.equal(await check(project), "");

  await write(project.work, { [SECOND]: FORMATTED });
  assertIncludes(await refused(project), `${SECOND} was changed`);

  const third = "migrations/0003_titles.sql";
  await project.git(project.work, "restore", SECOND);
  await project.git(project.work, "mv", SECOND, third);
  assertIncludes(await refused(project), `${SECOND} was renamed to ${third}`);
  await format(project);
  assert.equal(await text(project, third), NEW);
});

test("the line endings of the checkout do not matter", async (project) => {
  const crlf = OLD.replaceAll("\n", "\r\n");
  for (const [name, stored] of [["lf", OLD], ["crlf", crlf]] as const) {
    await project.git(project.main, "config", "core.autocrlf", "false");
    await write(project.main, { [FIRST]: stored });
    await pushFromMain(project, { more: name });
    await project.git(project.work, "reset", "-q", "--hard", "origin/main");
    await project.git(project.main, "config", "core.autocrlf", "true");

    await write(project.work, { [FIRST]: crlf });
    assert.equal(await check(project), "", name);
    await project.git(project.work, "mv", "migrations", "db");
    await write(project.work, { "db/0001_users.sql": crlf });
    assert.equal(await check(project, "db"), "", name);
  }

  // Git stores a new file with \n, whatever the old one had.
  await project.git(project.work, "rm", "-q", "--cached", "-r", "db");
  assertIncludes(await refused(project, "db"), "and changed");
});

test("a change in the second of the checkout is seen", async (project) => {
  await project.git(project.work, "config", "core.trustctime", "false");
  const folder = await project.git(project.work, "rev-parse", "--absolute-git-dir");
  const file = join(project.work, FIRST);
  const date = 1_700_000_000;
  await Deno.utime(file, date, date);
  await project.git(project.work, "update-index", "--refresh");
  await Deno.utime(join(folder, "index"), date, date);
  await write(project.work, { [FIRST]: OLD.replace("users", "games") });
  await Deno.utime(file, date, date);
  assertIncludes(await refused(project), `${FIRST} was changed`);
});

test("a sparse checkout did not delete its migrations", async (project) => {
  await write(project.work, { "db/0001_users.sql": FORMATTED });
  await project.commit(project.work, { [SECOND]: NEW });
  await project.git(project.work, "sparse-checkout", "set", "db");
  assert(!exists(join(project.work, FIRST)));
  assert.equal(await check(project, "migrations", "db"), "");
  assert.deepEqual(await asked(project), ["lint sqlite db/0001_users.sql"]);
});

test("a removed file that was no migration does not matter", async (project) => {
  await project.git(project.work, "mv", "schema.sql", SECOND);
  assertIncludes(await refused(project), `${SECOND} has two spaces`);
  await format(project);
  assert.equal(await text(project, SECOND), OLD.replace("  ", " "));
});

test("a new name in another case is a new name", async (project) => {
  const renamed = "migrations/0001_Users.sql";
  await project.git(project.work, "mv", FIRST, renamed);
  assertIncludes(await refused(project), `${FIRST} was renamed to ${renamed}`);
  await format(project);
  assert.equal(await text(project, renamed), OLD);
});

test("a folder that moved keeps its merged migrations", async (project) => {
  await project.git(project.work, "mv", "migrations", "db");
  await write(project.work, { "db/0002_titles.sql": NEW });
  await format(project, "db");
  assert.equal(await text(project, "db/0001_users.sql"), OLD);
  assert.equal(await text(project, "db/0002_titles.sql"), FORMATTED);
  assert.equal(await check(project, "db"), "");
  const both = await refused(project, "migrations", "db");
  assertIncludes(both, `${FIRST} was moved to db/0001_users.sql\n`);

  await write(project.work, { "db/0001_users.sql": FORMATTED });
  const said = await refused(project, "db");
  assertIncludes(said, `${FIRST} was moved to db/0001_users.sql and changed`);
});

test("a migration that a moved folder lacks fails the check", async (project) => {
  await pushFromMain(project, { [SECOND]: NEW });
  await project.git(project.work, "merge", "-q", "origin/main");
  await project.git(project.work, "mv", "migrations", "db");
  await project.git(project.work, "rm", "-q", "-f", "db/0002_titles.sql");
  assertIncludes(await refused(project, "db"), `${SECOND} was deleted`);
});

test("folders that share a file can move together", async (project) => {
  await pushFromMain(project, {
    "db/one/0001_a.sql": OLD,
    "db/one/0002_titles.sql": NEW,
    "db/two/0001_a.sql": NEW,
    "db/two/0002_titles.sql": NEW,
    "db/unused/0001_a.sql": "",
    "db/unused/0002_titles.sql": NEW,
  });
  await project.git(project.work, "merge", "-q", "origin/main");
  // In the order of their names, each old file would get the wrong new one.
  await Deno.mkdir(join(project.work, "sql"));
  await project.git(project.work, "mv", "db/one", "sql/two");
  await project.git(project.work, "mv", "db/two", "sql/one");
  await project.git(project.work, "rm", "-q", "-r", "db/unused");
  assert.equal(await check(project, "sql/one", "sql/two"), "");
  assert.deepEqual(await asked(project), []);
});

test("a folder that moved is not taken for a removed one", async (project) => {
  await pushFromMain(project, {
    "db/one/0001_a.sql": OLD,
    "db/one/0002_titles.sql": NEW,
    "db/two/0001_a.sql": NEW,
    "db/two/0002_titles.sql": NEW,
  });
  await project.git(project.work, "merge", "-q", "origin/main");
  for (const [removed, moved] of [["one", "two"], ["two", "one"]] as const) {
    await project.git(project.work, "rm", "-q", "-r", `db/${removed}`);
    await project.git(project.work, "mv", `db/${moved}`, "sql");
    assert.equal(await check(project, "sql"), "", `without db/${removed}`);
    await project.git(project.work, "reset", "-q", "--hard");
  }
});

test("a newer migration with the same name in another folder does not matter", async (project) => {
  await pushFromMain(project, { [SECOND]: OLD });
  await write(project.work, { "db/0002_titles.sql": NEW });
  await format(project, "migrations", "db");
  assert.equal(await text(project, "db/0002_titles.sql"), FORMATTED);
  assert.equal(await check(project, "migrations", "db"), "");
});

test("several folders from a folder of the repository", async (project) => {
  await write(project.work, {
    "app/one/0001_a.sql": NEW,
    "app/two/0001_b.sql": NEW,
    "app/x": "",
  });
  const script = project.script(SCRIPT, "one", "./two", "../migrations");
  await project.run(join(project.work, "app"), ...script);
  assert.deepEqual(await asked(project), ["fix sqlite app/one/0001_a.sql app/two/0001_b.sql"]);
  const outside = project.script(SCRIPT, "../elsewhere");
  assertIncludes(await project.fails(project.work, ...outside), "not in this repository");
});

test("a folder without a migration is a mistake", async (project) => {
  await write(project.work, { "db/sqlite/0001_users.sql": NEW });
  for (const folder of ["migration", "db"]) {
    const said = await refused(project, "migrations", folder);
    assertIncludes(said, `the folder ${folder} has no migration`);
  }
});

async function assertSkipped(project: Project, folder: string, reason: string): Promise<void> {
  await write(folder, { [SECOND]: NEW });
  for (const [args, action] of [[[], "formatted"], [["--check"], "checked"]] as const) {
    const said = await project.run(folder, ...project.script(SCRIPT, ...args, "migrations"));
    assertIncludes(said, `The migrations are not ${action}, because ${reason}`);
    assert.equal(said.split("\n").length, 1, said);
  }
  assert.equal(await Deno.readTextFile(join(folder, SECOND)), NEW);
}

test("without a remote nothing is formatted", async (project) => {
  const alone = await project.repo("alone");
  await project.commit(alone, { [FIRST]: OLD });
  await assertSkipped(project, alone, "origin has no default branch");
});

test("in a shallow clone nothing is formatted", async (project) => {
  await pushFromMain(project, { other: "x\n" });
  const shallow = join(project.path, "shallow");
  const source = pathToFileURL(project.remote).href;
  await project.git(project.path, "clone", "-q", "--depth", "1", source, shallow);
  await assertSkipped(project, shallow, "this clone is shallow");
});

test("without a commit in common nothing is formatted", async (project) => {
  await project.git(project.work, "switch", "-q", "--orphan", "other");
  await project.commit(project.work, { [FIRST]: OLD });
  await assertSkipped(project, project.work, "HEAD and origin/main have no commit in common");
});

test("a failure of git is no reason to skip the migrations", async (project) => {
  await project.git(project.work, "switch", "-q", "--orphan", "other");
  assertIncludes(await refused(project), "migrations: fatal:");
});

// The pinned sqlfluff, with the settings of the standard.

const HAS_SQLFLUFF = (Deno.env.get("SQL_TOOLS") ?? "") !== "" || has("uv");

function testSqlfluff(name: string, fn: (project: Project) => Promise<void>): void {
  Deno.test({
    name,
    ignore: !HAS_SQLFLUFF,
    fn: async () => {
      await using project = await Project.of({ [FIRST]: OLD });
      await fn(project);
    },
  });
}

testSqlfluff("the columns stay aligned and the comments stay as they are", async (project) => {
  const comment = `-- ${"A long comment   stays on its line. ".repeat(5)}\n`;
  await write(project.work, {
    [SECOND]: `${comment}CREATE TABLE owned_titles (
  user_id INTEGER NOT NULL,
    title_id TEXT NOT NULL,   -- the title, {{ as it is }}
    acquired_at INTEGER NOT NULL,
    PRIMARY KEY(user_id,title_id)
);
select Id from users;
`,
  });
  assertIncludes(await refused(project), "aligned");
  await format(project);
  assert.equal(
    await text(project, SECOND),
    `${comment}CREATE TABLE owned_titles (
    user_id     INTEGER NOT NULL,
    title_id    TEXT    NOT NULL,   -- the title, {{ as it is }}
    acquired_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, title_id)
);
select Id from users;
`,
  );
  assert.equal(await check(project), "");
  const status = await project.git(project.work, "status", "--porcelain");
  assert.equal(status, `?? ${SECOND}`, "git ignores the tools");
});

testSqlfluff("a large migration is not left out", async (project) => {
  const rows = "INSERT INTO users (id) VALUES (1);\n".repeat(1000);
  await write(project.work, { [SECOND]: `${rows}SELECT  id FROM users;\n` });
  assertIncludes((await refused(project)).replaceAll(" ", ""), "L:1001");
});

testSqlfluff("a statement that sqlfluff cannot read can be left out", async (project) => {
  const unreadable = "SELEC  wat FROM;\n";
  for (const args of [[], ["--check"]]) {
    const script = project.script(SCRIPT, ...args, "migrations");
    await write(project.work, { [SECOND]: unreadable });
    const { output, errors } = await project.ran(project.work, script);
    const said = output + errors;
    assertIncludes(said, "unparsable");
    assertIncludes(said, "add the line `-- noqa: disable=all`");
    assertLacks(said, "Run `just fmt`");
    await write(project.work, { [SECOND]: `-- noqa: disable=all\n${unreadable}` });
    await project.run(project.work, ...script);
  }
});

testSqlfluff("the user's own settings are not read", async (project) => {
  await write(project.work, {
    ".sqlfluff": "[sqlfluff:indentation]\ntab_space_size = 2\n",
    ".sqlfluffignore": "migrations\n",
    [SECOND]: "CREATE TABLE titles (\n    id INTEGER\n);\n",
  });
  await check(project);
  await write(project.work, { [SECOND]: "SELECT  id FROM users;\n" });
  assertIncludes(await refused(project), "LT01");
});
