/**
 * Adds a worktree for a branch, ready to use, updates it, or removes it.
 *
 *     deno run -A --no-config worktree.ts add [--existing] <branch>
 *     deno run -A --no-config worktree.ts update <branch>
 *     deno run -A --no-config worktree.ts remove <branch>
 *
 * `add` creates the branch from the newest default branch, in a folder beside the main checkout. With
 * `--existing`, it checks out a branch that is already here or on `origin`. The worktree gets its
 * submodules, which git leaves empty. In a project that has dev-standards as a submodule, it also
 * gets the standards and the skills.
 *
 * `update` merges the newest default branch into the branch, then updates the submodules and the copies
 * of dev-standards. Git leaves the submodules at their old commits, and `git add -A` would then undo
 * their updates. If files conflict, the merge stays open for the user to resolve them.
 *
 * `remove` keeps the branch. It stops if the worktree or one of its submodules has work that is
 * nowhere else. It deletes the files that git ignores, but not an edited copy of dev-standards. Git
 * alone refuses every worktree with submodules, and with `--force`, it checks nothing.
 *
 * It needs every permission, because Deno does not limit the programs that it starts, such as
 * git.
 */

import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative } from "node:path";
import { parseArgs } from "node:util";

import {
  type Branch,
  commitOf,
  firstWorktree,
  holds,
  mainBranch,
  messageOf,
  need,
  Stop,
  uncommitted,
  worktrees,
} from "../shared/commands.ts";
import { onSignals } from "../shared/signals.ts";
import { removeWorktree } from "./merge.ts";
import { moveWithSubmodules, prepare } from "./prepare.ts";

const USAGE = `usage: worktree.ts add [--existing] <branch>
       worktree.ts update <branch>
       worktree.ts remove <branch>

  add      creates the branch from the default branch, and a worktree that is ready to use
           with --existing, checks out a branch that is already here or on origin
  update   merges the newest default branch into the branch, and updates the submodules
  remove   removes the branch's worktree if no work would be lost, and keeps the branch`;
const FETCH_SECONDS = 600;
const ADD_SECONDS = 600;

interface Options {
  /** Whether `add` checks out a branch instead of creating it. */
  readonly isExisting: boolean;
}

/** Beside the main checkout: `../project-topic` for the branch `feat/topic`. */
async function folderFor(branch: Branch): Promise<string> {
  const first = normalize(await firstWorktree());
  const topic = branch.slice(branch.indexOf("/") + 1).replaceAll("/", "-");
  return join(dirname(first), `${basename(first)}-${topic}`);
}

/** Creates the branch in the folder. Returns where it starts. */
async function createBranch(branch: Branch, folder: string): Promise<string> {
  const hint = "pass --existing to check it out";
  if (await commitOf(`refs/heads/${branch}`) !== null) {
    throw new Stop(`the branch ${branch} exists already: ${hint}`);
  }
  // The local list of its branches can still have one that was deleted there.
  if (await need(["git", "ls-remote", "origin", `refs/heads/${branch}`]) !== "") {
    throw new Stop(`origin already has a branch ${branch}: ${hint}`);
  }
  const main = await mainBranch();
  await addWorktree(["--no-track", "-b", branch, folder, main]);
  return main;
}

/** Checks out the branch in the folder, from `origin` if only that has it. Returns its source. */
async function checkOutBranch(branch: Branch, folder: string): Promise<string> {
  const remote = `origin/${branch}`;
  const hasRemote = await commitOf(`refs/remotes/${remote}`) !== null;
  if (await commitOf(`refs/heads/${branch}`) !== null) {
    await addWorktree([folder, branch]);
    const isBehind = hasRemote && !await holds(branch, remote);
    return isBehind ? `the local branch, which lacks commits of ${remote}` : "the local branch";
  }
  if (!hasRemote) {
    throw new Stop(`there is no branch ${branch}, here or on origin`);
  }
  await addWorktree(["--track", "-b", branch, folder, remote]);
  return remote;
}

async function addWorktree(args: readonly string[]): Promise<void> {
  await need(["git", "worktree", "add", "-q", ...args], { seconds: ADD_SECONDS });
}

async function add(branch: Branch, { isExisting }: Options): Promise<string> {
  const folder = await folderFor(branch);
  if (existsSync(folder)) throw new Stop(`${folder} exists already`);
  await need(["git", "fetch", "-q", "origin"], { seconds: FETCH_SECONDS });
  const source = await (isExisting ? checkOutBranch : createBranch)(branch, folder);
  try {
    await prepare(folder);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    throw new Stop(`${folder} was created, but it is not ready: ${messageOf(error)}`, {
      cause: error,
    });
  }
  return `${isExisting ? "Checked out" : "Created"} ${branch} from ${source}, in ${folder}`;
}

async function update(branch: Branch): Promise<string> {
  const folder = await worktreeOf(branch);
  const inFolder = { cwd: folder, seconds: FETCH_SECONDS };
  const files = await uncommitted(folder);
  if (files.length > 0) {
    throw new Stop(`${normalize(folder)} has uncommitted files:\n${files.join("\n")}`);
  }
  await need(["git", "fetch", "-q", "origin"], { seconds: FETCH_SECONDS });
  if (existsSync(join(folder, ".gitmodules"))) {
    // If both sides moved a submodule, git needs the commits of both to take the newer one. Without
    // them, the merge names the submodule as a conflict, so the script continues if a fetch fails.
    await need(["git", "submodule", "foreach", "-q", "git fetch -q origin || :"], inFolder);
  }
  const main = await mainBranch();
  const conflicts: Stop[] = [];
  try {
    await moveWithSubmodules(folder, async () => {
      try {
        await need(["git", "merge", "-q", "--no-edit", main], inFolder);
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        const text = await conflictsIn(folder, main, branch);
        if (text === null) throw error;
        conflicts.push(new Stop(text, { cause: error }));
      }
    });
  } catch (error) {
    const [conflict] = conflicts;
    if (!(error instanceof Stop) || conflict === undefined) throw error;
    throw new Stop(`${conflict.message}\n\nAlso, ${messageOf(error)}`, { cause: error });
  }
  const [conflict] = conflicts;
  if (conflict !== undefined) throw conflict;
  return `Merged ${main} into ${branch}, in ${normalize(folder)}`;
}

/** What the open merge leaves to do, or `null` if no file conflicts. */
async function conflictsIn(folder: string, main: string, branch: Branch): Promise<string | null> {
  const files = await need(["git", "diff", "--name-only", "--diff-filter=U"], { cwd: folder });
  if (files === "") return null;
  const unmerged = await need(["git", "ls-files", "-u"], { cwd: folder });
  const hint = /^160000 /m.test(unmerged)
    ? " If a submodule conflicts, check out the commit that you want to keep in its folder, then " +
      "run `git add`."
    : "";
  return `${main} conflicts with ${branch}, and the merge is open. Resolve these files in ` +
    `${
      normalize(folder)
    }, then run \`git add\` and \`git commit --no-edit\` there.${hint}\n${files}`;
}

async function worktreeOf(branch: Branch): Promise<string> {
  const folder = (await worktrees()).get(branch);
  if (folder === undefined) throw new Stop(`${branch} is checked out nowhere`);
  return folder;
}

function isIn(path: string, folder: string): boolean {
  const rest = relative(folder, path);
  return !isAbsolute(rest) && rest.split(/[\\/]/)[0] !== "..";
}

async function remove(branch: Branch): Promise<string> {
  const folder = await worktreeOf(branch);
  const first = await firstWorktree();
  if (folder === first) {
    throw new Stop(`${branch} is in the main checkout, which git cannot remove`);
  }
  // It stops with an explanation if the folder is gone. `removeWorktree` looks for the files.
  await uncommitted(folder);
  if (isIn(Deno.cwd(), folder)) {
    // The shell that started the script is there too, and Windows deletes no folder in use.
    throw new Stop(`this shell is in the worktree: run the command from ${normalize(first)}`);
  }
  await removeWorktree(normalize(folder));
  return `Removed ${normalize(folder)}. The branch ${branch} stays.`;
}

type Action = (branch: Branch, options: Options) => Promise<string>;
const ACTIONS: ReadonlyMap<string, Action> = new Map([
  ["add", add],
  ["update", update],
  ["remove", remove],
]);

/** What to do, or the exit code if the script printed its help or refused the arguments. */
function readArguments(): (() => Promise<string>) | number {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        existing: { type: "boolean", default: false },
      },
    });
    if (values.help) {
      console.log(USAGE);
      return 0;
    }
    const [name, branch, ...others] = positionals;
    const action = name === undefined ? undefined : ACTIONS.get(name);
    if (action === undefined) throw new Error("give `add`, `update` or `remove`");
    if (branch === undefined || others.length > 0) throw new Error("give one branch");
    if (values.existing && action !== add) throw new Error("--existing is only for `add`");
    return () => action(branch as Branch, { isExisting: values.existing });
  } catch (error) {
    console.error(`${USAGE}\n\nworktree: ${messageOf(error)}`);
    return 2;
  }
}

async function main(): Promise<number> {
  // A signal ends the script at once, unless it was started to ignore it.
  await onSignals([], () => {});
  const act = readArguments();
  if (typeof act === "number") return act;
  try {
    console.log(await act());
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(`worktree: ${error.message}`);
    return 1;
  }
  return 0;
}

if (import.meta.main) Deno.exitCode = await main();
