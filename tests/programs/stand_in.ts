/**
 * Has the scripts start `<name>.ts` or `<name>.py`, in this file's folder, in place of the program of that name.
 *
 * Deno runs this file before a script, with `--preload`. A program on the path would do on Linux
 * alone: Windows starts no script by its bare name.
 */

import childProcess, { type ChildProcess, type SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const RealCommand = Deno.Command;
const realSpawn = childProcess.spawn;

function standIn(name: string, args: readonly string[]): [string, string[]] {
  // A script may give the whole path of a program in this folder.
  const script = resolve(import.meta.dirname ?? "", name);
  const python = Deno.env.get("TEST_PYTHON");
  if (existsSync(`${script}.ts`)) {
    return [Deno.execPath(), ["run", "-A", "--no-config", `${script}.ts`, ...args]];
  }
  return python !== undefined && existsSync(`${script}.py`)
    ? [python, [`${script}.py`, ...args]]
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
