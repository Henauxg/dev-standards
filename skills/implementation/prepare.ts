/** Gives a checkout what git leaves out of it: the files of its submodules, and dev-standards. */

import { existsSync } from "node:fs";
import { join } from "node:path";

import { need } from "../shared/commands.ts";

/** Where a project that has dev-standards as a submodule keeps it. */
const STANDARDS = "dev-standards/standards";
const SECONDS = 600;

interface Prepare {
  /** Whether to also download the submodules that the checkout does not have yet. */
  readonly init: boolean;
}

/** Moves the submodules to the commits that the checkout records, and copies dev-standards. */
export async function prepare(folder: string, { init }: Prepare): Promise<void> {
  if (!existsSync(join(folder, ".gitmodules"))) return;
  const options = { cwd: folder, seconds: SECONDS };
  const update = ["git", "submodule", "update", "-q", "--recursive"] as const;
  if (init) {
    await need([...update, "--init"], options);
  } else {
    // Without these paths, git would also download the submodules that another worktree has.
    const listed = await need(["git", "submodule", "foreach", "-q", 'echo "$sm_path"'], options);
    if (listed === "") return;
    await need([...update, "--", ...listed.split("\n")], options);
  }
  const script = join(folder, STANDARDS, "update.ts");
  if (!existsSync(script)) return;
  const lock = [`--lock=${join(folder, STANDARDS, "deno.lock")}`, "--frozen"];
  await need([Deno.execPath(), "run", "-A", "--no-config", ...lock, script, "--install"], options);
}
