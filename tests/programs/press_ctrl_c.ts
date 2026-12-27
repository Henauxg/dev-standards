/**
 * Runs a command, and presses Ctrl+C once its input says so. Prints the command's exit code.
 *
 *     deno run -A press_ctrl_c.ts <program> [arguments]
 *
 * Ctrl+C reaches every program in the console, so it refuses to run in a console that it shares.
 *
 * It needs every permission, because Deno does not limit the calls to Windows.
 */

const CTRL_C_EVENT = 0;
const SECONDS = 15;

async function main(): Promise<number> {
  const { GenerateConsoleCtrlEvent, GetConsoleProcessList, SetConsoleCtrlHandler } = Deno.dlopen(
    "kernel32",
    {
      GenerateConsoleCtrlEvent: { parameters: ["u32", "u32"], result: "i32" },
      GetConsoleProcessList: { parameters: ["buffer", "u32"], result: "u32" },
      SetConsoleCtrlHandler: { parameters: ["pointer", "i32"], result: "i32" },
    },
  ).symbols;
  const inConsole = new Uint32Array(2);
  if (GetConsoleProcessList(inConsole, inConsole.length) !== 1 || inConsole[0] !== Deno.pid) {
    console.error("press_ctrl_c needs a console of its own");
    return 1;
  }
  const [program, ...args] = Deno.args;
  if (program === undefined) {
    console.error("give the program to run");
    return 1;
  }
  // The programs of some shells inherit a setting that ignores Ctrl+C.
  SetConsoleCtrlHandler(null, 0);
  Deno.addSignalListener("SIGINT", () => {});
  await using started = new Deno.Command(program, { args, stdin: "null", stdout: "null" }).spawn();
  await Deno.stdin.read(new Uint8Array(1));
  if (GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0) === 0) {
    console.error("cannot press Ctrl+C");
    return 1;
  }
  const late = setTimeout(() => started.kill(), SECONDS * 1000);
  const { code } = await started.status;
  clearTimeout(late);
  console.log(code);
  return 0;
}

if (import.meta.main) Deno.exit(await main());
