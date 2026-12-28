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
  const missing = init ? ["--init"] : [];
  await need(["git", "submodule", "update", "-q", "--recursive", ...missing], options);
  const script = join(folder, STANDARDS, "update.ts");
  if (!existsSync(script)) return;
  const lock = [`--lock=${join(folder, STANDARDS, "deno.lock")}`, "--frozen"];
  await need([Deno.execPath(), "run", "-A", "--no-config", ...lock, script, "--install"], options);
}
