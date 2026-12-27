/**
 * Has the scripts start `<name>.py`, in this file's folder, in place of the program of that name.
 *
 * Deno runs this file before a script, with `--preload`. A program on the path would do on Linux
 * alone: Windows starts no script by its bare name.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

const RealCommand = Deno.Command;

class StandInCommand extends RealCommand {
  constructor(name: string | URL, options: Deno.CommandOptions = {}) {
    const script = join(import.meta.dirname ?? "", `${name}.py`);
    const python = Deno.env.get("TEST_PYTHON");
    const [program, args] = python !== undefined && existsSync(script)
      ? [python, [script, ...(options.args ?? [])]]
      : [name, options.args];
    super(program, { ...options, args });
  }
}

Object.defineProperty(Deno, "Command", { value: StandInCommand });
