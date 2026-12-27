/**
 * Prints the name of its desktop:
 *
 *     deno run -A window.ts [the user's desktop]
 *
 * With the name of the user's desktop, it opens a window, unless it is on that desktop. It then
 * prints the desktop of the window, and whether the window is visible.
 *
 * It needs every permission, because Deno does not limit the calls to Windows.
 */

const UOI_NAME = 2;
const WS_VISIBLE = 0x10000000;

function wide(text: string): Uint16Array<ArrayBuffer> {
  return Uint16Array.from(`${text}\0`, (unit) => unit.charCodeAt(0));
}

function main(): number {
  const kernel32 = Deno.dlopen("kernel32", {
    GetCurrentThreadId: { parameters: [], result: "u32" },
  }).symbols;
  const user32 = Deno.dlopen("user32", {
    CreateWindowExW: {
      parameters: [
        "u32",
        "buffer", // The class.
        "buffer", // The title.
        "u32", // The style.
        "i32",
        "i32",
        "i32",
        "i32",
        "usize",
        "usize",
        "usize",
        "pointer",
      ],
      result: "usize",
    },
    GetThreadDesktop: { parameters: ["u32"], result: "usize" },
    GetUserObjectInformationW: {
      parameters: ["usize", "i32", "buffer", "u32", "pointer"],
      result: "i32",
    },
    GetWindowThreadProcessId: { parameters: ["usize", "pointer"], result: "u32" },
    IsWindowVisible: { parameters: ["usize"], result: "i32" },
  }).symbols;

  /** The name of the thread's desktop, or an empty string if Windows does not say it. */
  const desktopOf = (thread: number): string => {
    const name = new Uint16Array(256);
    const desktop = user32.GetThreadDesktop(thread);
    user32.GetUserObjectInformationW(desktop, UOI_NAME, name, name.byteLength, null);
    return String.fromCharCode(...name.subarray(0, name.indexOf(0)));
  };

  const here = desktopOf(kernel32.GetCurrentThreadId());
  const [users] = Deno.args;
  if (here === "" || users === "") {
    console.error("the name of a desktop is missing");
    return 1;
  }
  // A launcher that does not work must not open a window on the user's desktop.
  if (users === undefined || here === users) {
    console.log(here);
    return 0;
  }
  const [type, title] = [wide("STATIC"), wide("test")];
  const window = user32.CreateWindowExW(
    0,
    type,
    title,
    WS_VISIBLE,
    0,
    0,
    100,
    100,
    0n,
    0n,
    0n,
    null,
  );
  if (window === 0n) {
    console.error("cannot open a window");
    return 1;
  }
  const isVisible = user32.IsWindowVisible(window) !== 0;
  const desktop = desktopOf(user32.GetWindowThreadProcessId(window, null));
  console.log(`${desktop} ${isVisible ? "visible" : "hidden"}`);
  return 0;
}

if (import.meta.main) Deno.exit(main());
