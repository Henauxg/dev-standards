/** Gives a checkout what git leaves out of it: the files of its submodules, and dev-standards. */

import { existsSync } from "node:fs";
import { join } from "node:path";

import { messageOf, need, Stop } from "../shared/commands.ts";

/** Where a project that has dev-standards as a submodule keeps it. */
const SUBMODULE = "dev-standards";
const SUBMODULE_MODE = "160000";
const SECONDS = 600;
const UPDATE = ["git", "submodule", "update", "-q"] as const;

/** Downloads the submodules of a new checkout, and copies dev-standards if it is one of them. */
export async function prepare(folder: string): Promise<void> {
  if (!existsSync(join(folder, ".gitmodules"))) return;
  await need([...UPDATE, "--init", "--recursive"], { cwd: folder, seconds: SECONDS });
  await install(folder);
}

/**
 * Moves the checkout to another commit with `move`, then its submodules and its copies of
 * dev-standards. It downloads no submodule that the checkout does not have, except dev-standards if
 * the project had committed copies before.
 */
export async function moveWithSubmodules(
  folder: string,
  move: () => Promise<unknown>,
): Promise<void> {
  const hadStandards = existsSync(join(folder, "docs/standards"));
  await move();
  if (!existsSync(join(folder, ".gitmodules"))) return;
  try {
    await updateSubmodules(folder, { hadStandards });
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    // The next run would show the old submodule as an uncommitted file, which nobody should commit.
    throw new Stop(
      `the submodules of ${folder} are still at their old commits. Run ` +
        `\`git submodule update --recursive\` there, and do not commit them: ${messageOf(error)}`,
      { cause: error },
    );
  }
  await install(folder);
}

async function updateSubmodules(
  folder: string,
  { hadStandards }: { readonly hadStandards: boolean },
): Promise<void> {
  const options = { cwd: folder, seconds: SECONDS };
  const recorded = await need(["git", "ls-files", "-s", "--", SUBMODULE], options);
  if (hadStandards && recorded.startsWith(SUBMODULE_MODE)) {
    await need([...UPDATE, "--init", "--", SUBMODULE], options);
  }
  // Without these paths, git would also download the submodules that another worktree has.
  const listed = await need(["git", "submodule", "foreach", "-q", 'echo "$sm_path"'], options);
  if (listed === "") return;
  await need([...UPDATE, "--recursive", "--", ...listed.split("\n")], options);
}

async function install(folder: string): Promise<void> {
  const standards = join(folder, SUBMODULE, "standards");
  const script = join(standards, "update.ts");
  if (!existsSync(script)) return;
  const lock = [`--lock=${join(standards, "deno.lock")}`, "--frozen"];
  const command = [
    Deno.execPath(),
    "run",
    "-A",
    "--no-config",
    ...lock,
    script,
    "--install",
  ] as const;
  try {
    await need(command, { cwd: folder, seconds: SECONDS });
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    throw new Stop(`dev-standards could not be installed in ${folder}: ${messageOf(error)}`, {
      cause: error,
    });
  }
}
