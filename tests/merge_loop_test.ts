import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { shellWords } from "../skills/implementation/merge_loop.ts";
import { shellLine } from "../skills/implementation-status/implementation_status.ts";
import type { Wanted } from "./programs/just.ts";
import {
  assertIncludes,
  assertLacks,
  type Command,
  crate,
  exists,
  type Files,
  HAS_CARGO,
  ON_WINDOWS,
  PROGRAMS,
  Project,
  write,
} from "./repos.ts";

const SCRIPT = "skills/implementation/merge_loop.ts";
const STATUS = "skills/implementation-status/implementation_status.ts";
const REMOVED = "Removed the branch and its worktree.";
const SECONDS = 60;
const BUILT = { code: "new\n" };

async function sleep(seconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

/** Waits until the condition holds, and fails after a minute. */
async function until(holds: () => boolean, what: () => string): Promise<void> {
  const end = performance.now() + SECONDS * 1000;
  while (!holds()) {
    assert(performance.now() < end, what());
    await sleep(0.05);
  }
}

/** The text of the file, or nothing if it is not there. */
function textOf(...path: readonly string[]): string {
  const file = join(...path);
  return exists(file) ? Deno.readTextFileSync(file) : "";
}

/** A program that runs, and that ends with the test. */
class Running implements AsyncDisposable {
  /** Its exit code, or the name of the signal that ended it. */
  readonly ended: Promise<number | string | null>;
  hasEnded = false;
  readonly #process: ChildProcess;

  /** Writes what it prints in the file. */
  constructor(project: Project, folder: string, [name, ...args]: Command, file: string) {
    // Through a pipe, a check that outlives the script would keep its output open.
    const output = openSync(file, "w");
    try {
      this.#process = spawn(name, args, {
        cwd: folder,
        env: project.env,
        stdio: ["ignore", output, output],
      });
    } finally {
      closeSync(output);
    }
    this.ended = new Promise((resolve, reject) => {
      this.#process.once("error", reject);
      this.#process.once("exit", (code, signal) => {
        this.hasEnded = true;
        resolve(code ?? signal);
      });
    });
  }

  /** What `ended` gives. Fails if that takes more than a minute. */
  async end(): Promise<number | string | null> {
    await until(() => this.hasEnded, () => "the script does not end");
    return await this.ended;
  }

  kill(signal: "SIGINT" | "SIGKILL" | "SIGTERM"): void {
    if (!this.hasEnded) this.#process.kill(signal);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.kill("SIGKILL");
    await this.ended;
  }
}

/** A test on a project with a `just` that notes what it is asked for. */
function test(
  name: string,
  fn: (project: Project) => Promise<void>,
  { ignore = false }: { readonly ignore?: boolean } = {},
): void {
  Deno.test({
    name,
    ignore,
    fn: async () => {
      await using project = await Project.of({ code: "old\n", shared: "one\n" });
      await project.standIn("just", await Deno.readTextFile(join(PROGRAMS, "just.ts")));
      await project.git(project.path, "clone", "-q", project.remote, otherOf(project));
      await just(project, {});
      await fn(project);
    },
  });
}

/** Another clone, which moves the default branch. */
function otherOf(project: Project): string {
  return join(project.path, "other");
}

/** What each run of a recipe does, in turn, as TypeScript code. Then it passes. */
async function just(
  project: Project,
  turns: Wanted["turns"],
  { hasCheck = true, hasRecipes = true }: {
    readonly hasCheck?: boolean;
    readonly hasRecipes?: boolean;
  } = {},
): Promise<void> {
  const recipes = [
    ...(hasCheck ? ["check"] : []),
    ...(hasRecipes ? ["check-merge", "test-crate"] : []),
  ];
  const wanted: Wanted = { recipes, turns };
  await write(project.tools, { "wanted.json": JSON.stringify(wanted) });
}

function asked(project: Project): string[] {
  return textOf(project.tools, "asked").split("\n").filter(Boolean);
}

function status(project: Project, ...args: readonly string[]): Promise<string> {
  return project.run(project.work, ...project.script(STATUS, ...args));
}

/** A plan with every step done but the checks. */
async function built(project: Project, files: Files = BUILT): Promise<void> {
  await status(project, "start", "Better code");
  await project.commit(project.work, files, "Better code");
  for (const step of ["implement", "review", "review-standard"]) {
    await status(project, "set", step, "done");
  }
}

/** The code that runs these commands in the folder, for a turn of `just`. */
function running(folder: string, ...commands: readonly Command[]): string {
  return `for (const [name, ...args] of ${JSON.stringify(commands)}) {
      const done = new Deno.Command(name, { args, cwd: ${JSON.stringify(folder)} }).outputSync();
      if (!done.success) throw new Error(new TextDecoder().decode(done.stderr));
    }\n`;
}

/** The code that moves the default branch, for a turn of `just`. */
function theirs(project: Project, name = "theirs", text = "x\n"): string {
  const other = otherOf(project);
  const file = JSON.stringify(join(other, name));
  return running(other, ["git", "pull", "-q"]) +
    `Deno.writeTextFileSync(${file}, ${JSON.stringify(text)}, { append: true });\n` +
    running(
      other,
      ["git", "add", "-A"],
      ["git", "commit", "-q", "-m", `Add to ${name}`],
      ["git", "push", "-q"],
    );
}

const FAILS = "console.error('broken'); Deno.exit(1);";
// It ends once the test deletes this code with its folder, in case nothing else ended it.
const NEVER_ENDS = `
  while (await Deno.stat(import.meta.filename ?? "").catch(() => null) !== null) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }`;

async function moveMain(project: Project, name?: string, text?: string): Promise<void> {
  await project.run(project.path, Deno.execPath(), "eval", theirs(project, name, text));
}

function loop(project: Project, ...args: readonly string[]): Promise<string> {
  return project.run(project.main, ...project.script(SCRIPT, "feat/x", ...args));
}

function refused(project: Project, ...args: readonly string[]): Promise<string> {
  return project.fails(project.main, ...project.script(SCRIPT, "feat/x", ...args));
}

async function onRemote(project: Project): Promise<string[]> {
  return (await project.git(project.remote, "log", "--format=%s", "main")).split("\n");
}

async function assertMerged(project: Project): Promise<void> {
  assert((await onRemote(project)).includes("Better code"));
}

async function assertNotMerged(project: Project): Promise<void> {
  assert(!(await onRemote(project)).includes("Better code"));
  assert(exists(project.work));
  assert.equal(await project.git(project.work, "status", "--porcelain"), "");
}

async function message(project: Project, text = "Better code\n"): Promise<string> {
  await write(project.path, { message: text });
  return join(project.path, "message");
}

/** Has git run this code of `sh` in the repository whose git folder this is. */
async function hook(gitFolder: string, name: string, code: string): Promise<void> {
  await write(join(gitFolder, "hooks"), { [name]: `#!/bin/sh\n${code}\n` });
  if (!ON_WINDOWS) await Deno.chmod(join(gitFolder, "hooks", name), 0o755);
}

test("it checks and merges", async (project) => {
  await built(project);
  const said = await loop(project);

  assertIncludes(said, "Merged feat/x into main");
  assert.deepEqual(asked(project), ["check"]);
  assert.deepEqual(await onRemote(project), ["Better code", "change"]);
  assert(!exists(project.work));
});

test("checks that passed on this code do not run again", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check");
  await loop(project);

  assert.deepEqual(asked(project), ["check"]);
});

test("one check alone is not every check", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "fmt-check");
  await loop(project);

  assert.deepEqual(asked(project), ["fmt-check", "check"]);
});

/** A branch that passed `just check`, then the shorter checks on a newer main, but was not pushed. */
async function shortened(project: Project): Promise<void> {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check");
  await moveMain(project);
  await hook(project.remote, "pre-receive", "exit 1");
  await refused(project);
  await Deno.remove(join(project.remote, "hooks/pre-receive"));
}

test("fewer checks that were enough stay so", async (project) => {
  await shortened(project);
  await loop(project);

  assert.deepEqual(asked(project), ["check", "check-merge"]);
});

test("fewer checks are not enough for another command", async (project) => {
  await shortened(project);
  await loop(project, "--check", "just check", "--check", "just check-slow");

  assert.deepEqual(asked(project), ["check", "check-merge", "check-slow"]);
});

test("checks set by hand for a known failure are enough", async (project) => {
  await built(project);
  await status(project, "set", "checks", "done", "1 known failure: a_test");
  await loop(project);

  assert.deepEqual(asked(project), []);
  await assertMerged(project);
});

test("another command may run every check", async (project) => {
  await built(project);
  await loop(project, "--check", "just check-fast");

  assert.deepEqual(asked(project), ["check-fast"]);
});

test("a default branch that moved asks for the changed crates alone", async (project) => {
  await project.commit(project.main, {
    "Cargo.toml": '[workspace]\nmembers = ["app", "base", "tool"]\n',
    "app/Cargo.toml": crate("app", "base"),
    "app/src/lib.rs": "",
    "base/Cargo.toml": crate("base"),
    "base/src/lib.rs": "",
    "tool/Cargo.toml": crate("tool"),
    "tool/src/lib.rs": "",
    "fuzz/Cargo.toml": `${crate("fuzz")}\n[workspace]\n`,
    "fuzz/src/lib.rs": "",
  });
  await project.git(project.main, "push", "-q");
  await project.git(project.work, "merge", "-q", "main");
  await built(project, { "base/src/lib.rs": "// New.\n", "fuzz/src/lib.rs": "// New.\n" });
  await just(project, { check: [theirs(project, "tool/src/lib.rs")] });
  const said = await loop(project);

  assert.deepEqual(asked(project), ["check", "check-merge", "test-crate base"]);
  assertIncludes(said, "origin/main moved");
  assert.deepEqual((await onRemote(project)).slice(0, 2), [
    "Better code",
    "Add to tool/src/lib.rs",
  ]);
  assertIncludes(
    await project.run(project.main, ...project.script(STATUS)),
    "`just check-merge` and the tests of base passed; `just check` did on an earlier",
  );
}, { ignore: !HAS_CARGO });

test("a manifest that cargo cannot read asks for every check", async (project) => {
  await built(project, { "old/Cargo.toml": "[package\n" });
  await just(project, { check: [theirs(project)] });
  await loop(project);

  assert.deepEqual(asked(project), ["check", "check"]);
}, { ignore: !HAS_CARGO });

test("checks that passed before the loop count", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check");
  await moveMain(project);
  await loop(project);

  assert.deepEqual(asked(project), ["check", "check-merge"]);
});

test("a branch that changed since runs every check", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check");
  await project.commit(project.work, { code: "newer\n" }, "Better code");
  for (const step of ["review", "review-standard"]) await status(project, "set", step, "done");
  await moveMain(project);
  await loop(project, "-F", await message(project));

  assert.deepEqual(asked(project), ["check", "check"]);
});

const SLOW: readonly string[] = ["--check", "just check test-window", "--check", "just check-slow"];

/** Runs the commands of `SLOW` as the skill does, each in a step of its own. */
async function checkedSlow(project: Project): Promise<void> {
  await status(project, "run", "checks", "--", "just", "check", "test-window");
  await status(project, "run", "check-slow", "--", "just", "check-slow");
}

/** Commits files after the checks, and records that the reviews saw them. */
async function changeAfter(project: Project, files: Files): Promise<void> {
  await project.commit(project.work, files, "Better code");
  await reviewed(project);
}

async function reviewed(project: Project): Promise<void> {
  for (const step of ["review", "review-standard"]) await status(project, "set", step, "done");
}

test("commands that passed in steps of their own do not run again", async (project) => {
  await built(project);
  await checkedSlow(project);
  await loop(project, ...SLOW);

  assert.deepEqual(asked(project), ["check test-window", "check-slow"]);
  await assertMerged(project);
});

test("only the command that did not pass runs", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check", "test-window");
  await loop(project, ...SLOW);

  assert.deepEqual(asked(project), ["check test-window", "check-slow"]);
});

test("a command that passed before the last fix runs again without the other", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check", "test-window");
  await changeAfter(project, { code: "newer\n" });
  await status(project, "run", "check-slow", "--", "just", "check-slow");
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project), ["check test-window", "check-slow", "check test-window"]);
});

test("a change to the docs alone asks for `just check` alone", async (project) => {
  await built(project);
  await checkedSlow(project);
  await changeAfter(project, { "docs/a.md": "New.\n", "README.MD": "New.\n" });
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project), ["check test-window", "check-slow", "check"]);
  assertIncludes(
    await project.run(project.main, ...project.script(STATUS)),
    "`just check` passed; `just check test-window`, `just check-slow` did before the docs changed",
  );
});

test("docs that `just check` already checked ask for nothing", async (project) => {
  await built(project);
  await checkedSlow(project);
  await changeAfter(project, { "a.md": "New.\n" });
  await status(project, "run", "checks", "--", "just", "check");
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project), ["check test-window", "check-slow", "check"]);
  await assertMerged(project);
});

test("changed docs and a default branch that moved ask for both", async (project) => {
  await built(project);
  await checkedSlow(project);
  await changeAfter(project, { "a.md": "New.\n" });
  await moveMain(project);
  await just(project, { "check-merge": [theirs(project)] });
  const said = await loop(project, ...SLOW, "-F", await message(project));

  assertIncludes(said, "Round 2: ");
  const first = ["check test-window", "check-slow", "check", "check-merge"];
  assert.deepEqual(asked(project), [...first, "check-merge"]);
  const both = "`just check test-window`, `just check-slow` did on an earlier origin/main and " +
    "before the docs changed";
  assertIncludes(
    await project.run(project.main, ...project.script(STATUS)),
    `\`just check-merge\` passed; ${both}; \`just check\` did on an earlier origin/main`,
  );
});

test("a whole run of `just check` holds the check of the docs", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check", "test-window");
  await changeAfter(project, { code: "newer\n" });
  await status(project, "run", "check-slow", "--", "just", "check-slow");
  await changeAfter(project, { "a.md": "New.\n" });
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project), ["check test-window", "check-slow", "check test-window"]);
});

test("a change to more than the docs runs every check", async (project) => {
  await built(project, { code: "new\n", tool: "x\n" });
  await checkedSlow(project);
  const every = ["check test-window", "check-slow"];
  await changeAfter(project, { "a.md": "New.\n", code: "  new\n" });
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project), [...every, ...every]);
});

test("code that becomes a page of the docs runs every check", async (project) => {
  await built(project);
  await checkedSlow(project);
  const every = ["check test-window", "check-slow"];
  await project.git(project.work, "mv", "code", "code.md");
  await changeAfter(project, {});
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project), [...every, ...every]);
});

test("a check that failed takes back what passed in another step", async (project) => {
  await built(project);
  await checkedSlow(project);
  await moveMain(project);
  await just(project, { "check-merge": [FAILS] });
  assertIncludes(await refused(project, ...SLOW), "`just check-merge` failed");
  await loop(project, ...SLOW);

  const every = ["check test-window", "check-slow"];
  assert.deepEqual(asked(project), [...every, "check-merge", ...every, "check-merge"]);
  await assertMerged(project);
});

test("every command ends a failure set by hand", async (project) => {
  await built(project);
  await checkedSlow(project);
  await status(project, "set", "checks", "failed", "a_test hangs");
  await loop(project, ...SLOW);

  const every = ["check test-window", "check-slow"];
  assert.deepEqual(asked(project), [...every, ...every]);
  await assertMerged(project);
});

test("a commit made during the first of two commands is not merged", async (project) => {
  await built(project);
  const commit = "Deno.writeTextFileSync('code', 'unchecked\\n');\n" +
    running(
      project.work,
      ["git", "commit", "-q", "-a", "-m", "Unchecked"],
      project.script(STATUS, "set", "review", "done"),
      project.script(STATUS, "set", "review-standard", "done"),
    );
  await just(project, { "check test-window": [commit] });

  assertIncludes(await refused(project, ...SLOW), "Checks: run again: the code changed since");
  assert.deepEqual(asked(project), ["check test-window"]);
  await assertNotMerged(project);
});

test("a whole check does not replace those for a newer default branch", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check");
  await changeAfter(project, { code: "newer\n" });
  await status(project, "run", "window", "--", "just", "test-window");
  await moveMain(project);
  const every = ["--check", "just check", "--check", "just test-window"];
  await loop(project, ...every, "-F", await message(project));

  assert.deepEqual(asked(project), ["check", "test-window", "check-merge", "check"]);
});

test("a slow test that failed runs again after a change to the docs", async (project) => {
  await built(project);
  await checkedSlow(project);
  await moveMain(project);
  await just(project, { "check-merge": [FAILS], "check-slow": [FAILS] });
  await refused(project, ...SLOW);
  assertIncludes(await refused(project, ...SLOW), "`just check-slow` failed");
  await changeAfter(project, { "a.md": "New.\n" });
  await status(project, "run", "checks", "--", "just", "check", "test-window");
  const before = asked(project).length;
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project).slice(before), ["check-slow"]);
});

test("a failure set by hand takes back what passed in another step", async (project) => {
  await built(project);
  await checkedSlow(project);
  await status(project, "set", "checks", "failed", "the slow tests fail");
  await changeAfter(project, { "a.md": "New.\n" });
  await status(project, "run", "checks", "--", "just", "check", "test-window");
  const before = asked(project).length;
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project).slice(before), ["check-slow"]);
});

test("a review that failed takes back no check", async (project) => {
  await built(project);
  await checkedSlow(project);
  await status(project, "set", "review", "failed", "1 finding");
  await reviewed(project);
  await loop(project, ...SLOW);

  assert.deepEqual(asked(project), ["check test-window", "check-slow"]);
});

test("one command of several does not end a failure set by hand", async (project) => {
  await built(project);
  await status(project, "set", "checks", "failed", "a_test hangs");
  await just(project, { "check-slow": [FAILS] });
  await refused(project, ...SLOW);

  const shown = await project.run(project.main, ...project.script(STATUS));
  assertIncludes(shown, "a_test hangs; `just check-slow` failed");
});

test("docs that passed on an older default branch alone are checked again", async (project) => {
  await built(project, { ...BUILT, "a.md": "One.\n" });
  await status(project, "run", "checks", "--", "just", "check");
  await moveMain(project);
  await project.git(project.work, "fetch", "-q");
  await project.git(project.work, "merge", "-q", "--no-edit", "origin/main");
  await changeAfter(project, { "a.md": "Two.\n" });
  await checkedSlow(project);
  await changeAfter(project, { "a.md": "One.\n" });
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project), ["check", "check test-window", "check-slow", "check"]);
});

test("a change of spaces is a change of the code", async (project) => {
  await built(project);
  await checkedSlow(project);
  await changeAfter(project, { code: "  new\n" });
  await loop(project, ...SLOW, "-F", await message(project));

  const every = ["check test-window", "check-slow"];
  assert.deepEqual(asked(project), [...every, ...every]);
});

test("a change of spaces in the docs asks for `just check`", async (project) => {
  await built(project, { ...BUILT, "a.md": "  - b\n" });
  await checkedSlow(project);
  await changeAfter(project, { "a.md": "- b\n" });
  await loop(project, ...SLOW, "-F", await message(project));

  assert.deepEqual(asked(project), ["check test-window", "check-slow", "check"]);
});

test("a submodule that git ignores is not part of the docs", async (project) => {
  const point = (at: string): Promise<string> =>
    project.git(project.work, "update-index", "--add", "--cacheinfo", `160000,${at},lib`);
  const old = await project.git(project.work, "rev-parse", "HEAD");
  await built(project);
  await project.git(project.main, "config", "diff.ignoreSubmodules", "all");
  await point(old);
  await project.git(project.work, "commit", "-q", "-m", "Add lib");
  await reviewed(project);
  await checkedSlow(project);
  await point(await project.git(project.work, "rev-parse", "HEAD"));
  await write(project.work, { "a.md": "New.\n" });
  await project.git(project.work, "add", "a.md");
  await project.git(project.work, "commit", "-q", "-m", "Move lib");
  await reviewed(project);
  await loop(project, ...SLOW, "-F", await message(project));

  const every = ["check test-window", "check-slow"];
  assert.deepEqual(asked(project), [...every, ...every]);
});

test("a failure that was set to waiting runs every check again", async (project) => {
  await built(project);
  await checkedSlow(project);
  await status(project, "set", "checks", "failed", "a_test hangs");
  await status(project, "set", "checks", "waiting");
  await loop(project, ...SLOW);

  const every = ["check test-window", "check-slow"];
  assert.deepEqual(asked(project), [...every, ...every]);
});

test("another check that failed runs again though it is set to waiting", async (project) => {
  await built(project);
  await just(project, { lint: [FAILS] });
  await project.fails(
    project.work,
    ...project.script(STATUS, "run", "checks", "--", "just", "lint"),
  );
  await status(project, "set", "checks", "waiting");
  await loop(project);

  assert.deepEqual(asked(project), ["lint", "check", "lint"]);
});

test("changed docs run `just check` whole when it is the command", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check");
  await changeAfter(project, { "a.md": "New.\n" });
  await loop(project, "-F", await message(project));

  assert.deepEqual(asked(project), ["check", "check"]);
  const shown = await project.run(project.main, ...project.script(STATUS));
  assertIncludes(shown, "`just check` passed");
  assertLacks(shown, "before the docs changed");
});

test("the checks need a record of their own", async (project) => {
  await built(project);
  await status(project, "run", "trial", "--", "just", "check");
  await loop(project, "--check", "just check", "--check", " just  check");

  assert.deepEqual(asked(project), ["check", "check"]);
  await assertMerged(project);
});

test("the pass with the fewest changes since counts", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check-slow");
  await changeAfter(project, { "a.md": "New.\n" });
  await status(project, "run", "check-slow", "--", "just", "check-slow");
  await moveMain(project);
  await loop(project, "--check", "just check-slow", "-F", await message(project));

  assert.deepEqual(asked(project), ["check-slow", "check-slow", "check-merge"]);
});

test("a command named by the user runs to its end and once", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check");
  await moveMain(project);
  const done = join(project.path, "done");
  const slow = `${theirs(project)}
    await new Promise((resolve) => setTimeout(resolve, 2000));
    Deno.writeTextFileSync(${JSON.stringify(done)}, "");`;
  await just(project, { "check-merge": [slow] });
  const every = ["--check", "just check", "--check", "just check-merge"];
  await loop(project, ...every, "--look", "0.2");

  assert(exists(done));
  assert.deepEqual(asked(project), ["check", "check-merge", "check-merge"]);
  assertIncludes(
    await project.run(project.main, ...project.script(STATUS)),
    "`just check-merge` passed; `just check` did on an earlier origin/main",
  );
});

test("the shorter checks end early when the default branch moves", async (project) => {
  await built(project);
  await status(project, "run", "checks", "--", "just", "check");
  await moveMain(project);
  await just(project, { "check-merge": [theirs(project) + NEVER_ENDS] });
  await loop(project, "--look", "0.2");

  assert.deepEqual(asked(project), ["check", "check-merge", "check-merge"]);
});

test("changed docs need the recipes that check them", async (project) => {
  await built(project);
  await checkedSlow(project);
  await changeAfter(project, { "a.md": "New.\n" });
  await moveMain(project);
  await just(project, {}, { hasRecipes: false });
  await loop(project, ...SLOW, "-F", await message(project));

  const every = ["check test-window", "check-slow"];
  assert.deepEqual(asked(project), [...every, ...every]);
});

test("changed docs run every check in a project without `check`", async (project) => {
  const tests = ["--check", "just test"];
  await built(project);
  await just(project, {}, { hasCheck: false });
  await status(project, "run", "checks", "--", "just", "test");
  await changeAfter(project, { "a.md": "New.\n" });
  await loop(project, ...tests, "-F", await message(project));

  assert.deepEqual(asked(project), ["test", "test"]);
});

test("a project without the recipes runs every check", async (project) => {
  await built(project);
  await just(project, { check: [theirs(project)] }, { hasRecipes: false });
  await loop(project);

  assert.deepEqual(asked(project), ["check", "check"]);
});

test("a check that fails merges nothing and the next run runs them all", async (project) => {
  await built(project);
  await just(project, { check: [theirs(project)], "check-merge": [FAILS] });
  assertIncludes(await refused(project), "`just check-merge` failed");
  await assertNotMerged(project);

  await loop(project);
  assert.deepEqual(asked(project), ["check", "check-merge", "check", "check-merge"]);
});

test("another check that failed on this code runs again and can stop it", async (project) => {
  await built(project);
  await just(project, { lint: [FAILS, FAILS] });
  await project.fails(
    project.work,
    ...project.script(STATUS, "run", "checks", "--", "just", "lint"),
  );
  assertIncludes(await refused(project), "`just lint` failed");
  await assertNotMerged(project);

  await loop(project);
  assert.deepEqual(asked(project), ["lint", "check", "lint", "check", "lint"]);
});

test("a check that is not installed stops it", async (project) => {
  await built(project);

  const said = await refused(project, "--check", "no-such-program");
  assertIncludes(said, "no-such-program is not installed");
  await assertNotMerged(project);
});

test("a check that leaves uncommitted files merges nothing", async (project) => {
  await built(project);
  await just(project, { check: ["Deno.writeTextFileSync('left', 'x');"] });

  assertIncludes(await refused(project), "uncommitted files:\n?? left");
  await Deno.remove(join(project.work, "left"));
  await assertNotMerged(project);
  assert.deepEqual(asked(project), ["check"]);
});

test("a step taken back during the checks stops the merge", async (project) => {
  await built(project);
  const command = project.script(STATUS, "set", "review", "failed", "1 finding");
  await just(project, { check: [running(project.work, command)] });

  assertIncludes(await refused(project), "Review: 1 finding");
  await assertNotMerged(project);
});

test("a commit made during the checks is not merged", async (project) => {
  await built(project);
  const commit = "Deno.writeTextFileSync('code', 'unchecked\\n');\n" +
    running(project.work, ["git", "commit", "-q", "-a", "-m", "Unchecked"]);
  await just(project, { check: [commit] });

  assertIncludes(await refused(project), "Checks: run again: the code changed since");
  await assertNotMerged(project);
});

test("a conflict is undone and named", async (project) => {
  await built(project, { shared: "ours\n" });
  await moveMain(project, "shared", "theirs\n");
  const said = await refused(project);

  assertIncludes(said, "origin/main conflicts with feat/x");
  assertIncludes(said, "shared");
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);
});

test("a merge that fails without a conflict is undone", async (project) => {
  await built(project);
  await moveMain(project);
  await hook(join(project.main, ".git"), "pre-merge-commit", "echo closed >&2\nexit 1");
  const said = await refused(project);

  assertIncludes(said, "`git merge` failed: closed");
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);
  assert.equal(await project.git(project.work, "log", "-1", "--format=%s"), "Better code");
});

test("a default branch that never rests ends it", async (project) => {
  await built(project);
  const moves = theirs(project);
  await just(project, { check: [moves], "check-merge": Array.from({ length: 5 }, () => moves) });

  assertIncludes(await refused(project, "--rounds", "3"), "moved in each of the 3 rounds");
  assert.deepEqual(asked(project), ["check", "check-merge", "check-merge"]);
  await assertNotMerged(project);
});

test("a refused push stops it", async (project) => {
  await built(project);
  await hook(project.remote, "pre-receive", "echo closed\nexit 1");

  assertIncludes(await refused(project), "closed");
  assert.deepEqual(asked(project), ["check"]);
  await assertNotMerged(project);
});

test("a push that another one overtakes starts another round", async (project) => {
  await built(project);
  const other = otherOf(project);
  await project.commit(other, { theirs: "x\n" }, "Theirs");
  const push = "unset $(git rev-parse --local-env-vars)\n" +
    `git -C '${other.replaceAll("\\", "/")}' push -q origin HEAD:main`;
  await hook(join(project.main, ".git"), "pre-push", push);
  const said = await loop(project);

  assertIncludes(said, "Round 2: ");
  assert.deepEqual(asked(project), ["check", "check-merge"]);
  assert.deepEqual(await onRemote(project), ["Better code", "Theirs", "change"]);
});

test("a step that is not done stops it before the checks", async (project) => {
  await built(project);
  await status(project, "set", "review", "waiting");
  await status(project, "set", "review-standard", "waiting");

  assertIncludes(await refused(project), "Review: ");
  assert.deepEqual(asked(project), []);
});

test("a step that was never recorded stops it", async (project) => {
  await status(project, "start", "Better code");
  await project.commit(project.work, BUILT, "Better code");
  await status(project, "set", "implement", "done");
  await status(project, "set", "review", "done");

  assertIncludes(await refused(project), "not every step is done:\nReview standard: not recorded");
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);
});

test("a step of the project's own stops it unless it is done or skipped", async (project) => {
  await built(project);
  await status(project, "set", "Try it", "failed", "it crashes");
  assertIncludes(await refused(project), "not every step is done:\nTry it: failed");
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);

  await status(project, "set", "Try it", "skip");
  await loop(project);
  await assertMerged(project);
});

test("code that changed since its review stops it before the checks", async (project) => {
  await built(project);
  await project.commit(project.work, { code: "newer\n" }, "Better code");

  const said = await refused(project, "-F", await message(project));
  assertIncludes(said, "Review: one more pass: the code changed since");
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);
});

/** A plan whose review failed, and that lacks nothing else but the checks. */
async function failedReview(project: Project): Promise<void> {
  await built(project);
  await status(project, "set", "review", "failed", "1 low finding");
}

test("a review that the user accepts does not stop it", async (project) => {
  await failedReview(project);
  assertIncludes(await refused(project), "Review: failed");
  await assertNotMerged(project);

  await loop(project, "--accept", "review");
  assert.deepEqual(asked(project), ["check"]);
  await assertMerged(project);
  const shown = await project.run(project.main, ...project.script(STATUS, "show", "feat/x"));
  assert.match(shown, /✅ \| Review +\| accepted by the user: 1 low finding /);
});

test("an accepted review accepts no other step", async (project) => {
  await failedReview(project);
  await status(project, "set", "review-standard", "failed", "2 findings");

  const said = await refused(project, "--accept", "review");
  assertIncludes(said, "Review standard: failed");
  assertLacks(said, "Review: ");
  assertIncludes(await refused(project, "--accept", "checks"), "invalid choice");
  await assertNotMerged(project);
  assert.deepEqual(asked(project), []);

  await loop(project, "--accept", "review", "--accept", "review-standard");
  await assertMerged(project);
});

test("an accepted review does not hold for other code", async (project) => {
  await failedReview(project);
  await just(project, { check: [FAILS] });
  assertIncludes(await refused(project, "--accept", "review"), "`just check` failed");
  await project.commit(project.work, { code: "newer\n" }, "Better code");

  const said = await refused(project, "-F", await message(project), "--accept", "review");
  assertIncludes(said, "Review: one more pass: the code changed since");
  await assertNotMerged(project);
});

test("only a failed review with its findings can be accepted", async (project) => {
  await failedReview(project);
  const cases = [
    { state: "waiting", note: "pass 2 runs", shown: "pass 2 runs" },
    { state: "waiting", note: "", shown: "waiting without a note" },
    { state: "failed", note: "", shown: "failed without a note" },
  ];
  for (const { state, note, shown } of cases) {
    await status(project, "set", "review", state, note);
    const said = await refused(project, "--accept", "review");
    assertIncludes(said, `Review: ${shown}`);
    assertIncludes(said, "can be accepted");
  }
  await assertNotMerged(project);
});

test("every check ends a failure that was set by hand", async (project) => {
  await built(project);
  await status(project, "set", "checks", "failed", "no window");
  await project.ran(
    project.work,
    project.script(STATUS, "run", "checks", "--", "just", "check"),
  );
  await loop(project);

  assert.deepEqual(asked(project), ["check", "check"]);
  await assertMerged(project);
});

test("a new branch with the name of a merged one needs its own plan", async (project) => {
  await built(project);
  await loop(project);
  await project.git(project.main, "worktree", "add", "-q", "-b", "feat/x", project.work);
  await project.commit(project.work, { code: "newer\n" }, "Unreviewed");

  assertIncludes(await refused(project), "start a plan for the new work");
  assert.deepEqual(asked(project), ["check"]);
  assert(!(await onRemote(project)).includes("Unreviewed"));
});

test("a missing message stops it before the checks", async (project) => {
  await built(project);
  await project.commit(project.work, { code: "newer\n" }, "Fix it");

  assertIncludes(await refused(project), "2 commits");
  assert.deepEqual(asked(project), []);
});

test("a message that cannot be used stops it before the checks", async (project) => {
  await built(project);

  assertIncludes(await refused(project, "-F", "nowhere"), "the message cannot be read");
  assertIncludes(await refused(project, "-F", await message(project, "\n")), "message is empty");
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);
});

test("the message's path starts at the caller's folder", async (project) => {
  await built(project);
  await message(project, "Better code, whole\n");
  await loop(project, "-F", "../message");

  assert.equal((await onRemote(project))[0], "Better code, whole");
});

test("uncommitted files stop it", async (project) => {
  await built(project);
  await write(project.work, { left: "x" });

  assertIncludes(await refused(project), "uncommitted files");
  assert.deepEqual(asked(project), []);
});

test("a main checkout that is not ready stops it before the checks", async (project) => {
  await built(project);
  await write(project.main, { left: "x" });
  assertIncludes(await refused(project), `${project.main} has uncommitted files:\n?? left`);

  await project.commit(project.main, {}, "Mine");
  assertIncludes(await refused(project), "the local main has commits that are not pushed");
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);
});

test("a branch whose change is already merged stops it", async (project) => {
  await built(project, { code: "old\nx\n" });
  await moveMain(project, "code");

  assertIncludes(await refused(project), "feat/x changes nothing");
  assert.deepEqual(asked(project), []);
});

test("a branch without a plan", async (project) => {
  await project.commit(project.work, BUILT, "Better code");

  assertIncludes(await refused(project), "no plan is recorded");
  await assertNotMerged(project);
});

test("a plan that cannot be read stops it", async (project) => {
  await built(project);
  await write(project.main, { ".git/implement-status/feat%2Fx.json": "{" });

  assertIncludes(await refused(project), "holds no plan");
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);
});

test("a branch that is not there or has no worktree stops it", async (project) => {
  await built(project);
  for (const name of ["main", "feat/none"]) {
    const said = await project.fails(project.main, ...project.script(SCRIPT, name));
    assertIncludes(said, `there is no branch ${name} to merge`);
  }
  await project.git(project.main, "worktree", "remove", project.work);

  assertIncludes(await refused(project), "feat/x is checked out nowhere");
  assert.deepEqual(asked(project), []);
  assert.deepEqual(await onRemote(project), ["change"]);
});

test("an origin that does not answer stops it", async (project) => {
  await built(project);
  const away = join(project.path, "away.git");
  await Deno.rename(project.remote, away);

  assertIncludes(await refused(project), "`git fetch` failed: ");
  await Deno.rename(away, project.remote);
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);
});

test("an origin without a default branch stops it", async (project) => {
  await built(project);
  await project.git(project.remote, "update-ref", "refs/heads/trunk", "main");
  await project.git(project.remote, "update-ref", "-d", "refs/heads/main");
  await project.git(project.main, "update-ref", "-d", "refs/remotes/origin/main");

  assertIncludes(await refused(project), "origin has no default branch");
  assert.deepEqual(asked(project), []);
  assert(exists(project.work));
});

test("arguments that cannot be read run nothing", async (project) => {
  await built(project);
  const wrong = [
    [],
    ["feat/x", "main"],
    ["feat/x", "--force"],
    ["feat/x", "--rounds", "x"],
    ["feat/x", "--look", "-1"],
    ["feat/x", "--look=soon"],
  ];
  for (const args of wrong) {
    const { code, errors } = await project.ran(project.main, project.script(SCRIPT, ...args));
    assert.equal(code, 2, args.join(" "));
    assertIncludes(errors, "usage: merge_loop.ts");
  }
  assert.deepEqual(asked(project), []);
  await assertNotMerged(project);
});

test("a check ends early when the default branch moves", async (project) => {
  await built(project);
  const turns = { check: [theirs(project) + NEVER_ENDS] };
  await just(project, turns, { hasRecipes: false });
  const started = performance.now();
  await loop(project, "--look", "0.2");

  assert(performance.now() - started < SECONDS * 1000);
  assert.deepEqual(asked(project), ["check", "check"]);
  await assertMerged(project);
});

test("every check runs to its end when less can follow", async (project) => {
  await built(project);
  const done = join(project.path, "done");
  const slow = `${theirs(project)}
    await new Promise((resolve) => setTimeout(resolve, 2000));
    Deno.writeTextFileSync(${JSON.stringify(done)}, "");`;
  await just(project, { check: [slow] });
  await loop(project, "--look", "0.2");

  assert(exists(done));
  assert.deepEqual(asked(project), ["check", "check-merge"]);
});

Deno.test("the words of a check are those of a shell", () => {
  const cases: readonly [string, readonly string[]][] = [
    ["just check", ["just", "check"]],
    ["  just\t check\n", ["just", "check"]],
    ["'a b' \"c d\" e' 'f", ["a b", "c d", "e f"]],
    ["a '' \"\"", ["a", "", ""]],
    [String.raw`a\ b 'c\d' "e\f" "g\"h\\i"`, ["a b", String.raw`c\d`, String.raw`e\f`, 'g"h\\i']],
    ["", []],
  ];
  for (const [line, words] of cases) assert.deepEqual(shellWords(line), words, line);
  for (const line of ["just 'check", 'just "check', "just check\\"]) {
    assert.throws(() => shellWords(line), Error, line);
  }
  const words = [String.raw`C:\a folder\it's.exe`, "", 'say "é"', "$HOME", "x"];
  assert.deepEqual(shellWords(shellLine(words)), words);
});

// The signals. Windows has none of them to send to another process.

test("under nohup it outlives the terminal", async (project) => {
  await built(project);
  const pid = join(project.path, "pid");
  const hangUp = `Deno.kill(Number(Deno.readTextFileSync(${JSON.stringify(pid)})), "SIGHUP");
    await new Promise((resolve) => setTimeout(resolve, 1000));`;
  await just(project, { check: [hangUp] });
  const code = 'echo $$ > "$0"; exec nohup "$@"';
  const command = project.script(SCRIPT, "feat/x");
  await project.run(project.main, "sh", "-c", code, pid, ...command);

  assert.deepEqual(asked(project), ["check"]);
  await assertMerged(project);
}, { ignore: ON_WINDOWS });

for (
  const { signal, code } of [{ signal: "SIGTERM", code: 143 }, {
    signal: "SIGINT",
    code: 130,
  }] as const
) {
  test(`${signal} ends the check too`, async (project) => {
    await built(project);
    const file = join(project.path, "pid");
    const note = `Deno.writeTextFileSync(${JSON.stringify(file)}, String(Deno.pid));\n`;
    await just(project, { check: [note + NEVER_ENDS] });
    const command = project.script(SCRIPT, "feat/x");
    await using script = new Running(project, project.main, command, join(project.path, "said"));
    await until(() => textOf(file) !== "" || script.hasEnded, () => "the check did not begin");
    assert(!script.hasEnded, "the loop ended before its check began");
    script.kill(signal);

    assert.equal(await script.end(), code);
    assert.throws(() => process.kill(Number(textOf(file)), 0), { code: "ESRCH" });
    await assertNotMerged(project);
  }, { ignore: ON_WINDOWS });
}

test("SIGTERM ends the push too", async (project) => {
  await built(project);
  const [began, goesOn] = [join(project.path, "began"), join(project.path, "goes_on")];
  const waits = `touch '${began}'\nuntil [ -e '${goesOn}' ]; do sleep 0.05; done`;
  await hook(join(project.main, ".git"), "pre-push", waits);
  try {
    const command = project.script(SCRIPT, "feat/x");
    await using script = new Running(project, project.main, command, join(project.path, "said"));
    await until(() => exists(began) || script.hasEnded, () => "the push did not begin");
    assert(!script.hasEnded, "the loop ended before its push began");
    script.kill("SIGTERM");

    assert.equal(await script.end(), 143);
  } finally {
    await Deno.writeTextFile(goesOn, "");
  }
  // Time for a push that nobody ended.
  await sleep(2);
  await assertNotMerged(project);
}, { ignore: ON_WINDOWS });

// Merges of one repository that run at once

/** Merges that wait for each other, with checks that wait for the test. */
class Turns implements AsyncDisposable {
  readonly #started: Running[] = [];
  readonly workY: string;
  /** The command that runs every check. */
  readonly check: string;

  private constructor(readonly project: Project) {
    this.workY = join(project.path, "work-y");
    const held = join(PROGRAMS, "held_check.ts");
    this.check = shellLine([Deno.execPath(), "run", "-A", "--no-config", held, project.tools]);
  }

  /** The project's branches `feat/x` and `feat/y` lack nothing but the checks. */
  static async of(project: Project): Promise<Turns> {
    const turns = new Turns(project);
    await Deno.mkdir(project.tools);
    await project.git(project.main, "worktree", "add", "-q", "-b", "feat/y", turns.workY);
    await turns.#built(project.work, "Add x");
    await turns.#built(turns.workY, "Add y");
    return turns;
  }

  async #built(folder: string, title: string): Promise<void> {
    await this.status(folder, "start", title);
    await this.project.commit(folder, { [title]: "new\n" }, title);
    for (const step of ["implement", "review", "review-standard"]) {
      await this.status(folder, "set", step, "done");
    }
  }

  status(folder: string, ...args: readonly string[]): Promise<string> {
    return this.project.run(folder, ...this.project.script(STATUS, ...args));
  }

  letGo(...names: readonly string[]): void {
    for (const name of names) Deno.writeTextFileSync(join(this.project.tools, `go-${name}`), "");
  }

  /** What a merge said, in the file of that name. */
  said(name: string): string {
    return textOf(this.project.path, name);
  }

  /** The branches whose checks began. */
  began(): string[] {
    return this.said("tools/began").split("\n").filter(Boolean);
  }

  /** Starts a merge, which writes what it says in the file of that name. */
  begin(branch: string, name: string, folder = this.project.main): Running {
    const command = this.project.script(SCRIPT, branch, "--check", this.check);
    const running = new Running(this.project, folder, command, join(this.project.path, name));
    this.#started.push(running);
    return running;
  }

  async waitFor(text: string, name: string): Promise<void> {
    await until(() => this.said(name).includes(text), () => `no ${text} in ${this.said(name)}`);
  }

  /** The merge of `feat/x`, in the middle of its check. */
  async hold(): Promise<Running> {
    const first = this.begin("feat/x", "first");
    await this.waitFor("feat-x", "tools/began");
    return first;
  }

  async waitBehind(branch: string, name: string, folder?: string): Promise<Running> {
    const running = this.begin(branch, name, folder);
    await this.waitFor("Waiting for the merge of feat/x, process ", name);
    return running;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    for (const running of this.#started) running.kill("SIGKILL");
    for (const running of this.#started) await running.ended;
    // A check outlives the merge that a test kills.
    this.letGo("feat-x", "feat-y");
    const end = performance.now() + 10_000;
    const count = (name: string): number => this.said(name).split("\n").length;
    while (count("tools/ended") < count("tools/began") && performance.now() < end) {
      await sleep(0.05);
    }
  }
}

function testTurns(name: string, fn: (turns: Turns, project: Project) => Promise<void>): void {
  Deno.test(name, async () => {
    await using project = await Project.of({ code: "old\n" });
    await using turns = await Turns.of(project);
    await fn(turns, project);
  });
}

testTurns("a merge waits for the one that runs", async (turns, project) => {
  const first = await turns.hold();
  const second = await turns.waitBehind("feat/y", "second");
  assert.deepEqual(turns.began(), ["feat-x"]);
  turns.letGo("feat-x", "feat-y");

  assert.deepEqual([await first.end(), await second.end()], [0, 0], turns.said("second"));
  assert.deepEqual(await onRemote(project), ["Add y", "Add x", "change"]);
  // The second one checks once, on the default branch that holds the first.
  assert.deepEqual(turns.began(), ["feat-x", "feat-y"]);
  assert.equal(turns.said("second").split("Waiting").length - 1, 1);
  const holder = turns.said("main/.git/implement-status/merge.holder");
  assert.match(holder, /^feat\/y, process \d+$/);
});

testTurns("a merge that is killed frees the turn", async (turns, project) => {
  const first = await turns.hold();
  const second = await turns.waitBehind("feat/y", "second");
  const other = otherOf(project);
  await project.git(project.path, "clone", "-q", project.remote, other);
  await project.commit(other, { theirs: "new\n" }, "Add theirs");
  await project.git(other, "push", "-q");
  first.kill("SIGKILL");
  turns.letGo("feat-y");

  assert.equal(await second.end(), 0, turns.said("second"));
  assert.deepEqual(await onRemote(project), ["Add y", "Add theirs", "change"]);
  // It checks once, on what was pushed while it waited.
  assert.deepEqual(turns.began(), ["feat-x", "feat-y"]);
});

testTurns("a branch merged while another run waited for it", async (turns, project) => {
  const first = await turns.hold();
  const again = await turns.waitBehind("feat/x", "again", project.work);
  turns.letGo("feat-x");

  assert.deepEqual([await first.end(), await again.end()], [0, 1], turns.said("first"));
  assertIncludes(turns.said("again"), "there is no branch feat/x to merge");
  assertIncludes(turns.said("first"), REMOVED);
  assert.deepEqual(await onRemote(project), ["Add x", "change"]);
});

testTurns("a step that is not done stops it before the wait", async (turns) => {
  await turns.hold();
  await turns.status(turns.workY, "set", "review", "waiting");

  assert.equal(await turns.begin("feat/y", "second").end(), 1);
  assertIncludes(turns.said("second"), "Review: ");
  assertLacks(turns.said("second"), "Waiting");
});

testTurns("it may start in the folder that the first merge removes", async (turns, project) => {
  const first = await turns.hold();
  const second = await turns.waitBehind("feat/y", "second", project.work);
  turns.letGo("feat-x", "feat-y");

  assert.deepEqual([await first.end(), await second.end()], [0, 0], turns.said("second"));
  assertIncludes(turns.said("first"), REMOVED);
});

testTurns("a step taken back during the wait stops it", async (turns) => {
  await turns.hold();
  const second = await turns.waitBehind("feat/y", "second");
  await turns.status(turns.workY, "set", "review", "waiting");
  await turns.status(turns.workY, "set", "review-standard", "waiting");
  turns.letGo("feat-x", "feat-y");

  assert.equal(await second.end(), 1);
  assertIncludes(turns.said("second"), "Review: ");
  assert.deepEqual(turns.began(), ["feat-x"]);
});

testTurns("a commit made during the wait needs a message", async (turns, project) => {
  await turns.hold();
  const second = await turns.waitBehind("feat/y", "second");
  await project.commit(turns.workY, { more: "new\n" }, "Add more");
  for (const step of ["implement", "review", "review-standard"]) {
    await turns.status(turns.workY, "set", step, "done");
  }
  turns.letGo("feat-x", "feat-y");

  assert.equal(await second.end(), 1);
  assertIncludes(turns.said("second"), "2 commits");
  assert.deepEqual(turns.began(), ["feat-x"]);
});

testTurns("a branch that holds one merged since its review", async (turns, project) => {
  await project.git(turns.workY, "merge", "-q", "--no-edit", "feat/x");
  turns.letGo("feat-x", "feat-y");
  // With its own message, the merge can get the hash of the branch's commit.
  for (const [branch, text] of [["feat/x", "Add all of x"], ["feat/y", "Add all of y"]] as const) {
    const args = [branch, "--check", turns.check, "-F", await message(project, text)];
    await project.run(project.main, ...project.script(SCRIPT, ...args));
  }

  assert.deepEqual(await onRemote(project), ["Add all of y", "Add all of x", "change"]);
});

testTurns("a check that cannot be read stops it before the wait", async (turns, project) => {
  await turns.hold();
  for (
    const [check, reason] of [["just 'check", "cannot be read"], ["", "names no command"]] as const
  ) {
    const command = project.script(SCRIPT, "feat/y", "--check", check);
    const said = await project.fails(project.main, ...command);
    assertIncludes(said, `merge-loop: --check ${reason}`);
  }
});
