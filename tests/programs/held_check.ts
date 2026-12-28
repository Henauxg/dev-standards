/** A check that notes the branch it runs on, then waits until the test lets that branch go. */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SECONDS = 60;

async function main(): Promise<void> {
  const [tools] = Deno.args;
  if (tools === undefined) throw new Error("give the folder of the tools");
  const signal = AbortSignal.timeout(SECONDS * 1000);
  const command = new Deno.Command("git", { args: ["branch", "--show-current"], signal });
  const { success, stdout } = await command.output();
  if (!success) throw new Error("git names no branch");
  const branch = new TextDecoder().decode(stdout).trim().replaceAll("/", "-");
  const note = (file: string): void =>
    Deno.writeTextFileSync(join(tools, file), `${branch}\n`, { append: true });
  note("began");
  const end = performance.now() + SECONDS * 1000;
  while (!existsSync(join(tools, `go-${branch}`)) && performance.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // Windows keeps a folder that a process is in.
  Deno.chdir(homedir());
  note("ended");
}

if (import.meta.main) await main();
