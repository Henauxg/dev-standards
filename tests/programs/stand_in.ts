/**
 * Has the scripts start `<name>.py`, in this file's folder, in place of the program of that name.
 *
 * Deno runs this file before a script, with `--preload`. A program on the path would do on Linux
 * alone: Windows starts no script by its bare name.
 */

import childProcess, { type ChildProcess, type SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const RealCommand = Deno.Command;
const realSpawn = childProcess.spawn;

function standIn(name: string, args: readonly string[]): [string, string[]] {
  const script = join(import.meta.dirname ?? "", `${name}.py`);
  const python = Deno.env.get("TEST_PYTHON");
  return python !== undefined && existsSync(script)
    ? [python, [script, ...args]]
    : [name, [...args]];
}

class StandInCommand extends RealCommand {
  constructor(name: string | URL, options: Deno.CommandOptions = {}) {
    const [program, args] = standIn(String(name), options.args ?? []);
    super(program, { ...options, args });
  }
}

Object.defineProperty(Deno, "Command", { value: StandInCommand });

Object.defineProperty(childProcess, "spawn", {
  value: (name: string, args: readonly string[], options: SpawnOptions): ChildProcess =>
    realSpawn(...standIn(name, args), options),
});
