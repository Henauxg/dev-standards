import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";

import { assertIncludes, type Command, exists, has, ON_WINDOWS, PROGRAMS, Temp } from "./repos.ts";

const SCRIPT = "standards/window_tests/run_hidden_window.ts";
const DENO = Deno.execPath();
const WORDS: readonly string[] = [
  "a b",
  'say "hi"',
  "C:\\folder\\",
  'end\\"',
  "",
  "%PATH%",
  "$HOME",
  "é",
  "--help",
  "a;b&c|d",
];
// More than a slow start takes.
const SECONDS = 30;
const PRINT_WORDS = "console.log(JSON.stringify(Deno.args));";
const WINDOW = program("window.ts");

// cmd.exe starts the programs whose starter ends first. Windows ends what Deno starts together with
// Deno, even without the script. `call` and `start` keep cmd.exe from removing quotes, which it
// does if the line begins with one.
const CMD = ["cmd.exe", "/d", "/c"] as const;
const RUN = [...CMD, "call"] as const;
const LEAVE = [...CMD, "start", "", "/b"] as const;
/** Starts its arguments as a command, and ends without waiting for it, once it is told to. */
const LEAVE_WHEN_TOLD = '@start "" /b %* <nul\n@set /p told=\n';

/** Starts its arguments as a command and waits for it, as the `deno.exe` of Chocolatey does. */
const DENO_LAUNCHER = `
fn main() {
    let mut words = std::env::args_os().skip(1);
    let program = words.next().expect("a program");
    let status = std::process::Command::new(program).args(words).status().expect("it starts");
    std::process::exit(status.code().unwrap_or(1));
}
`;

interface Options {
  readonly ignore?: boolean;
}

function test(name: string, { ignore = false }: Options, fn: (temp: Temp) => Promise<void>): void {
  Deno.test({
    name,
    ignore,
    fn: async () => {
      await using temp = await Temp.create();
      delete temp.env.SHOW_WINDOW;
      await fn(temp);
    },
  });
}

/** Only Windows can hide the windows. */
const onWindows: Options = { ignore: !ON_WINDOWS };
const elsewhere: Options = { ignore: ON_WINDOWS };

/** The command that runs a program of the tests. */
function program(name: string, ...args: readonly string[]): Command {
  return [DENO, "run", "-A", "--no-config", join(PROGRAMS, name), ...args];
}

function launch(temp: Temp, ...command: readonly string[]): Promise<string> {
  return temp.run(temp.path, ...temp.script(SCRIPT, ...command));
}

function refused(temp: Temp, ...command: readonly string[]): Promise<string> {
  return temp.fails(temp.path, ...temp.script(SCRIPT, ...command));
}

/** What the script returns for a command that returns this code, as Windows counts: from 0. */
async function codeOf(temp: Temp, code: number): Promise<number> {
  const command = temp.script(SCRIPT, DENO, "eval", `Deno.exit(${code})`);
  return (await temp.ran(temp.path, command)).code >>> 0;
}

async function assertPrintsWords(temp: Temp): Promise<void> {
  const file = join(temp.path, "print_words.ts");
  await Deno.writeTextFile(file, PRINT_WORDS);
  const said = await launch(temp, DENO, "run", "--no-config", file, ...WORDS);
  assert.deepEqual(JSON.parse(said), WORDS);
}

async function within<T>(wanted: Promise<T>, what: string): Promise<T> {
  const { promise: late, reject } = Promise.withResolvers<never>();
  const error = new Error(`${what} took more than ${SECONDS} seconds`);
  const timer = setTimeout(() => reject(error), SECONDS * 1000);
  try {
    return await Promise.race([wanted, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Where `stay.ts` connects. It ends when the test closes this, so no failed test leaves it. */
function listen(): Deno.TcpListener {
  return Deno.listen({ hostname: "127.0.0.1", port: 0 });
}

function stay(port: Deno.TcpListener, atCtrlC?: "ignore" | "clean-up"): Command {
  const after = atCtrlC === undefined ? [] : [atCtrlC];
  return program("stay.ts", String(port.addr.port), ...after);
}

/** The connection of `stay.ts`, once it runs. */
async function connected(port: Deno.TcpListener): Promise<Deno.TcpConn> {
  const connection = await within(port.accept(), "the start of the command");
  assert.equal(await within(connection.read(new Uint8Array(1)), "the first byte"), 1);
  return connection;
}

/** Ends the launcher once `stay.ts` runs, and checks that `stay.ts` ends too. */
async function assertEnds(
  temp: Temp,
  [name, ...args]: Command,
  { port, by }: { readonly port: Deno.TcpListener; readonly by: "a kill" | "its input" },
): Promise<void> {
  await using started = new Deno.Command(name, {
    args,
    cwd: temp.path,
    env: temp.env,
    clearEnv: true,
    stdin: "piped",
    stdout: "null",
  }).spawn();
  using connection = await connected(port);
  if (by === "a kill") started.kill("SIGKILL");
  const input = started.stdin.getWriter();
  if (by === "its input") await input.write(new TextEncoder().encode("x\r\n"));
  await input.close().catch(() => {}); // A killed program has closed it.
  await within(started.status, "the end of the launcher");
  const left = connection.read(new Uint8Array(1)).catch((error: unknown) => {
    if (error instanceof Deno.errors.ConnectionReset) return null;
    throw error;
  });
  assert.equal(await within(left, "the end of the command"), null);
}

/** What the script returns after Ctrl+C, once `stay.ts` runs. */
async function pressCtrlC(temp: Temp, atCtrlC: "ignore" | "clean-up"): Promise<string> {
  using port = listen();
  const [name, ...args] = program(
    "press_ctrl_c.ts",
    ...temp.script(SCRIPT, ...stay(port, atCtrlC)),
  );
  // `windowsHide` gives the program a console of its own, without a window. Deno.Command cannot.
  const started = spawn(name, args, {
    cwd: temp.path,
    env: temp.env,
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const ended = new Promise<void>((resolve) => started.once("close", () => resolve()));
  let said = "";
  started.stdout.on("data", (part: Uint8Array) => said += new TextDecoder().decode(part));
  try {
    using _connection = await connected(port);
    started.stdin.end("x");
    await within(ended, "the end after Ctrl+C");
  } finally {
    started.kill();
    await ended;
  }
  return said.trim();
}

test("a window is not on the user's desktop", onWindows, async (temp) => {
  const here = await temp.run(temp.path, ...WINDOW);
  const [there, state] = (await launch(temp, ...WINDOW, here)).split(" ");
  assert.notEqual(there, here);
  assert.equal(state, "visible");
});

test("the exit code comes back", onWindows, async (temp) => {
  // The last is how Windows reports a crash.
  for (const [code, wanted] of [[0, 0], [7, 7], [-0x3FFFFFFB, 0xC0000005]] as const) {
    assert.equal(await codeOf(temp, code), wanted);
  }
});

test("each word arrives unchanged", onWindows, assertPrintsWords);

test("the command ends with the launcher", onWindows, async (temp) => {
  using port = listen();
  await assertEnds(temp, temp.script(SCRIPT, ...stay(port)), { port, by: "a kill" });
});

test(
  "the command ends with the program that started the launcher",
  onWindows,
  async (temp) => {
    using port = listen();
    const command: Command = [...RUN, ...temp.script(SCRIPT, ...stay(port))];
    await assertEnds(temp, command, { port, by: "a kill" });
  },
);

test("what the command leaves ends with it", onWindows, async (temp) => {
  using port = listen();
  const leave = join(temp.path, "leave.cmd");
  await Deno.writeTextFile(leave, LEAVE_WHEN_TOLD);
  await assertEnds(temp, temp.script(SCRIPT, leave, ...stay(port)), { port, by: "its input" });
});

test("Ctrl+C ends a command after it had time to clean up", onWindows, async (temp) => {
  assert.equal(await pressCtrlC(temp, "ignore"), "130");
  assert.equal(await pressCtrlC(temp, "clean-up"), "9");
});

test("the user can see the windows", {}, async (temp) => {
  temp.env.SHOW_WINDOW = "1";
  await assertPrintsWords(temp);
  assert.equal(await codeOf(temp, 7), 7);
  if (ON_WINDOWS) {
    const here = await temp.run(temp.path, ...WINDOW);
    assert.equal(await launch(temp, ...WINDOW, here), here);
  }
});

test("a system that cannot hide windows runs nothing", elsewhere, async (temp) => {
  const file = join(temp.path, "ran");
  const code = `Deno.writeTextFileSync(${JSON.stringify(file)}, "")`;
  assertIncludes(await refused(temp, DENO, "eval", code), "SHOW_WINDOW=1");
  assert(!exists(file));
});

test("cargo starts no server that would end with the command", onWindows, async (temp) => {
  const code = 'console.log(JSON.stringify(Deno.env.get("RUSTC_WRAPPER") ?? null))';
  delete temp.env.RUSTC_WRAPPER;
  assert.equal(await launch(temp, DENO, "eval", code), '""');
  temp.env.RUSTC_WRAPPER = "mine";
  assert.equal(await launch(temp, DENO, "eval", code), '"mine"');
});

test("a missing program is named", {}, async (temp) => {
  const said = await refused(temp, "no-such-program");
  assert.equal(said, "run_hidden_window: cannot find no-such-program");
  assertIncludes(await refused(temp), "give the command");
});

test("a file that is no program is named", onWindows, async (temp) => {
  const file = join(temp.path, "notes.exe");
  await Deno.writeTextFile(file, "notes");
  assertIncludes(await refused(temp, file), `cannot run ${file}: `);
});

test("a path may leave out .exe", onWindows, async (temp) => {
  const path = DENO.replace(/\.exe$/i, "");
  assert.notEqual(path, DENO);
  assert.equal(await launch(temp, path, "eval", "console.log(1)"), "1");
});

test("a batch file gets only words that cmd leaves alone", onWindows, async (temp) => {
  const tool = join(temp.path, "tool.cmd");
  await Deno.writeTextFile(tool, "@echo %*\n");
  assert.equal(await launch(temp, tool, "a", "b c", "--d=1"), 'a "b c" --d=1');
  for (const word of ["a&echo b", "a|b", "a>b", "a<b", "%OS%", "^a", 'a"b', "a\nb", "a)"]) {
    for (const shown of ["0", "1"]) {
      temp.env.SHOW_WINDOW = shown;
      assertIncludes(await refused(temp, tool, "x", word), "cmd.exe");
    }
  }
});

test("a batch file may be in any folder", onWindows, async (temp) => {
  for (const folder of ["Files (x86)", "R&D", "R & D", "a(1)", "a,b;c=d", "50%", "x^y"]) {
    await Deno.mkdir(join(temp.path, folder));
    const tool = join(temp.path, folder, "tool.cmd");
    await Deno.writeTextFile(tool, "@echo %*\n");
    for (const shown of ["0", "1"]) {
      temp.env.SHOW_WINDOW = shown;
      assert.equal(await launch(temp, tool, "a", "b c"), 'a "b c"', `${folder}, ${shown}`);
    }
  }
});

test("nothing stays when the parent ends at once", onWindows, async (temp) => {
  using port = listen();
  // The first ends too, because Windows keeps a process while its parent has a handle to it.
  const [name, ...args] = [...LEAVE, ...LEAVE, ...temp.script(SCRIPT, ...stay(port))];
  const options = { args, cwd: temp.path, env: temp.env, clearEnv: true, stdin: "null" } as const;
  // The programs share the output, so this waits for all of them.
  const { success } = await within(new Deno.Command(name, options).output(), "their end");
  assert(success);
});

test(
  "the command ends with the program that used a launcher of Deno",
  { ignore: !ON_WINDOWS || !has("rustc") },
  async (temp) => {
    const [code, launcher] = [join(temp.path, "launcher.rs"), join(temp.path, "deno.exe")];
    await Deno.writeTextFile(code, DENO_LAUNCHER);
    await temp.run(temp.path, "rustc", "-o", launcher, code);
    using port = listen();
    const command: Command = [...RUN, launcher, ...temp.script(SCRIPT, ...stay(port))];
    await assertEnds(temp, command, { port, by: "a kill" });
  },
);

test("a name that is not text is printed", onWindows, async (temp) => {
  // Deno.Command would replace the half of a surrogate pair.
  const words = temp.script(SCRIPT).map((word) => `'${word.replaceAll("'", "''")}'`).join(" ");
  const line = `& ${words} ('no-' + [char]0xDCFF); exit $LASTEXITCODE`;
  const said = await temp.fails(temp.path, "powershell.exe", "-NoProfile", "-Command", line);
  assert.equal(said, "run_hidden_window: cannot find no-\\udcff");
});

// Windows has no signals.
test("a signal gives the exit code of a shell", elsewhere, async (temp) => {
  temp.env.SHOW_WINDOW = "1";
  const command = temp.script(SCRIPT, DENO, "eval", 'Deno.kill(Deno.pid, "SIGKILL")');
  assert.equal((await temp.ran(temp.path, command)).code, 128 + 9);
});
