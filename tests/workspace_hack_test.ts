import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  assertIncludes,
  assertLacks,
  type Command,
  exists,
  type Files,
  has,
  HAS_CARGO,
  ON_WINDOWS,
  PROGRAMS,
  ROOT,
  Temp,
  write,
} from "./repos.ts";

const SCRIPT = "standards/rust/workspace_hack.ts";
const WORKSPACE = '[workspace]\nmembers = ["crates/*"]\nresolver = "3"\n';
const ANDROID = "[target.'cfg(not(target_os = \"android\"))'.dependencies]\n";
const TABLE = '[target.\'cfg(not(any(target_os = "android", target_os = "ios", ' +
  'target_family = "wasm", target_env = "musl")))\'.dependencies]';
const LINE = 'workspace_hack = { path = "../workspace_hack" }\n';
const USE = "use workspace_hack as _;\n";
const HELPER = "crates/workspace_hack/Cargo.toml";
const ATTRIBUTES = "crates/workspace_hack/.gitattributes";
const SETTINGS = ".config/hakari.toml";
const NEW_SETTINGS =
  'hakari-package = "workspace_hack"\ndep-format-version = "4"\nresolver = "3"\n';

function manifest(name: string, needs = ""): string {
  return `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n${needs}`;
}

const ONE = manifest("one", '[dependencies]\nlib = { path = "../../lib", features = ["a"] }\n');
const TWO = manifest("two", '[dependencies]\nlib = { path = "../../lib", features = ["b"] }\n');

// Two crates that need other features of a third, all without the network.
const FILES = {
  "Cargo.toml": `${WORKSPACE}exclude = ["lib"]\n`,
  "lib/Cargo.toml": manifest("lib", "[features]\na = []\nb = []\n"),
  "lib/src/lib.rs": "",
  "crates/one/Cargo.toml": ONE,
  "crates/one/src/lib.rs": "//! One.\n#![allow(\n    dead_code\n)]\n\nmod part;\n",
  "crates/one/src/part.rs": "",
  "crates/two/Cargo.toml": TWO,
  "crates/two/src/main.rs": "/// Starts.\nfn main() {}\n",
};

/** A repository with a workspace, to run the script in. */
class Workspace {
  private constructor(readonly temp: Temp, readonly folder: string) {}

  static async of(temp: Temp): Promise<Workspace> {
    const folder = await temp.repo("project");
    await temp.commit(folder, FILES);
    return new Workspace(temp, folder);
  }

  hack(...args: readonly string[]): Promise<string> {
    return this.temp.run(this.folder, ...this.temp.script(SCRIPT, ...args));
  }

  refused(...args: readonly string[]): Promise<string> {
    return this.temp.fails(this.folder, ...this.temp.script(SCRIPT, ...args));
  }

  cargo(...args: readonly string[]): Promise<string> {
    return this.temp.run(this.folder, "cargo", ...args);
  }

  git(...args: readonly string[]): Promise<string> {
    return this.temp.git(this.folder, ...args);
  }

  commit(files: Files): Promise<string> {
    return this.temp.commit(this.folder, files);
  }

  /** The file's text, with its line endings and any byte order mark. */
  text(path: string): string {
    const bytes = Deno.readFileSync(join(this.folder, path));
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  }

  has(path: string): boolean {
    return exists(join(this.folder, path));
  }

  async assertUnchanged(...paths: readonly string[]): Promise<void> {
    assert.equal(await this.git("status", "--porcelain", "--", ...paths), "");
  }

  /** What git for Windows writes when it checks out the manifest of the helper crate. */
  async checkoutOnWindows(): Promise<string> {
    await this.commit({});
    await this.git("config", "core.autocrlf", "true");
    await Deno.remove(join(this.folder, HELPER));
    await this.git("checkout", "--", HELPER);
    return this.text(HELPER);
  }
}

function test(name: string, fn: (project: Workspace) => Promise<void>): void {
  Deno.test({
    name,
    ignore: !has("cargo-hakari"),
    fn: async () => {
      await using temp = await Temp.create();
      await fn(await Workspace.of(temp));
    },
  });
}

function withWindowsEndings(text: string): string {
  return text.replaceAll("\n", "\r\n");
}

test("it sets up a workspace that builds", async (project) => {
  assert.equal(await project.hack("--check"), "", "a project without the crate");

  assertIncludes(await project.hack(), "up to date");

  await project.hack("--check");
  await project.cargo("check", "-q", "--offline", "--workspace");
  assert.equal(project.text("crates/one/Cargo.toml"), `${ONE}\n${TABLE}\n${LINE}`);
  assert.equal(project.text("crates/two/Cargo.toml"), `${TWO}\n${TABLE}\n${LINE}`);
  const one = project.text("crates/one/src/lib.rs");
  assert(one.startsWith("//! One.\n#![allow(\n    dead_code\n)]\n\n// Cargo"), one);
  assert(one.endsWith(`${USE}\nmod part;\n`), one);
  const two = project.text("crates/two/src/main.rs");
  assert(two.endsWith(`${USE}\n/// Starts.\nfn main() {}\n`), two);
  await project.cargo("fmt", "--check", "-p", "two");
});

test("a second run changes nothing", async (project) => {
  await project.hack();
  await project.commit({});
  await project.hack();
  await project.assertUnchanged();
});

test("a new crate is named, then added", async (project) => {
  await project.hack();
  await project.commit({
    "crates/three/Cargo.toml": manifest("three", ANDROID),
    "crates/three/src/lib.rs": "",
  });
  const lock = project.text("Cargo.lock");
  assertIncludes(await project.refused("--check"), "just update-workspace-hack");
  assert.equal(project.text("Cargo.lock"), lock);

  await project.cargo("metadata", "-q", "--offline", "--format-version", "1");
  const said = await project.refused("--check");
  assertIncludes(said, "three");
  assertIncludes(said, "workspace_hack is out of date");

  await project.hack();
  await project.hack("--check");
  assertIncludes(project.text("crates/three/Cargo.toml"), LINE);
});

test("a line that a crate has is kept", async (project) => {
  await project.hack();
  const three = manifest("three", ANDROID + LINE);
  await project.commit({ "crates/three/Cargo.toml": three, "crates/three/src/lib.rs": USE });
  await project.hack();
  assert.equal(project.text("crates/three/Cargo.toml"), three);
  assert.equal(project.text("crates/three/src/lib.rs"), USE);
});

test("the line endings are kept", async (project) => {
  const paths = ["crates/one/Cargo.toml", "crates/one/src/lib.rs"];
  for (const path of paths) {
    await write(project.folder, { [path]: withWindowsEndings(project.text(path)) });
  }
  await project.hack();
  for (const path of paths) {
    const text = project.text(path);
    assertIncludes(text, "workspace_hack");
    assert.equal(text, withWindowsEndings(text.replaceAll("\r\n", "\n")), path);
  }
});

test("git for Windows keeps the line endings of the helper crate", async (project) => {
  await project.hack();
  assertLacks(await project.checkoutOnWindows(), "\r");
  await project.hack("--check");
});

test("a helper crate without attributes gets them", async (project) => {
  await project.hack();
  await Deno.remove(join(project.folder, ATTRIBUTES));
  await project.hack();
  assertLacks(await project.checkoutOnWindows(), "\r");
});

test("a helper crate with Windows line endings is repaired", async (project) => {
  await project.hack();
  await Deno.remove(join(project.folder, ATTRIBUTES));
  const before = project.text(HELPER);
  await write(project.folder, { [HELPER]: withWindowsEndings(before) });

  const said = await project.refused("--check");
  assertIncludes(said, `${HELPER} has Windows line endings`);
  assertIncludes(said, "just update-workspace-hack");

  await project.hack();
  assert.equal(project.text(HELPER), before);
  await project.hack("--check");
  assertLacks(await project.checkoutOnWindows(), "\r");
});

test("Windows line endings that cargo-hakari accepts pass", async (project) => {
  await project.hack();
  await write(project.folder, { [HELPER]: project.text(HELPER).replace("\n", "\r\n") });
  await project.hack("--check");
});

test("the attributes that the folder has are kept", async (project) => {
  await project.hack();
  // `cargo hakari init` writes the second one. Git ignores its `-crlf` if a file sets `text`.
  for (const rule of ["*.rs diff=rust", "Cargo.toml merge=binary -crlf"]) {
    await project.commit({ ".gitattributes": "* text=auto\n", [ATTRIBUTES]: rule });
    await project.hack();
    await project.hack();
    const text = project.text(ATTRIBUTES);
    assert(text.startsWith(`${rule}\n\n#`), text);
    assert.equal(text.split("eol=lf").length, 2, text);
    assertLacks(await project.checkoutOnWindows(), "\r");
  }
});

test("a folder that is not in the workspace is replaced", async (project) => {
  await project.commit({
    "Cargo.toml": WORKSPACE.replace('"crates/*"', '"crates/one", "crates/two"'),
    [HELPER]: manifest("other"),
  });
  await project.hack();
  assertIncludes(project.text(HELPER), 'name = "workspace_hack"');
  await project.hack("--check");
});

test("some systems build without it", async (project) => {
  await project.hack();
  const counts = {
    "x86_64-pc-windows-msvc": 2,
    "x86_64-unknown-linux-gnu": 2,
    "x86_64-unknown-linux-musl": 0,
    "aarch64-linux-android": 0,
    "aarch64-apple-ios": 0,
    "wasm32-unknown-unknown": 0,
  };
  for (const [system, count] of Object.entries(counts)) {
    const packages = ["-p", "one", "-p", "two"];
    const tree = await project.cargo("tree", "--offline", "--target", system, ...packages);
    assert.equal(tree.split("── workspace_hack").length - 1, count, system);
  }
});

test("the line goes after the head of the file", async (project) => {
  const body = "/// Starts.\nfn main() {}\n";
  const heads = [
    "",
    "\ufeff//! Two.\n",
    "#!/usr/bin/env run\n",
    "// A licence.\n\n",
    "/* A licence. /* Nested. */ */\n\n",
    "/*! Two. */\n",
    '#![doc = "]"]\n#![allow(dead_code /* ] */)] // ]\n',
    '#![doc = r#"a "] b"#]\n//! More.\n',
  ];
  for (const head of heads) {
    await project.commit({ "crates/two/src/main.rs": head + body });
    await project.hack();
    const code = project.text("crates/two/src/main.rs");
    assert(code.startsWith(head.replace(/\n+$/, "")), code);
    assert(code.endsWith(`${USE}\n${body}`), code);
    await project.cargo("check", "-q", "--offline", "-p", "two");
  }
});

test("a comment about the first item stays with it", async (project) => {
  for (const body of ["// Starts.\nfn main() {}\n", "/** Starts. */\nfn main() {}\n"]) {
    await project.commit({ "crates/two/src/main.rs": `\ufeff${body}` });
    await project.hack();
    const code = project.text("crates/two/src/main.rs");
    assert(code.startsWith("\ufeff// Cargo"), code);
    assert(code.endsWith(`${USE}\n${body}`), code);
  }
});

test("a crate that the settings leave out stays without it", async (project) => {
  await project.commit({
    "crates/three/Cargo.toml": manifest("three"),
    "crates/three/src/lib.rs": "",
    "crates/four/Cargo.toml": manifest("four", `${TABLE}\n\n[features]\na = []\n`),
    "crates/four/src/lib.rs": "//! Four.\n\nmod part;\n",
    "crates/four/src/part.rs": "",
  });
  await project.hack();
  assertIncludes(project.text("crates/three/Cargo.toml"), "workspace_hack");
  assertIncludes(project.text("crates/four/Cargo.toml"), "workspace_hack");

  const leftOut = '\n[final-excludes]\nworkspace-members = ["three", "four"]\n';
  await project.commit({ [SETTINGS]: project.text(SETTINGS) + leftOut });
  for (let run = 0; run < 2; run++) {
    await project.hack();
    await project.hack("--check");
    assert.equal(project.text("crates/three/Cargo.toml"), manifest("three"));
    assert.equal(project.text("crates/three/src/lib.rs"), "");
    const four = manifest("four", "\n[features]\na = []\n");
    assert.equal(project.text("crates/four/Cargo.toml"), four);
    assert.equal(project.text("crates/four/src/lib.rs"), "//! Four.\n\nmod part;\n");
  }

  await project.commit({
    "crates/three/Cargo.toml": manifest("three", `${TABLE}\n${LINE}`),
    "crates/three/src/lib.rs": USE,
  });
  assertIncludes(await project.refused(), "to delete by hand");
});

test("a crate that is left out gets its files back", async (project) => {
  const extra = '[dependencies]\nworkspace_hack-extra = { path = "../../lib", package = "lib" }\n';
  await project.commit({
    "crates/three/Cargo.toml": manifest("three"),
    "crates/three/src/lib.rs": "",
  });
  await project.hack();
  const settings = project.text(SETTINGS);
  const leftOut = '\n[final-excludes]\nworkspace-members = ["three"]\n';
  const codes = [
    "//! Docs only.\n",
    "\ufefffn a() {}\n",
    "\ufeff//! A.\n",
    "",
    "fn a() {}\n",
    "//! A.\r\n\r\nfn a() {}\r\n",
  ];
  for (const code of codes) {
    const three = manifest("three", extra);
    const before = code.includes("\r\n") ? withWindowsEndings(three) : three;
    for (const isByHand of [false, true]) {
      const shown = `${JSON.stringify(code)}, by hand: ${isByHand}`;
      await project.commit({
        [SETTINGS]: settings,
        "crates/three/Cargo.toml": before,
        "crates/three/src/lib.rs": code,
      });
      await project.hack();
      assertIncludes(project.text("crates/three/src/lib.rs"), "use workspace_hack");
      await project.commit({
        [SETTINGS]: settings + leftOut,
        ...(isByHand ? { "crates/three/Cargo.toml": before } : {}),
      });
      await project.hack();
      assert.equal(project.text("crates/three/Cargo.toml"), before, shown);
      assert.equal(project.text("crates/three/src/lib.rs"), code, shown);
    }
  }
});

test("the settings of another helper crate are kept", async (project) => {
  await project.commit({ [SETTINGS]: 'hakari-package = "my-hack"\n' });
  assertIncludes(await project.refused(), "my-hack");
  await project.assertUnchanged();

  await project.commit({ [SETTINGS]: "[final-excludes]\n" });
  assertIncludes(await project.refused(), 'lacks the line `hakari-package = "workspace_hack"`');
});

test("a key that is twice in the settings changes no crate", async (project) => {
  const twice = 'workspace-members = ["one"]\nworkspace-members = ["two"]\n';
  await project.commit({
    [SETTINGS]: `${NEW_SETTINGS}[final-excludes]\n${twice}`,
    "crates/three/Cargo.toml": manifest("three"),
    "crates/three/src/lib.rs": "",
    "crates/four/Cargo.toml": manifest("four"),
    "crates/four/src/lib.rs": "",
  });
  // The script looks for these words of cargo-hakari. If a new version has others, change both.
  assertIncludes(await project.refused(), "error deserializing Hakari config");
  await project.assertUnchanged("crates");
});

test("a crate that the settings leave out but the workspace lacks", async (project) => {
  const leftOut = '[final-excludes]\nworkspace-members = ["nope"]\n';
  await project.commit({ [SETTINGS]: NEW_SETTINGS + leftOut });
  assertIncludes(await project.refused(), 'leaves out "nope"');
  await project.assertUnchanged("crates");
});

test("settings that the TOML parser refuses change nothing", async (project) => {
  // Valid TOML, which the parser refuses because the second table contains the first one.
  const tables = '[[final-excludes.third-party]]\nname = "serde"\n' +
    '[final-excludes]\nworkspace-members = ["one"]\n';
  await project.commit({ [SETTINGS]: NEW_SETTINGS + tables });
  const said = await project.refused();
  assertIncludes(said, `${SETTINGS} cannot be read`);
  assertIncludes(said, "put [final-excludes] before [[final-excludes.third-party]]");
  await project.assertUnchanged();
});

test("nothing is changed when Cargo cannot read the result", async (project) => {
  // The same table in another spelling, which TOML does not allow twice.
  const table = TABLE.replaceAll('"', '\\"').replaceAll("'", '"');
  await project.commit({ "crates/two/Cargo.toml": manifest("two", `${table}\n`) });
  const said = await project.refused();
  assertIncludes(said, "the script restored them");
  assertIncludes(said, "crates");
  await project.assertUnchanged();
  assert(!project.has("crates/workspace_hack"));
  assert(!project.has(".config"));
});

test("Ctrl+C while the script writes restores the files", async (project) => {
  using port = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  // Cargo waits for the test once the script has written the files. Only the script handles Ctrl+C.
  await project.temp.standIn(
    "cargo",
    `
if ([...Deno.readDirSync("crates")].some(({ name }) => name === "workspace_hack")) {
  Deno.addSignalListener("SIGINT", () => {});
  const connection = await Deno.connect({ hostname: "127.0.0.1", port: ${port.addr.port} });
  await connection.read(new Uint8Array(1));
  Deno.exit(1);
}
const { code } = await new Deno.Command("cargo", { args: Deno.args }).spawn().status;
Deno.exit(code);
`,
  );
  assert.equal(await codeAfterCtrlC(project, port), 130);
  await project.assertUnchanged();
  assert(!project.has("crates/workspace_hack"));
  assert(!project.has(".config"));
});

/** What the script returns when the user presses Ctrl+C once something connects to the port. */
async function codeAfterCtrlC(project: Workspace, port: Deno.TcpListener): Promise<number> {
  const script = project.temp.script(SCRIPT);
  const presser = join(PROGRAMS, "press_ctrl_c.ts");
  // On Windows, only a program in the same console can press Ctrl+C.
  const [name, ...args]: Command = ON_WINDOWS
    ? [Deno.execPath(), "run", "-A", "--no-config", presser, ...script]
    : script;
  // `windowsHide` gives the program a console of its own, without a window. Deno.Command cannot.
  const started = spawn(name, args, {
    cwd: project.folder,
    env: project.temp.env,
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  let said = "";
  started.stdout.on("data", (part: Uint8Array) => said += new TextDecoder().decode(part));
  const ended = new Promise<number | null>((resolve) => started.once("close", resolve));
  try {
    const tooEarly = ended.then(() => assert.fail(`the script ended before Ctrl+C: ${said}`));
    using _connection = await Promise.race([port.accept(), tooEarly]);
    assert.notEqual(await project.git("status", "--porcelain"), "", "the script wrote nothing");
    if (ON_WINDOWS) started.stdin.end("x");
    else started.kill("SIGINT");
    const code = await ended;
    return ON_WINDOWS ? Number(said) : code ?? -1;
  } finally {
    started.kill();
    await ended;
  }
}

test("the helper crate stays inside the workspace", async (project) => {
  await project.commit({
    "Cargo.toml": `${manifest("root")}[workspace]\nmembers = ["one"]\n`,
    "src/lib.rs": "",
    "one/Cargo.toml": manifest("one"),
    "one/src/lib.rs": "",
  });
  await project.hack();
  assert(project.has("workspace_hack/Cargo.toml"));
  assertIncludes(project.text("Cargo.toml"), '{ path = "workspace_hack" }');
});

/** Two crates in `tools`. */
const TOOLS = {
  "tools/a/Cargo.toml": manifest("a"),
  "tools/a/src/lib.rs": "",
  "tools/b/Cargo.toml": manifest("b"),
  "tools/b/src/lib.rs": "",
};
const TOOLS_MEMBERS = '[workspace]\nmembers = ["tools/a", "tools/b"]\n';

test("the helper crate is not in an excluded folder", async (project) => {
  const everything = `${TOOLS_MEMBERS}exclude = ["tools", "workspace_hack"]\n`;
  await project.commit({ "Cargo.toml": everything, ...TOOLS });
  assertIncludes(await project.refused(), "Change `exclude`");
  await project.assertUnchanged();

  await project.commit({ "Cargo.toml": `${TOOLS_MEMBERS}exclude = ["tools"]\n` });
  await project.hack();
  await project.hack("--check");
  assert(project.has("workspace_hack/Cargo.toml"));
  assert(!project.has("tools/workspace_hack"));
});

test("an excluded folder in a manifest that the TOML parser refuses", async (project) => {
  const shared = '[workspace.package]\nversion = "1.0.0"\n\n';
  await project.commit({
    "Cargo.toml": `${shared}${TOOLS_MEMBERS}exclude = ["tools"]\n`,
    ...TOOLS,
  });
  await project.hack();
  await project.hack("--check");
  assert(project.has("workspace_hack/Cargo.toml"));
  assert(!project.has("tools/workspace_hack"));
});

test("a crate may be beside the workspace", async (project) => {
  await project.commit({
    "main/Cargo.toml": '[workspace]\nmembers = ["a", "../beside"]\n',
    "main/a/Cargo.toml": manifest("a"),
    "main/a/src/lib.rs": "",
    "beside/Cargo.toml": manifest("beside", 'workspace = "../main"\n'),
    "beside/src/lib.rs": "",
  });
  const { temp, folder } = project;
  const said = await temp.run(join(folder, "main"), ...temp.script(SCRIPT));
  assertIncludes(said, "Changed ../beside/Cargo.toml");
  assertIncludes(said, "up to date");
});

test("the file that names the crate", async (project) => {
  const programs =
    '[features]\nx = []\n[[bin]]\nname = "a"\npath = "a.rs"\nrequired-features = ["x"]\n' +
    '[[bin]]\nname = "b"\npath = "b.rs"\n';
  await project.commit({
    "crates/two/Cargo.toml": manifest("two", programs),
    "crates/two/a.rs": "fn main() {}\n",
    "crates/two/b.rs": "fn main() {}\n",
    "crates/three/Cargo.toml": manifest("three"),
    "crates/three/tests/it.rs": "",
  });
  await project.git("rm", "-q", "-r", "crates/two/src");
  await project.hack();
  assertIncludes(project.text("crates/two/b.rs"), "use workspace_hack");
  assertLacks(project.text("crates/two/a.rs"), "use workspace_hack");
  assertIncludes(project.text("crates/three/tests/it.rs"), "use workspace_hack");
});

test("a single crate does not need it", async (project) => {
  await project.git("rm", "-q", "-r", "crates/two");
  assertIncludes(await project.refused(), "single crate");
  assert(!project.has("crates/workspace_hack"));
});

test("a crate that is left alone is told what to delete", async (project) => {
  await project.hack();
  const leftOut = '\n[final-excludes]\nworkspace-members = ["two"]\n';
  await project.commit({ [SETTINGS]: project.text(SETTINGS) + leftOut });
  assertIncludes(await project.refused(), `Delete workspace_hack, ${SETTINGS}`);
});

Deno.test({
  name: "Cargo reads the shared settings",
  ignore: !HAS_CARGO,
  fn: async () => {
    await using temp = await Temp.create();
    const folder = await temp.repo("project");
    await cp(join(ROOT, "standards"), join(folder, "docs/standards"), { recursive: true });
    await temp.commit(folder, {
      "Cargo.toml": manifest("tiny"),
      "src/main.rs": 'fn main() {\n    println!("{}", env!("CLIPPY_CONF_DIR"));\n}\n',
      ".cargo/config.toml": 'include = ["../docs/standards/rust/cargo_config.toml"]\n',
    });
    delete temp.env.CLIPPY_CONF_DIR;
    const { output, errors } = await temp.ran(folder, ["cargo", "run", "-v", "--offline"]);
    assertIncludes(errors, "debuginfo=line-tables-only");
    assert(exists(resolve(folder, output, "clippy.toml")), `${output}\n${errors}`);
  },
});
