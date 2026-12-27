import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { join } from "node:path";

import { assertIncludes, assertLacks, type Command, exists, ON_WINDOWS, Project } from "./repos.ts";

const SCRIPT = "skills/implementation-status/implementation_status.ts";
const FILES = {
  code: Array.from({ length: 30 }, (_, line) => `${line}\n`).join(""),
  ".github/workflows/ci.yml": "on: push\n",
};
const CI = { workflowName: "CI", status: "completed", conclusion: "success" };
const RUN_AGAIN = "⏳ run again: the code changed since";
const ONE_MORE_PASS = "⏳ one more pass: the code changed since";
const PASSES = typescript("void 0");

type Fields = Readonly<Record<string, unknown>>;

function test(name: string, fn: (project: Project) => Promise<void>, ignore = false): void {
  Deno.test({
    name,
    ignore,
    fn: async () => {
      await using project = await Project.of(FILES);
      await ghLists(project, []);
      await fn(project);
    },
  });
}

/** Has `gh` list these runs, or fail without any. */
function ghLists(project: Project, runs: readonly Fields[] | null): Promise<void> {
  const code = runs === null
    ? "Deno.exit(1);"
    : `console.log(${JSON.stringify(JSON.stringify(runs))});`;
  return project.standIn("gh", code);
}

/** What the script prints in the worktree of `feat/x`. */
function status(project: Project, ...args: readonly string[]): Promise<string> {
  return project.run(project.work, ...project.script(SCRIPT, ...args));
}

function refused(project: Project, ...args: readonly string[]): Promise<string> {
  return project.fails(project.work, ...project.script(SCRIPT, ...args));
}

/** What the script prints in the repository's first folder. */
function statusInMain(project: Project, ...args: readonly string[]): Promise<string> {
  return project.run(project.main, ...project.script(SCRIPT, ...args));
}

/** What `run` takes after the step to run this code. */
function typescript(code: string): readonly string[] {
  return ["--", Deno.execPath(), "eval", "--no-config", code];
}

/** What the script prints about a command of the checks that fails. */
async function failedChecks(project: Project, command: readonly string[]): Promise<string> {
  const script = project.script(SCRIPT, "run", "checks", ...command);
  const { code, output, errors } = await project.ran(project.work, script);
  assert.equal(code, 1, `${output}\n${errors}`);
  return output;
}

/** Each step's icon and note, in the order of the table. */
async function rows(project: Project): Promise<ReadonlyMap<string, string>> {
  const lines = (await statusInMain(project)).split("\n");
  const shown = lines.filter((line) => /^\|(?!--| {4}\|)/.test(line));
  return new Map(shown.map((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    assert.equal(cells.length, 5, line);
    return [cells[2], `${cells[1]} ${cells[3]}`];
  }));
}

async function row(project: Project, step: string): Promise<string> {
  return (await rows(project)).get(step) ?? "no row";
}

/** Records a plan with every step before the merge done. */
async function build(project: Project): Promise<void> {
  await status(project, "start", "Better x");
  await project.commit(project.work, { new: "x\n" });
  for (const step of ["implement", "checks", "review", "review-standard"]) {
    await status(project, "set", step, "done", `${step} went well`);
  }
}

async function merge(project: Project): Promise<string> {
  await project.git(project.main, "merge", "-q", "--squash", "feat/x");
  return await project.commit(project.main, {}, "Better x");
}

/** Starts a plan on a new branch in the repository's first folder. */
async function startInMain(project: Project, branch: string, title: string): Promise<void> {
  await project.git(project.main, "switch", "-q", "-c", branch);
  await statusInMain(project, "start", title);
}

/** Starts a plan on `feat/x`, and one on `feat/y`. */
async function startTwo(project: Project): Promise<void> {
  await status(project, "start", "Better x");
  await startInMain(project, "feat/y", "Better y");
}

function recordOf(project: Project): string {
  return join(project.main, ".git/implement-status/feat%2Fx.json");
}

function fields(value: unknown): Fields {
  assert(isFields(value), `${JSON.stringify(value)} is no object`);
  return value;
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function saved(project: Project): Promise<Fields> {
  return fields(JSON.parse(await Deno.readTextFile(recordOf(project))));
}

async function save(project: Project, plan: Fields): Promise<void> {
  await Deno.writeTextFile(recordOf(project), JSON.stringify(plan));
}

/** Changes the record to what an older script saves, which leaves out the failure of a step. */
async function dropFailure(project: Project): Promise<void> {
  const plan = await saved(project);
  const steps = fields(plan.steps);
  const { failure, ...checks } = fields(steps.Checks);
  assert.notEqual(failure, undefined);
  await save(project, { ...plan, steps: { ...steps, Checks: checks } });
}

async function setWrittenDaysAgo(project: Project, days: number): Promise<void> {
  const at = new Date(Date.now() - days * 24 * 3600 * 1000);
  await Deno.utime(recordOf(project), at, at);
}

test("nothing recorded shows no table", async (project) => {
  assert.equal(await status(project), "No implementation is recorded in this repository.");
});

test("a new plan waits for every step", async (project) => {
  await status(project, "start", "Better x");

  assert.deepEqual(Object.fromEntries(await rows(project)), {
    Implement: "⏳ not recorded",
    Checks: "⏳ not recorded",
    Review: "⏳ not recorded",
    "Review standard": "⏳ not recorded",
    Merge: "⏳ not merged yet",
    CI: "⏳ after the push",
  });
  assertIncludes(await status(project), "**Better x** (`feat/x`)");
});

test("a change after the checks and reviews asks for them again", async (project) => {
  await build(project);
  const before = await rows(project);
  assert.equal(before.get("Checks"), "✅ checks went well");
  assert.equal(before.get("Review"), "✅ review went well");
  await project.commit(project.work, { new: "y\n" });

  const after = await rows(project);
  assert.equal(after.get("Implement"), "✅ implement went well");
  assert.equal(after.get("Checks"), RUN_AGAIN);
  assert.equal(after.get("Review"), ONE_MORE_PASS);
  assert.equal(after.get("Review standard"), ONE_MORE_PASS);
});

test("the style review's fixes do not ask for the first review again", async (project) => {
  await build(project);
  await project.commit(project.work, { new: "styled\n" });
  await status(project, "set", "review standard", "done", "1 fix");

  const shown = await rows(project);
  assert.equal(shown.get("Review"), "✅ review went well");
  assert.equal(shown.get("Checks"), RUN_AGAIN);
});

test("the docs review's fixes do not ask for the code reviews again", async (project) => {
  await build(project);
  await project.commit(project.work, { "README.md": "clearer\n" });
  await status(project, "set", "review-documentation", "done", "1 fix");

  const shown = await rows(project);
  assert.equal(shown.get("Review"), "✅ review went well");
  assert.equal(shown.get("Review standard"), "✅ review-standard went well");
  assert.equal(shown.get("Review documentation"), "✅ 1 fix");
  const steps = [...shown.keys()];
  assert.equal(steps[steps.indexOf("Review standard") + 1], "Review documentation");
});

test("the fixes of a review that is not done do not ask for an earlier one", async (project) => {
  await build(project);
  await status(project, "set", "review-standard", "waiting", "pass 1 runs");
  await project.commit(project.work, { new: "styled\n" });
  assert.equal(await row(project, "Review"), ONE_MORE_PASS);
  await status(project, "set", "review-standard", "waiting", "pass 1: 1 fix, pass 2 runs");

  const running = await rows(project);
  assert.equal(running.get("Review"), "✅ review went well");
  assert.equal(running.get("Review standard"), "⏳ pass 1: 1 fix, pass 2 runs");

  await status(project, "set", "review-standard", "failed", "stopped with 1 finding left");
  const failed = await rows(project);
  assert.equal(failed.get("Review"), "✅ review went well");
  assert.equal(failed.get("Review standard"), "❌ stopped with 1 finding left");
});

test("a change after the docs review asks for every review again", async (project) => {
  await build(project);
  await status(project, "set", "review-documentation", "done", "nothing to fix");
  await project.commit(project.work, { new: "y\n" });

  const changed = await rows(project);
  for (const step of ["Review", "Review standard", "Review documentation"]) {
    assert.equal(changed.get(step), ONE_MORE_PASS, step);
  }

  await status(project, "set", "review", "done", "nothing new");
  const reviewed = await rows(project);
  assert.equal(reviewed.get("Review"), "✅ nothing new");
  assert.equal(reviewed.get("Review standard"), ONE_MORE_PASS);
});

test("a plan with the old name of a step goes on", async (project) => {
  await build(project);
  const text = await Deno.readTextFile(recordOf(project));
  const old = text.replaceAll('"Review standard"', '"Review style"');
  assert.notEqual(old, text);
  await Deno.writeTextFile(recordOf(project), old);

  const shown = await rows(project);
  assert.equal(shown.get("Review standard"), "✅ review-standard went well");
  assert(!shown.has("Review style"));

  await status(project, "set", "review-style", "done", "again");
  assert.equal(await row(project, "Review standard"), "✅ again");
});

test("main merged in asks for the checks only", async (project) => {
  await build(project);
  await project.commit(project.main, { other: "z\n" });
  await project.git(project.main, "push", "-q");
  assert.equal(await row(project, "Merge"), "⏳ not merged yet; 1 new on main");
  await project.git(project.work, "merge", "-q", "--no-edit", "main");

  const shown = await rows(project);
  assert.equal(shown.get("Checks"), RUN_AGAIN);
  assert.equal(shown.get("Review"), "✅ review went well");
  assert.equal(shown.get("Merge"), "⏳ not merged yet");
});

test("uncommitted files have a row", async (project) => {
  await build(project);
  await Deno.writeTextFile(join(project.work, "left"), "x");

  assert.equal(await row(project, "Commit"), "⏳ 1 uncommitted file");
});

test("a merged plan follows the push and CI, then ends", async (project) => {
  await build(project);
  const merged = await merge(project);
  assertIncludes(await refused(project, "set", "merge", "done"), "--commit");
  await status(project, "set", "merge", "done", "--commit", merged);
  await project.git(project.main, "worktree", "remove", "--force", project.work);
  await project.git(project.main, "branch", "-q", "-D", "feat/x");
  assert.equal(await row(project, "Merge"), "⏳ not pushed yet");
  assert.equal(await row(project, "CI"), "⏳ after the push");

  await project.git(project.main, "push", "-q");
  await ghLists(project, [{ ...CI, status: "in_progress", conclusion: "" }]);
  assert.equal(await row(project, "CI"), "⏳ running");
  await ghLists(project, [{ ...CI, conclusion: "failure" }]);
  assert.equal(await row(project, "CI"), "❌ CI");
  await ghLists(project, null);
  assert.equal(await row(project, "CI"), "⏳ not known: gh gave no answer");
  await ghLists(project, [CI]);
  const shown = await rows(project);
  assert.equal(shown.get("Merge"), `✅ \`${merged.slice(0, 8)}\``);
  assert.equal(shown.get("CI"), "✅ passed");
  assert.equal(shown.get("Checks"), "✅ checks went well");

  await startInMain(project, "feat/y", "Next");
  assertLacks(await statusInMain(project), "Better x");
});

test("a merge that nobody recorded shows", async (project) => {
  await build(project);
  await project.git(project.main, "merge", "-q", "--no-ff", "--no-edit", "feat/x");
  await project.git(project.main, "push", "-q");

  assert.match(await row(project, "Merge"), /^✅/);
});

test("a branch that only took main in is not merged", async (project) => {
  await status(project, "start", "Better x");
  await project.commit(project.main, { other: "z\n" });
  await project.git(project.main, "push", "-q");
  await project.git(project.work, "merge", "-q", "--ff-only", "main");

  assert.equal(await row(project, "Merge"), "⏳ not merged yet");
});

test("a plan that is still built on the newest main is not merged", async (project) => {
  await status(project, "start", "Better x");
  await project.commit(project.main, { other: "z\n" });
  await project.git(project.main, "push", "-q");
  await project.git(project.work, "merge", "-q", "--ff-only", "main");
  await status(project, "set", "implement", "waiting", "0 of 2 points");

  assert.equal(await row(project, "Merge"), "⏳ not merged yet");
});

test("every plan under way has its table", async (project) => {
  await startTwo(project);

  const shown = await status(project);
  assertIncludes(shown, "**Better x** (`feat/x`)");
  assertIncludes(shown, "**Better y** (`feat/y`)");
});

test("show without a branch is the script without arguments", async (project) => {
  assert.equal(await status(project, "show"), await status(project));
  await startTwo(project);

  const shown = await status(project, "show");
  assert.equal(shown, await status(project));
  assertIncludes(shown, "**Better x**");
  assertIncludes(shown, "**Better y**");
});

test("show leaves out the plans of other branches and counts them", async (project) => {
  await startTwo(project);

  const one = await status(project, "show", "feat/x");
  assertIncludes(one, "**Better x**");
  assertLacks(one, "Better y");
  const last = one.split("\n").slice(-2);
  assert.deepEqual(last, ["", "1 other plan: `/implementation-status all`"]);

  await startInMain(project, "feat/z", "Better z");
  const two = await status(project, "show", "feat/x");
  assert.equal(two.split("\n").at(-1), "2 other plans: `/implementation-status all`");
});

test("show takes several branches in their order", async (project) => {
  await startTwo(project);

  const shown = await status(project, "show", "feat/y", "feat/x", "feat/y");
  const titles = shown.split("\n").filter((line) => line.startsWith("**"));
  assert.deepEqual(titles, ["**Better y** (`feat/y`)", "**Better x** (`feat/x`)"]);
  assertLacks(shown, "other plan");
});

test("show names a branch without a plan", async (project) => {
  await startTwo(project);

  const shown = await status(project, "show", "feat/gone", "feat/x");
  assert.equal(shown.split("\n")[0], "No plan is recorded for `feat/gone`.");
  assertIncludes(shown, "**Better x**");
  assertIncludes(shown, "1 other plan");
});

test("show does not count a plan that ended", async (project) => {
  await startTwo(project);
  await project.git(project.main, "switch", "-q", "main");
  await project.git(project.main, "branch", "-q", "-D", "feat/y");

  assertLacks(await status(project, "show", "feat/x"), "other plan");
  const shown = await status(project, "show", "feat/y");
  assertIncludes(shown, "**Better y**");
  assertIncludes(shown, "the branch is gone");
  assertIncludes(shown, "1 other plan");
});

test("a plan that ended is not counted when gh gives no answer", async (project) => {
  await build(project);
  await status(project, "set", "merge", "done", "--commit", await merge(project));
  await project.git(project.main, "push", "-q");
  await ghLists(project, [CI]);
  await startInMain(project, "feat/y", "Better y");
  assertLacks(await status(project, "show", "feat/y"), "other plan");

  await ghLists(project, null);
  assertLacks(await status(project, "show", "feat/y"), "other plan");
});

test("the count comes after what the copy of the standards says", async (project) => {
  await startTwo(project);
  const said = 'console.log("a newer version waits");\n';
  await project.commit(project.work, { "docs/standards/update.ts": said });

  const last = (await status(project, "show", "feat/x")).split("\n").slice(-3);
  const count = "1 other plan: `/implementation-status all`";
  assert.deepEqual(last, ["a newer version waits", "", count]);
});

test("a remote without an answer is named before the count", async (project) => {
  await startTwo(project);
  const gone = join(project.path, "gone.git");
  await project.git(project.main, "remote", "set-url", "origin", gone);

  const last = (await status(project, "show", "feat/x")).split("\n").slice(-3);
  assert.match(last[0], /^The remote gave no answer/);
  assertIncludes(last[2], "1 other plan");
  assertIncludes(await status(project), "The remote gave no answer");
});

test("a step of its own and one that does not apply", async (project) => {
  await build(project);
  await status(project, "set", "Trial in the app", "failed", "no | window\nshown");
  await status(project, "set", "review-standard", "skip");

  const shown = await status(project);
  assertIncludes(shown, "| ❌ | Trial in the app | no \\| window shown");
  assertLacks(shown, "Review standard");
});

test("a skipped style review vouches for nothing", async (project) => {
  await build(project);
  await project.commit(project.work, { new: "y\n" });
  await status(project, "set", "review-standard", "skip");

  assert.equal(await row(project, "Review"), ONE_MORE_PASS);
});

test("the main branch holds no plan", async (project) => {
  const script = project.script(SCRIPT, "start", "x");
  assertIncludes(await project.fails(project.main, ...script), "--branch");
});

test("a run records what the command said", async (project) => {
  await status(project, "start", "Better x");
  await project.commit(project.work, { new: "x\n" });
  const said = await failedChecks(project, typescript('console.log("no good"); Deno.exit(3);'));
  assertIncludes(said, "failed, exit code 3");
  // The line of the command has the text too.
  assert(said.split("\n").includes("no good"), said);
  assert.match(await row(project, "Checks"), /^❌/);

  await project.commit(project.work, { new: "y\n" });
  assert.equal(await row(project, "Checks"), RUN_AGAIN);
  assertIncludes(await status(project, "run", "checks", ...PASSES), "passed in");
  assert.match(await row(project, "Checks"), /^✅/);
});

test("a command that passes does not hide one that failed", async (project) => {
  await status(project, "start", "Better x");
  const flag = join(project.path, "flag");
  const flaky = typescript(`Deno.statSync(${JSON.stringify(flag)});`);
  await failedChecks(project, flaky);
  await status(project, "run", "checks", ...PASSES);
  assert.match(await row(project, "Checks"), /^❌/);

  await Deno.writeTextFile(flag, "");
  await status(project, "run", "checks", ...flaky);
  assert.equal(await row(project, "Checks"), "✅ 2 commands passed");
});

test("checks said to run keep the results they have", async (project) => {
  await status(project, "start", "Better x");
  await failedChecks(project, typescript("Deno.exit(1);"));
  await status(project, "set", "checks", "waiting", "the tests run");
  assert.equal(await row(project, "Checks"), "⏳ the tests run");

  await status(project, "run", "checks", ...PASSES);
  assert.match(await row(project, "Checks"), /^❌/);

  await project.commit(project.work, { new: "x\n" });
  await status(project, "set", "checks", "waiting", "the tests run");
  await status(project, "run", "checks", ...PASSES);
  assert.match(await row(project, "Checks"), /^✅/, "the failure was on older code");
});

test("a failure set by hand outlives other commands", async (project) => {
  await status(project, "start", "Better x");
  await status(project, "set", "checks", "failed", "no window");
  await status(project, "run", "checks", ...PASSES);
  assert.equal(await row(project, "Checks"), "❌ no window");
  await status(project, "set", "checks", "waiting", "the tests run");
  await failedChecks(project, typescript("Deno.exit(1);"));
  assert.match(await row(project, "Checks"), /^❌ no window; `.*` failed$/);
  await status(project, "run", "checks", ...typescript("Deno.exit(0);"));
  assert.match(await row(project, "Checks"), /^❌ no window; /);

  await project.commit(project.work, { new: "x\n" });
  await status(project, "run", "checks", ...PASSES);
  assert.match(await row(project, "Checks"), /^✅/, "the failure was on older code");
});

test("a failure set by hand outlives a step said to run", async (project) => {
  await status(project, "start", "Better x");
  await status(project, "set", "checks", "failed", "no window");
  await status(project, "set", "checks", "waiting", "the tests run");
  await status(project, "run", "checks", ...PASSES);
  assert.equal(await row(project, "Checks"), "❌ no window");

  await status(project, "set", "checks", "done", "the window shows");
  await status(project, "run", "checks", ...PASSES);
  assert.match(await row(project, "Checks"), /^✅/);
});

test("a failure that an older script saved outlives other commands", async (project) => {
  await status(project, "start", "Better x");
  await status(project, "set", "checks", "failed", "no window");
  await dropFailure(project);

  await status(project, "run", "checks", ...PASSES);
  assert.equal(await row(project, "Checks"), "❌ no window");

  // An older script drops the failure when it saves the plan, also beside a command.
  await dropFailure(project);
  await status(project, "run", "checks", ...typescript("console.log();"));
  assert.equal(await row(project, "Checks"), "❌ no window");
});

test("a run needs committed code", async (project) => {
  await status(project, "start", "Better x");
  await Deno.writeTextFile(join(project.work, "left"), "x");

  assertIncludes(await refused(project, "run", "checks", ...PASSES), "commit first");
});

test("a run that ignores a hangup goes on after one", async (project) => {
  await status(project, "start", "Better x");
  // The script is the parent of the command.
  const hangup = 'Deno.kill(Deno.ppid, "SIGHUP"); await new Promise((go) => setTimeout(go, 1000));';
  const script = project.script(SCRIPT, "run", "checks", ...typescript(hangup));
  const ignoring: Command = ["sh", "-c", `trap "" HUP; exec "$@"`, "sh", ...script];

  assertIncludes(await project.run(project.work, ...ignoring), "passed in");
  assert.match(await row(project, "Checks"), /^✅/);
}, ON_WINDOWS);

test("a plan that an older script saved is read", async (project) => {
  const tip = await project.commit(project.work, { new: "x\n" });
  const step = { state: "done", note: "went well", commit: tip };
  await Deno.mkdir(join(recordOf(project), ".."));
  await save(project, {
    title: "Better x",
    branch: "feat/x",
    start: await project.git(project.main, "rev-parse", "HEAD"),
    changed: "2026-01-01T00:00:00+00:00",
    steps: { Implement: step, Checks: { ...step, runs: { "just check": true } } },
  });

  assert.equal(await row(project, "Checks"), "✅ went well");
  await status(project, "run", "checks", ...PASSES);
  assert.equal(await row(project, "Checks"), "✅ 2 commands passed");
});

test("an older script can read what is saved", async (project) => {
  await status(project, "start", "Better x");
  await status(project, "set", "implement", "done", "all");
  await status(project, "run", "checks", ...PASSES);
  const plan = await saved(project);
  const steps = fields(plan.steps);

  assert(!("ended" in plan));
  // It takes a step without `runs` for one that was set by hand.
  const byHand = Object.keys(fields(steps.Implement)).sort();
  assert.deepEqual(byHand, ["commit", "note", "state"]);
  const withRuns = Object.keys(fields(steps.Checks)).sort();
  assert.deepEqual(withRuns, ["commit", "note", "passed", "runs", "state"]);
});

test("a record that cannot be read is named", async (project) => {
  await status(project, "start", "Better x");
  await status(project, "run", "checks", ...PASSES);
  const plan = await saved(project);
  const checks = fields(fields(plan.steps).Checks);
  const damagedChecks = [
    { runs: ["x"] },
    { runs: { x: "yes" } },
    { passed: { x: 1 } },
    { limited: 1 },
    { failure: 1 },
  ];
  const damaged = [
    { title: "Better x" },
    { ...plan, steps: null },
    { ...plan, steps: [1] },
    { ...plan, ended: "no" },
    ...damagedChecks.map((change) => ({ ...plan, steps: { Checks: { ...checks, ...change } } })),
  ];
  for (const text of ["{", ...damaged.map((one) => JSON.stringify(one))]) {
    await Deno.writeTextFile(recordOf(project), text);
    assertIncludes(await refused(project), "feat%2Fx.json holds no plan");
    await refused(project, "set", "review", "done");
    assert.equal(await Deno.readTextFile(recordOf(project)), text);
  }

  await Deno.writeFile(recordOf(project), new Uint8Array([0xff]));
  assertIncludes(await refused(project), "feat%2Fx.json holds no plan");
});

test("a new plan clears those that ended long ago", async (project) => {
  await status(project, "start", "Better x");
  const plan = await saved(project);
  const log = join(recordOf(project), "../feat%2Fx.checks.log");
  await Deno.writeTextFile(log, "");
  await project.git(project.main, "switch", "-q", "-c", "feat/y");

  const isKept = async (days: number, ended: boolean): Promise<boolean> => {
    await save(project, { ...plan, ended });
    await setWrittenDaysAgo(project, days);
    await statusInMain(project, "start", "Next");
    assert.equal(exists(recordOf(project)), exists(log));
    return exists(log);
  };

  assert(await isKept(29, true));
  assert(await isKept(99, false));
  assert(!await isKept(31, true));
});

test("a plan that another process reads is cleared after it", async (project) => {
  await status(project, "start", "Better x");
  await save(project, { ...await saved(project), ended: true });
  await setWrittenDaysAgo(project, 31);
  await project.git(project.main, "switch", "-q", "-c", "feat/y");

  const close = openUndeletable(recordOf(project));
  const timer = setTimeout(close, 2000);
  try {
    assert.throws(() => Deno.removeSync(recordOf(project)));
    await statusInMain(project, "start", "Next");
  } finally {
    clearTimeout(timer);
    close();
  }
  assert(!exists(recordOf(project)));
}, !ON_WINDOWS);

/**
 * Opens the file as most programs do on Windows, which then deletes it for nobody. Deno opens a
 * file so that others can delete it. Returns what closes the file, once.
 */
function openUndeletable(path: string): () => void {
  const kernel = Deno.dlopen("kernel32.dll", {
    CreateFileW: {
      parameters: ["buffer", "u32", "u32", "pointer", "u32", "u32", "pointer"],
      result: "pointer",
    },
    CloseHandle: { parameters: ["pointer"], result: "i32" },
  });
  const [genericRead, shareRead, openExisting] = [0x80000000, 1, 3];
  const name = Buffer.from(`${path}\0`, "utf16le");
  const { CreateFileW, CloseHandle } = kernel.symbols;
  const file = CreateFileW(name, genericRead, shareRead, null, openExisting, 0, null);
  let isOpen = true;
  return () => {
    if (!isOpen) return;
    isOpen = false;
    CloseHandle(file);
    kernel.close();
  };
}

test("a plan that an older script deletes meanwhile stops no start", async (project) => {
  await status(project, "start", "Better x");
  await save(project, { ...await saved(project), ended: true });
  await project.git(project.main, "switch", "-q", "-c", "feat/y");
  // The record goes between the look at the plan and the look at the file's time.
  await Deno.writeTextFile(
    join(project.tools, "stand_in.ts"),
    `const stat = Deno.stat;
Object.defineProperty(Deno, "stat", { value: async (path: string) => {
  if (path.endsWith("feat%2Fx.json")) await Deno.remove(path);
  return stat(path);
} });
`,
    { append: true },
  );
  await statusInMain(project, "start", "Next");

  assert(!exists(recordOf(project)));
  assertIncludes(await statusInMain(project, "show", "feat/y"), "**Next**");
});

test("a plan is kept from its end on", async (project) => {
  await build(project);
  await project.git(project.main, "merge", "-q", "--no-ff", "--no-edit", "feat/x");
  await project.git(project.main, "push", "-q");
  await ghLists(project, [CI]);
  await setWrittenDaysAgo(project, 31);
  await status(project, "show", "feat/x");

  await startInMain(project, "feat/y", "Next");
  assertIncludes(await status(project, "show", "feat/x"), "**Better x**");
});

test("commands at the same time lose no step", async (project) => {
  await status(project, "start", "Better x");
  const steps = Array.from({ length: 8 }, (_, number) => `Step ${number}`);
  await Promise.all(steps.map((step) => status(project, "set", step, "done")));
  const missing = async (wanted: readonly string[]): Promise<string[]> => {
    const shown = await rows(project);
    return wanted.filter((step) => !shown.has(step));
  };
  assert.deepEqual(await missing(steps), []);

  const runs = Array.from({ length: 8 }, (_, number) => `Run ${number}`);
  await Promise.all(runs.map((step) => status(project, "run", step, ...PASSES)));
  assert.deepEqual(await missing([...steps, ...runs]), []);
});

test("the last plan that ended stays the last", async (project) => {
  await startTwo(project);
  await project.git(project.main, "switch", "-q", "main");
  await project.git(project.main, "worktree", "remove", "--force", project.work);
  await project.git(project.main, "branch", "-q", "-D", "feat/x", "feat/y");

  for (let time = 0; time < 3; time++) {
    assertIncludes(await statusInMain(project), "**Better y**");
  }
});

test("show keeps what is recorded while it asks for CI", async (project) => {
  await build(project);
  await status(project, "set", "merge", "done", "--commit", await merge(project));
  await project.git(project.main, "push", "-q");
  const [program, ...args] = project.script(SCRIPT, "set", "trial", "done", "went well");
  const options = JSON.stringify({ args, cwd: project.work });
  await project.standIn(
    "gh",
    `const options = { ...${options}, signal: AbortSignal.timeout(60_000) };
const { success } = await new Deno.Command(${JSON.stringify(program)}, options).output();
if (!success) Deno.exit(1);
console.log(${JSON.stringify(JSON.stringify([CI]))});
`,
  );
  await status(project, "show", "feat/x");

  await ghLists(project, [CI]);
  assert.equal(await row(project, "trial"), "✅ went well");
  assert.equal((await saved(project)).ended, true);
});

test("a change that git cannot compare needs a new review", async (project) => {
  await project.git(project.work, "checkout", "-q", "--orphan", "feat/apart");
  await project.commit(project.work, { code: "apart\n" });
  await status(project, "start", "Apart");
  await status(project, "set", "review", "done", "nothing found");
  assert.equal(await row(project, "Review"), "✅ nothing found");

  await project.commit(project.work, { code: "changed\n" });

  assert.equal(await row(project, "Review"), ONE_MORE_PASS);
});

test("a merge that git cannot read does not end the plan", async (project) => {
  await status(project, "start", "Better x");
  await status(project, "set", "merge", "done", "--commit", "HEAD");
  const plan = await saved(project);
  const steps = fields(plan.steps);
  const merge = { ...fields(steps.Merge), commit: "0".repeat(40) };
  await save(project, { ...plan, steps: { ...steps, Merge: merge } });

  assert.equal(await row(project, "CI"), "⏳ not known: git cannot read 00000000");
  assert(!(await saved(project)).ended);
});
