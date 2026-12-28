/**
 * Brings the default branch into a finished branch, runs the checks, and merges with `merge.ts`. It
 * starts again when the default branch moved meanwhile.
 *
 *     deno run -A --no-config merge_loop.ts <branch> [-F <message file, or - for the input>]
 *                                           [--check "just check"] [--accept <review>]
 *
 * `--check` is the command that runs every check. Repeat it if they take several commands. A command
 * that `implementation_status.ts run` recorded as passed on the same files does not run again.
 *
 * Fewer checks run if only this changed since a command passed:
 *
 * - The default branch: `just check-merge`, and `just test-crate <crate>` for each crate the branch
 *   changes.
 * - Markdown files of the branch: `just check`.
 * - Both: all of these.
 *
 * The command itself runs again instead if other files of the branch changed, if the docs changed and
 * it is `just check`, or if the project lacks the recipes that would replace it. Before version 2.38
 * of git, it also runs again if the default branch moved. After a failure in any step other than a
 * review, every command runs again. If `set checks done` recorded the checks on the same files, no
 * command runs.
 *
 * It merges nothing when the branch conflicts with the default one, when a check fails, when another
 * step of the plan is not done, or when the default branch still moves in the last round.
 *
 * `--accept <review>` merges with a review that is recorded as failed, because the user accepts the
 * findings in its note. The review is `review`, `review-standard` or `review-documentation`. It then
 * counts as done. If the code changes, it must run again, like any other review. Every other step
 * must still be done. To accept several reviews, repeat `--accept`.
 *
 * The checks run in the branch's worktree, and `/implementation-status` shows them.
 *
 * One merge runs at a time in a repository, all its worktrees included: another one waits for its
 * end.
 *
 * It needs every permission, because Deno does not limit the programs that it starts, such as
 * git, just and cargo.
 */

import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  accept,
  folder as recordsFolder,
  noteChecks,
  type Plan,
  planOf,
  REVIEWS,
  type RunOptions,
  runStep,
  sameTree,
  shellLine,
  type Step,
  STEPS,
  unfinished,
} from "../implementation-status/implementation_status.ts";
import { find as findScope, packages } from "../review/scope.ts";
import {
  ask,
  type Branch,
  type Commit,
  commitOf,
  firstWorktree,
  holds,
  local,
  lock,
  mainBranch,
  messageOf,
  need,
  Stop,
  uncommitted,
  worktrees,
} from "../shared/commands.ts";
import { merge, messageFor, ready, warnIfGone } from "./merge.ts";
import { moveWithSubmodules } from "./prepare.ts";
import { onSignals } from "../shared/signals.ts";

const ACCEPTABLE: readonly string[] = REVIEWS.map((name) =>
  name.toLowerCase().replaceAll(" ", "-")
);
const USAGE = `usage: merge_loop.ts <branch> [-F <file>] [--check <command>] [--accept <review>]
                     [--rounds N] [--look SECONDS]

Checks a branch and merges it, and starts again when the default branch moved meanwhile.

  -F, --file <file>    the file with the commit message, or - for standard input
  --check <command>    a command to run before the merge (default: "just check"). Repeat it for
                       several. One that already passed on the same files does not run again
  --accept <review>    a failed review whose open findings the user accepted. Repeat it for several:
                       ${ACCEPTABLE.join(", ")}
  --rounds N           how often to start (default: 5)
  --look SECONDS       seconds between two looks at the default branch (default: 60)`;
/** The steps that the merge itself brings. */
const LATER: ReadonlySet<string> = new Set(["Checks", "Merge", "CI"]);
const TURN_SECONDS = 1;

// The recipes of `just` that the script runs by itself.
const CHECK = "check";
const CHECK_MERGE = "check-merge";
const TEST_CRATE = "test-crate";
const JUST_CHECK = `just ${CHECK}`;
/** For git, every file but the documentation. */
const CODE: readonly string[] = [":(top)", ":(top,exclude,icase)*.md"];

interface Checks {
  /** The commands that run all of them, one line each. */
  readonly every: readonly string[];
  /** How often to start. */
  readonly rounds: number;
  /** The seconds between two looks at the default branch. */
  readonly look: number;
}

class Ended extends Error {
  constructor(readonly exitCode: number) {
    super("ended by a signal");
  }
}

const NO_CHECK = "--check names no command";

/** Ends the check that runs, if one does. The listener of the signals needs it. */
let runningCheck: AbortController | null = null;

/** Merges with the `accepted` reviews as they are. */
async function mergeLoop(
  branch: Branch,
  file: string | null,
  checks: Checks,
  accepted: readonly string[],
): Promise<string> {
  await need(["git", "fetch", "-q", "origin"]);
  const main = await mainBranch();
  if (!main.startsWith("origin/")) throw new Stop("origin has no default branch");
  const every = [...new Set(checks.every.map((line) => shellLine(checkWords(line))))];
  if (every.includes("")) throw new Stop(NO_CHECK);
  // Stop before the wait for what can already be checked. The turn checks all of it again.
  await worktreeOf(branch, main);
  const text = await messageFor(branch, main, file);
  for (const step of accepted) await accept(branch, step, main);
  await stopUnlessRecorded(branch);
  // The merge that runs may remove the caller's folder.
  Deno.chdir(await firstWorktree());
  const turn = await takeTurn(branch);
  try {
    await need(["git", "fetch", "-q", "origin"]);
    return await checkAndMerge(branch, main, file === null ? null : text, { ...checks, every });
  } finally {
    turn.close();
  }
}

/** Where the checks run. Stops when they cannot. */
async function worktreeOf(branch: Branch, main: string): Promise<string> {
  if (await commitOf(`refs/heads/${branch}`) === null || branch === local(main)) {
    throw new Stop(`there is no branch ${branch} to merge`);
  }
  const folder = (await worktrees()).get(branch);
  if (folder === undefined) {
    throw new Stop(`${branch} is checked out nowhere: the checks need its worktree`);
  }
  await planOf(branch);
  const files = await uncommitted(folder);
  if (files.length > 0) throw new Stop(`${branch} has uncommitted files:\n${files.join("\n")}`);
  return folder;
}

/**
 * Stops when a step besides the checks was never recorded as done.
 *
 * Whether the code changed since then is checked later, once the default branch is merged into it.
 */
async function stopUnlessRecorded(branch: Branch): Promise<void> {
  const { steps } = await planOf(branch);
  const left = [...new Set<string>([...STEPS, ...steps.keys()])]
    .filter((name) => !LATER.has(name))
    .map((name) => ({ name, state: steps.get(name)?.state ?? "not recorded" }))
    .filter(({ state }) => state !== "done" && state !== "skip")
    .map(({ name, state }) => `${name}: ${state}`);
  stopIfLeft(left);
}

/** Stops when a step besides the checks is not done. */
async function stopUnlessDone(branch: Branch): Promise<void> {
  const left = await unfinished(await planOf(branch));
  stopIfLeft(left.filter((one) => !one.startsWith("Checks:")));
}

function stopIfLeft(left: readonly string[]): void {
  if (left.length > 0) throw new Stop(`not every step is done:\n${left.join("\n")}`);
}

/** Without a `text`, the message is the branch's own, as it is when its checks start. */
async function checkAndMerge(
  branch: Branch,
  main: string,
  text: string | null,
  checks: Checks,
): Promise<string> {
  for (let round = 1; round <= checks.rounds; round++) {
    Deno.chdir(await worktreeOf(branch, main));
    const message = text ?? await messageFor(branch, main, null);
    console.log(
      `Round ${round}: ${main} is at ${await need(["git", "rev-parse", "--short", main])}`,
    );
    // Git leaves the submodules at their old commits, which `ready` would take for a change.
    await moveWithSubmodules(Deno.cwd(), () => bringIn(branch, main));
    await ready(branch, main, { allowUnfinished: true });
    await stopUnlessDone(branch);
    if (await check(branch, main, checks) && !await moved(main)) {
      try {
        return await merge(branch, () => Promise.resolve(message), { allowUnfinished: false });
      } catch (error) {
        // The default branch may have moved just before the push.
        if (!(error instanceof Stop) || !await moved(main)) throw error;
      }
    }
    console.log(`${main} moved`);
  }
  throw new Stop(`${main} moved in each of the ${checks.rounds} rounds: nothing was merged`);
}

/**
 * Whether the default branch has commits that the branch lacks, as of the last fetch that worked. If
 * the remote does not answer now, the push still fails when the branch is behind.
 */
async function moved(main: string): Promise<boolean> {
  await ask(["git", "fetch", "-q", "origin"]);
  return !await holds("HEAD", main);
}

async function bringIn(branch: Branch, main: string): Promise<void> {
  try {
    await need(["git", "merge", "-q", "--no-edit", main]);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    const files = await ask(["git", "diff", "--name-only", "--diff-filter=U"]);
    // This command fails if git had not begun the merge.
    await ask(["git", "merge", "--abort"]);
    if (files === null || files === "") throw error;
    throw new Stop(
      `${main} conflicts with ${branch}: run \`worktree.ts update ${branch}\`, resolve the conflict, ` +
        `commit, then run this again\n${files}`,
      { cause: error },
    );
  }
}

// The turns

/**
 * Waits until no other merge runs in the repository. The next ones wait until the file it returns is
 * closed.
 *
 * The system frees the lock when the process ends, however it ends. The files themselves stay.
 */
async function takeTurn(branch: Branch): Promise<Deno.FsFile> {
  const folder = await recordsFolder();
  // Windows lets nobody read the locked file, so the holder's name is in another one.
  const holderFile = join(folder, "merge.holder");
  let said = "";
  while (true) {
    // Without a lock, the push still refuses what another merge overtook.
    const file = await lock(join(folder, "merge.lock"), "Merging without a turn");
    if (file !== null) {
      // At once, because until then another merge reads the name of the holder before this one.
      Deno.writeTextFileSync(holderFile, `${branch}, process ${Deno.pid}`);
      return file;
    }
    const holder = await nameIn(holderFile);
    // Empty for the moment while the name is written.
    if (holder !== "" && holder !== said) {
      console.log(`Waiting for the merge of ${holder}`);
      said = holder;
    }
    await new Promise((resolve) => setTimeout(resolve, TURN_SECONDS * 1000));
  }
}

/** The name in the file, or nothing if it cannot be read now. */
async function nameIn(path: string): Promise<string> {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return "";
  }
}

// The checks

/** Runs the checks that the branch still needs. False when the default branch moved first. */
async function check(branch: Branch, main: string, checks: Checks): Promise<boolean> {
  const start = await need(["git", "rev-parse", "HEAD"]);
  const known = await recipes();
  const { commands, note } = await checksLeft(await planOf(branch), main, checks.every, known);
  for (const { line, isShort } of commands) {
    console.log(`Running ${line}`);
    // If fewer checks can follow this one, do not stop it when the default branch moves. If each
    // move restarted it, it might never finish.
    const isToTheEnd = known.canShorten && !isShort;
    const code = await runCheck(branch, line, {
      watch: { giveUp: async () => !isToTheEnd && await moved(main), every: checks.look },
      // After a failure, every command runs, so the last one to pass ends the failure.
      coversAll: line === checks.every.at(-1),
    });
    if (code === null) return false;
    if (code !== 0) throw new Stop(`\`${line}\` failed: fix it, commit, and run this again`);
    // The next command must not pass on other files than this one did.
    if (!await sameTree(start, "HEAD")) stopIfLeft(["Checks: run again: the code changed since"]);
  }
  if (note !== null) await noteChecks(branch, note);
  return true;
}

/** Runs one check so that a signal ends it: it is in a session of its own. */
async function runCheck(
  branch: Branch,
  line: string,
  options: Omit<RunOptions, "signal">,
): Promise<number | null> {
  const [program, ...args] = checkWords(line);
  if (program === undefined) throw new Stop(NO_CHECK);
  const running = new AbortController();
  runningCheck = running;
  try {
    const { signal } = running;
    const code = await runStep(branch, "checks", [program, ...args], { ...options, signal });
    // The signal may come after the check's own end, while its result is recorded.
    signal.throwIfAborted();
    return code;
  } finally {
    runningCheck = null;
  }
}

/** What changed since a command passed. */
interface Changed {
  readonly docs: boolean;
  readonly main: boolean;
}

/**
 * What changed since the command last passed. `null` if the code changed too, if the command never
 * passed, or if git cannot tell.
 */
async function changedSince(plan: Plan, main: string, line: string): Promise<Changed | null> {
  const found: Changed[] = [];
  // In any step, because the slow tests have a step of their own.
  for (const { ran } of plan.steps.values()) {
    const commit = ran?.passed.get(line);
    const changed = commit === undefined ? null : await changedAfter(commit, main);
    if (changed !== null) found.push(changed);
  }
  const count = ({ docs, main }: Changed): number => Number(docs) + Number(main);
  return found.sort((one, other) => count(one) - count(other))[0] ?? null;
}

/**
 * What changed between the commit and HEAD. `null` if the branch changed more than its docs, or if
 * git cannot tell.
 */
async function changedAfter(commit: Commit, main: string): Promise<Changed | null> {
  if (await sameTree(commit, "HEAD")) return { docs: false, main: false };
  const isBehind = !await holds(commit, main);
  // The files of the commit with the default branch merged into it. Before version 2.38, git cannot
  // tell, and the command runs again.
  const files = isBehind ? await ask(["git", "merge-tree", "--write-tree", commit, main]) : commit;
  if (files === null) return null;
  if (await sameTree(files, "HEAD")) return { docs: false, main: isBehind };
  const diff = ["git", "diff", "--quiet", "--no-ext-diff", "--ignore-submodules=none"] as const;
  const isSameCode = await ask([...diff, files, "HEAD", "--", ...CODE]) !== null;
  return isSameCode ? { docs: true, main: isBehind } : null;
}

interface CheckCommand {
  readonly line: string;
  /** Whether it is one of the shorter checks for a default branch that moved. */
  readonly isShort: boolean;
}

interface Left {
  readonly commands: readonly CheckCommand[];
  /** Says why these are enough, or `null` when every check passes on this very code. */
  readonly note: string | null;
}

/** The commands to run. */
async function checksLeft(
  plan: Plan,
  main: string,
  every: readonly string[],
  { canCheckDocs, canShorten }: Recipes,
): Promise<Left> {
  const step = plan.steps.get("Checks");
  const isRecorded = step?.state === "done" && await sameTree(step.commit, "HEAD");
  // A step set by hand holds a failure that is known.
  if (isRecorded && step.ran === null) return { commands: [], note: null };
  const failed = await failedOnThisCode(step, every);
  const all: Left = { commands: [...every, ...failed].map(inWhole), note: null };
  if (step?.state === "failed" || (step?.failure ?? null) !== null || failed.length > 0) return all;

  const whole: string[] = [];
  const earlier = new Map<string, Changed>();
  for (const line of every) {
    const changed = await changedSince(plan, main, line);
    const canCheckDocsInstead = canCheckDocs && line !== JUST_CHECK;
    if (
      changed === null || (changed.docs && !canCheckDocsInstead) || (changed.main && !canShorten)
    ) {
      whole.push(line);
    } else if (changed.docs || changed.main) earlier.set(line, changed);
  }
  const isBehind = [...earlier.values()].some((changed) => changed.main);

  const instead: string[] = [];
  if ([...earlier.values()].some(({ docs }) => docs) && !whole.some(runsCheck)) {
    const changed = await changedSince(plan, main, JUST_CHECK);
    // `just check` passed on these docs, so the shorter checks are enough for it too.
    if (isBehind && changed?.main && !changed.docs) earlier.set(JUST_CHECK, changed);
    else instead.push(JUST_CHECK);
  }
  let crates: string[] = [];
  if (isBehind) {
    instead.push(`just ${CHECK_MERGE}`);
    const found = await cratesToTest();
    if (found === null) return all;
    crates = found;
  }
  const commands: CheckCommand[] = [];
  for (const line of [...instead, ...crates.map((crate) => `just ${TEST_CRATE} ${crate}`)]) {
    // The note names it as passed now.
    earlier.delete(line);
    const changed = await changedSince(plan, main, line);
    const hasPassed = changed !== null && !changed.docs && !changed.main;
    if (!hasPassed && !whole.includes(line)) {
      commands.push({ line, isShort: line !== JUST_CHECK });
    }
  }
  commands.push(...whole.map(inWhole));
  if (commands.length === 0 && !isRecorded) return all;
  if (earlier.size === 0) return { commands, note: null };

  const tests = crates.length > 0 ? ` and the tests of ${crates.join(", ")}` : "";
  const passed = `${quoted([...new Set([...instead, ...whole])])}${tests} passed`;
  return { commands, note: [passed, ...earlierNotes(earlier, main)].join("; ") };
}

function inWhole(line: string): CheckCommand {
  return { line, isShort: false };
}

/** For each reason, the commands that passed before. */
function earlierNotes(earlier: ReadonlyMap<string, Changed>, main: string): string[] {
  const linesOf = new Map<string, string[]>();
  for (const [line, changed] of earlier) {
    const reasons = [
      ...(changed.main ? [`on an earlier ${main}`] : []),
      ...(changed.docs ? ["before the docs changed"] : []),
    ];
    const when = reasons.join(" and ");
    linesOf.set(when, [...linesOf.get(when) ?? [], line]);
  }
  return [...linesOf].map(([when, lines]) => `${quoted(lines)} did ${when}`);
}

function quoted(lines: readonly string[]): string {
  return lines.map((line) => `\`${line}\``).join(", ");
}

/** Whether the command runs `just check`, alone or before other recipes. */
function runsCheck(line: string): boolean {
  const [program, recipe] = checkWords(line);
  return program === "just" && recipe === CHECK;
}

/** What failed on this very code stays recorded until it passes. */
async function failedOnThisCode(
  step: Step | undefined,
  every: readonly string[],
): Promise<string[]> {
  const ran = step?.ran ?? null;
  if (step === undefined || ran === null || !await sameTree(step.commit, "HEAD")) return [];
  return [...ran.runs].flatMap(([line, passed]) => passed || every.includes(line) ? [] : [line]);
}

/** The crates that the branch changes. `null` when that is not known. */
async function cratesToTest(): Promise<string[] | null> {
  const changed = await findScope(undefined);
  if (changed.unread.length > 0) return null;
  if (changed.crates.length === 0) return [];
  const said = await ask(["cargo", "metadata", "--no-deps", "--format-version", "1"]);
  if (said === null) return null;
  // A crate outside the workspace, such as a fuzz crate, is in no `cargo test` of it.
  const members = new Set(packages(said).map(({ name }) => name));
  return changed.crates.map(({ name }) => name).filter((name) => members.has(name));
}

/** What the project's recipes allow. */
interface Recipes {
  /** `just check` can stand for another check after a change to the docs. */
  readonly canCheckDocs: boolean;
  /** Fewer checks are enough when the default branch moved. */
  readonly canShorten: boolean;
}

/** If `just` does not answer, every check runs, as without the recipes. */
async function recipes(): Promise<Recipes> {
  const found = new Set((await ask(["just", "--summary"]) ?? "").split(/\s+/));
  return {
    canCheckDocs: found.has(CHECK),
    canShorten: found.has(CHECK_MERGE) && found.has(TEST_CRATE),
  };
}

// The arguments

/** The words of the check. Throws a `Stop` if the line cannot be read. */
function checkWords(line: string): string[] {
  try {
    return shellWords(line);
  } catch (error) {
    throw new Stop(`--check cannot be read: ${messageOf(error)}`, { cause: error });
  }
}

/** The arguments that a POSIX shell reads in the line, without its operators and variables. */
export function shellWords(line: string): string[] {
  const words: string[] = [];
  // `null` between two words, because a pair of quotes alone is an empty word.
  let word: string | null = null;
  let quote: "" | "'" | '"' = "";
  for (let at = 0; at < line.length; at++) {
    const char = line.charAt(at);
    if (char === "\\" && quote !== "'") {
      at += 1;
      if (at === line.length) throw new Error("No escaped character");
      // Between double quotes, a backslash only escapes these two.
      const isKept = quote === '"' && line[at] !== '"' && line[at] !== "\\";
      word = (word ?? "") + (isKept ? "\\" : "") + line.charAt(at);
    } else if (quote !== "") {
      if (char === quote) quote = "";
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
    } else if (/[ \t\r\n]/.test(char)) {
      if (word !== null) words.push(word);
      word = null;
    } else {
      word = (word ?? "") + char;
    }
  }
  if (quote !== "") throw new Error("No closing quotation");
  return word === null ? words : [...words, word];
}

interface Arguments {
  readonly branch: Branch;
  readonly file: string | null;
  readonly checks: Checks;
  readonly accepted: readonly string[];
}

/** The arguments, or the exit code if the script printed its help or refused the arguments. */
function readArguments(): Arguments | number {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        file: { type: "string", short: "F" },
        check: { type: "string", multiple: true, default: [JUST_CHECK] },
        accept: { type: "string", multiple: true, default: [] },
        rounds: { type: "string", default: "5" },
        look: { type: "string", default: "60" },
      },
    });
    if (values.help) {
      console.log(USAGE);
      return 0;
    }
    if (positionals.length !== 1) throw new Error("give one branch");
    const unknown = values.accept.find((name) => !ACCEPTABLE.includes(name));
    if (unknown !== undefined) {
      const choices = ACCEPTABLE.join(", ");
      throw new Error(`--accept: invalid choice: ${unknown} (choose from ${choices})`);
    }
    if (!/^\d+$/.test(values.rounds)) throw new Error(`--rounds is no number: ${values.rounds}`);
    if (!/^(\d+\.?\d*|\.\d+)$/.test(values.look)) {
      throw new Error(`--look is no number: ${values.look}`);
    }
    return {
      branch: positionals[0] as Branch,
      file: values.file ?? null,
      checks: { every: values.check, rounds: Number(values.rounds), look: Number(values.look) },
      accepted: values.accept,
    };
  } catch (error) {
    console.error(`${USAGE}\n\nmerge-loop: ${messageOf(error)}`);
    return 2;
  }
}

async function main(): Promise<number> {
  await onSignals(["SIGHUP", "SIGINT", "SIGTERM"], (exitCode) => {
    // A second signal does not wait for the end of the check.
    if (runningCheck === null || runningCheck.signal.aborted) Deno.exit(exitCode);
    runningCheck.abort(new Ended(exitCode));
  });
  const given = readArguments();
  if (typeof given === "number") return given;
  const here = Deno.cwd();
  try {
    console.log(await mergeLoop(given.branch, given.file, given.checks, given.accepted));
  } catch (error) {
    if (error instanceof Ended) return error.exitCode;
    if (!(error instanceof Stop)) throw error;
    console.error(`merge-loop: ${error.message}`);
    return 1;
  }
  warnIfGone(here);
  return 0;
}

if (import.meta.main) Deno.exitCode = await main();
