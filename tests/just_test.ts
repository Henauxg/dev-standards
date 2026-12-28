import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { delimiter, join } from "node:path";

import {
  assertIncludes,
  assertLacks,
  exists,
  fields,
  type Files,
  has,
  HAS_CARGO,
  ON_WINDOWS,
  ROOT,
  Temp,
  write,
} from "./repos.ts";

const PYTHON_IMPORT = "import 'docs/standards/just/python.just'\n";
const TYPESCRIPT_IMPORT = "import 'docs/standards/just/typescript.just'\n";
const IMPORT = "import 'docs/standards/just/rust.just'\n\ndefault:\n    @just --list\n";
const TINY = '[package]\nname = "tiny"\nversion = "0.1.0"\nedition = "2024"\n';
/** Those that the TypeScript standard asks for. */
const COMPILER_OPTIONS: Readonly<Record<string, boolean>> = {
  exactOptionalPropertyTypes: true,
  noFallthroughCasesInSwitch: true,
  noImplicitReturns: true,
  noUncheckedIndexedAccess: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
};
const HAS_JUST = has("just");
const HAS_UV = has("uv");

/** A project's `deno.json`, which keeps Deno away from the copied files and the web pages. */
function denoSettings(compilerOptions: Readonly<Record<string, boolean>>): string {
  const exclude = ["docs/standards", "web"];
  return JSON.stringify({ exclude, fmt: { include: ["**/*.ts"] }, compilerOptions });
}

/** What the standard allows, though a lint is about it. */
const ALLOWED = `
use std::time::Duration;

#[derive(Clone, Copy)]
pub enum Shape {
    Round,
    Square,
}

impl Shape {
    pub fn sides(self) -> u32 {
        use Shape::*;
        match self {
            Round => 0,
            Square => 4,
        }
    }
}

pub fn left(limit: Duration, spent: Duration) -> Duration {
    limit.saturating_sub(spent)
}

mod shapes {
    pub fn area() -> u32 {
        1
    }
}

#[cfg_attr(not(test), expect(clippy::wildcard_imports, reason = "a sample"))]
use shapes::*;

pub fn twice() -> u32 {
    area() * 2
}

#[expect(clippy::indexing_slicing, reason = "an array of three has a first item")]
pub fn first(items: &[u8; 3], at: usize) -> u8 {
    items[at % 3]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_counts() {
        let sides = [Shape::Square.sides()];
        assert_eq!(sides[0], *[4, 5].first().unwrap());
    }
}
`;

/** As the standard says for the files under `tests/`: Clippy checks their helpers in a workspace. */
const ALLOWED_TESTS = `
#![cfg(test)]

mod support;

fn helper(items: &[u8]) -> u8 {
    if items.len() > 9 {
        panic!("too many");
    }
    items[0] + *items.first().unwrap() + support::last(items)
}

#[test]
fn it_adds() {
    assert_eq!(helper(&[1]), 3);
}
`;

const ALLOWED_SUPPORT = `
pub fn last(items: &[u8]) -> u8 {
    *items.last().expect("an item")
}
`;

/** Each lint of the standard at least once, and some of the functions it bans. */
const FORBIDDEN = `
mod folder;

use std::collections::*;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

#[allow(clippy::len_zero)]
pub fn silenced(map: &HashMap<u8, u8>) -> bool {
    map.len() == 0
}

pub fn panics(at: usize, items: &[u8]) -> u8 {
    match at {
        0 => todo!(),
        1 => unimplemented!(),
        2 => unreachable!(),
        3 => panic!("no"),
        4 => *items.first().unwrap(),
        5 => *items.first().expect("no"),
        _ => items[at],
    }
}

pub fn left(limit: Duration, spent: Duration) -> Duration {
    limit - spent
}

pub fn save(is_damaged: bool, may_replace: bool) -> bool {
    is_damaged && may_replace
}

pub fn named(name: &Option<String>) -> bool {
    name.is_some()
}

pub fn show(items: &[u8]) {
    items.iter().for_each(|item| println!("{item}"));
}

pub fn read(at: &u8) -> u8 {
    unsafe { std::ptr::read(at) }
}

pub fn banned(count: &Mutex<u8>) -> u8 {
    let _ = std::panic::catch_unwind(|| 1);
    let _ = std::env::set_current_dir("/");
    *count.lock().unwrap_or_else(PoisonError::into_inner)
}
`;

/** A project with a copy of the standards. */
class Project {
  private constructor(readonly temp: Temp, readonly folder: string) {}

  static async of(temp: Temp): Promise<Project> {
    const project = new Project(temp, await temp.repo("project"));
    await cp(join(ROOT, "standards"), join(project.folder, "docs/standards"), { recursive: true });
    await project.commit({ "justfile": IMPORT, "sub/file": "" });
    // The tools must be in the caches already. Without these, they could use the network.
    Object.assign(temp.env, { RUSTC_WRAPPER: "", CARGO_NET_OFFLINE: "true", UV_OFFLINE: "1" });
    return project;
  }

  get env(): Record<string, string> {
    return this.temp.env;
  }

  /** The folders where programs are looked for. */
  get programs(): readonly string[] {
    return (this.env[this.pathName] ?? "").split(delimiter);
  }

  set programs(folders: readonly string[]) {
    this.env[this.pathName] = folders.join(delimiter);
  }

  /** Windows usually writes it `Path`. */
  private get pathName(): string {
    return Object.keys(this.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  }

  commit(files: Files): Promise<string> {
    return this.temp.commit(this.folder, files);
  }

  write(files: Files): Promise<void> {
    return write(this.folder, files);
  }

  text(path: string): string {
    return Deno.readTextFileSync(join(this.folder, path));
  }

  git(...args: readonly string[]): Promise<string> {
    return this.temp.git(this.folder, ...args);
  }

  just(...args: readonly string[]): Promise<string> {
    return this.temp.run(this.folder, "just", ...args);
  }

  refused(...args: readonly string[]): Promise<string> {
    return this.temp.fails(this.folder, "just", ...args);
  }

  /** What the recipe printed, with its errors, whether it fails or not. */
  async either(...args: readonly string[]): Promise<string> {
    const { output, errors } = await this.temp.ran(this.folder, ["just", ...args]);
    return `${output}\n${errors}`;
  }

  /** The commands of a recipe, which just prints as errors. */
  async wouldRun(recipe: readonly string[], wrapper = "sccache"): Promise<string[]> {
    const { RUSTC_WRAPPER: before = "" } = this.env;
    this.env.RUSTC_WRAPPER = wrapper;
    const { code, errors } = await this.temp.ran(this.folder, ["just", "--dry-run", ...recipe]);
    this.env.RUSTC_WRAPPER = before;
    assert.equal(code, 0, errors);
    return errors === "" ? [] : errors.split("\n");
  }

  async wouldRunText(recipe: string): Promise<string> {
    return (await this.wouldRun([recipe])).join("\n");
  }
}

interface Needs {
  /** Whether what the test needs is installed. */
  readonly when?: boolean;
}

function test(name: string, fn: (project: Project) => Promise<void>, needs: Needs = {}): void {
  Deno.test({
    name,
    ignore: !HAS_JUST || needs.when === false,
    fn: async () => {
      await using temp = await Temp.create();
      await fn(await Project.of(temp));
    },
  });
}

function twoWords(line: string): string {
  return line.split(" ").slice(0, 2).join(" ");
}

/** Whether the folder has the program, under one of the names that Windows starts. */
function holds(folder: string, program: string): boolean {
  return ["", ".exe", ".cmd"].some((end) => exists(join(folder, program + end)));
}

/** Writes a program that Windows starts by the first file, and other systems by the second. */
async function writeProgram(
  folder: string,
  name: string,
  { windows, others }: { readonly windows: string; readonly others: string },
): Promise<void> {
  await Deno.mkdir(folder, { recursive: true });
  await Deno.writeTextFile(join(folder, `${name}.cmd`), windows);
  await Deno.writeTextFile(join(folder, name), others, { mode: 0o755 });
}

test("check runs every shared check", async (project) => {
  const commands = (await project.wouldRun(["check"])).map(twoWords);
  assert.deepEqual(commands, ["cargo +nightly", "cargo clippy", "cargo doc", "cargo test"]);
});

test("a merge checks all but the docs and the tests", async (project) => {
  const commands = (await project.wouldRun(["check-merge"])).map(twoWords);
  assert.deepEqual(commands, ["cargo +nightly", "cargo clippy"]);
});

test("only a project with the helper crate checks it", async (project) => {
  const command = "docs/standards/rust/workspace_hack.ts --check";
  for (const recipe of ["check", "check-merge"]) {
    assertLacks(await project.wouldRunText(recipe), command);
  }
  await project.commit({ ".config/hakari.toml": "" });
  for (const recipe of ["check", "check-merge"]) {
    assertIncludes(await project.wouldRunText(recipe), command);
  }
});

test("only a project with migrations checks and formats them", async (project) => {
  const script = "docs/standards/databases/migrations.ts";
  const recipes = { "check": " --check", "check-merge": " --check", "fmt": "" };
  for (const recipe of Object.keys(recipes)) {
    assertLacks(await project.wouldRunText(recipe), script);
  }

  const own = '\nmigrations := "db/one db/two"\nsql_dialect := "postgres"\n';
  for (const more of ["", "\nfmt: fmt-rust\n\ncheck-merge: fmt-check clippy\n"]) {
    await project.commit({ "justfile": IMPORT + own + more });
    for (const [recipe, option] of Object.entries(recipes)) {
      const command = `${script}${option} --dialect postgres db/one db/two`;
      assertIncludes(await project.wouldRunText(recipe), command);
    }
  }
});

test("the recipe runs the script of the migrations", async (project) => {
  await project.commit({
    "justfile": `${IMPORT}\nmigrations := "migrations"\n`,
    "migrations/0001_a.sql": "SELECT 1;\n",
  });
  assertIncludes(await project.just("fmt-migrations"), "are not formatted");
});

test("the recipes use sccache where it is installed", async (project) => {
  const deno = `${ON_WINDOWS ? "& " : ""}'${Deno.execPath()}'`;
  await project.commit({
    "justfile": `${IMPORT}\nshow:\n    @${deno} run --no-config --allow-env show.ts\n`,
    "show.ts": 'console.log(JSON.stringify(Deno.env.get("RUSTC_WRAPPER") ?? null));\n',
  });
  // By its path, because the folder of sccache may have it too.
  const folder = project.programs.find((folder) => holds(folder, "just")) ?? "";
  const show = (): Promise<string> =>
    project.temp.run(project.folder, join(folder, "just"), "show");
  const without = project.programs.filter((folder) => !holds(folder, "sccache"));
  project.programs = without;
  delete project.env.RUSTC_WRAPPER;
  assert.equal(await show(), '""');

  const { tools } = project.temp;
  await writeProgram(tools, "sccache", { windows: "", others: "#!/bin/sh\n" });
  project.programs = [tools, ...without];
  assertIncludes(await show(), "sccache");

  for (const chosen of ["", "mine"]) {
    project.env.RUSTC_WRAPPER = chosen;
    assert.equal(await show(), JSON.stringify(chosen));
  }
});

test("a build goes on when the server of sccache ends", async (project) => {
  const name = "SCCACHE_IGNORE_SERVER_IO_ERROR";
  delete project.env[name];
  assert.equal(await project.just("--evaluate", name), "1");
});

test("worktrees share the libraries in the cache", async (project) => {
  const variables = {
    SCCACHE_BASEDIRS_GIT_ROOT: "true",
    SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS: "CARGO_MANIFEST_DIR,CARGO_MANIFEST_PATH",
  };
  for (const [name, value] of Object.entries(variables)) {
    delete project.env[name];
    assert.equal(await project.just("--evaluate", name), value);
    project.env[name] = "mine";
    assert.equal(await project.just("--evaluate", name), "mine");
  }
});

test("a build without sccache says so once", async (project) => {
  for (const [wrapper, count] of [["", 1], ["sccache", 0]] as const) {
    const recipes = [
      [["check"], count],
      [["test-crate", "tiny"], count],
      [["fmt"], 0],
    ] as const;
    for (const [recipe, times] of recipes) {
      const commands = (await project.wouldRun(recipe, wrapper)).join("\n");
      const said = commands.split("sccache is not installed").length - 1;
      assert.equal(said, times, `${recipe.join(" ")} with RUSTC_WRAPPER="${wrapper}"`);
    }
  }
});

test("one crate's tests", async (project) => {
  const commands = await project.wouldRun(["test-crate", "tiny"]);
  assert.deepEqual(commands, ["cargo test -q -p tiny --all-features --locked"]);
});

test("the project's recipes and variables replace the shared ones", async (project) => {
  const own = 'cargo_scope := "--workspace"\ncargo_fmt := "cargo fmt"\n\n' +
    "check: check-rust check-links\n\ncheck-links:\n    own links\n\ntest:\n    own tests\n";
  await project.commit({ "justfile": `${IMPORT}\n${own}` });

  const commands = await project.wouldRun(["check"]);
  assert.equal(commands[0], "cargo fmt --all -- --check");
  const [, clippy = ""] = commands;
  assert(clippy.startsWith("cargo clippy -q --workspace --all-targets "), clippy);
  assert.deepEqual(commands.slice(-2), ["own tests", "own links"]);
});

test("every recipe says what it does", async (project) => {
  const listed = (await project.just("--list")).split("\n").slice(1);
  const undescribed = listed.filter((line) => !line.includes("#"))
    .map((line) => line.trim().split(/\s+/)[0]);
  assert.deepEqual(undescribed, ["default"]);
});

test("update-standard runs from any folder", async (project) => {
  // This repository stands for the one on GitHub.
  const source = await project.temp.repo("source");
  await project.temp.commit(source, { "standards/develop.md": "rules\n" });
  Object.assign(project.env, {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${source.replaceAll("\\", "/")}.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/Henauxg/dev-standards",
  });

  const sub = join(project.folder, "sub");
  const said = await project.temp.fails(sub, "just", "update-standard", "no-such-ref");
  assertIncludes(said, "no-such-ref");
  assertIncludes(said, "dev-standards: ");
});

test("Python code joins the shared recipes", async (project) => {
  const own = "\ncheck: check-rust check-python\n\nfmt: fmt-rust fmt-python\n" +
    "\ncheck-merge: fmt-check clippy check-python\n";
  await project.commit({ "justfile": PYTHON_IMPORT + IMPORT + own });
  const recipes = { "check": "ty check", "check-merge": "ty check", "fmt": "ruff" };
  for (const [recipe, python] of Object.entries(recipes)) {
    const commands = await project.wouldRunText(recipe);
    assertIncludes(commands, "cargo +nightly fmt");
    assertIncludes(commands, python);
  }
});

test("TypeScript code joins the shared recipes", async (project) => {
  const own = "\ncheck: check-ts check-rust\n\nfmt: fmt-rust fmt-ts\n" +
    "\ncheck-merge: check-ts fmt-check clippy\n";
  await project.commit({ "justfile": TYPESCRIPT_IMPORT + IMPORT + own, "deno.json": "{}\n" });
  const recipes = {
    "check": "deno check --quiet --frozen",
    "check-merge": "deno lint",
    "fmt": "deno fmt --quiet",
  };
  for (const [recipe, deno] of Object.entries(recipes)) {
    const commands = await project.wouldRunText(recipe);
    assertIncludes(commands, "cargo +nightly fmt");
    assertIncludes(commands, deno);
  }
});

test("TypeScript code is checked beside Rust code", async (project) => {
  await project.commit({
    "justfile": TYPESCRIPT_IMPORT + IMPORT,
    "tool.ts": "export const count = 2;\n",
    // The settings must keep Deno away from these two files.
    "page.md": "* one\n",
    "web/page.ts": "document.title = 1\n",
  });
  for (const recipe of ["check-ts", "fmt-ts"]) {
    assertIncludes(await project.refused(recipe), "add a deno.json");
  }

  await project.commit({ "deno.json": denoSettings(COMPILER_OPTIONS) });
  await project.just("check-ts");
  assert.equal(await project.git("status", "--porcelain"), "");

  const mistakes = {
    "not formatted": "export const count = 1\n",
    "no-explicit-any": 'export const count: any = "";\n',
    "eqeqeq": "export const isOne = (count: number): boolean => count == 1;\n",
    "not assignable": 'export const count: number = "";\n',
  };
  project.env.NO_COLOR = "1";
  for (const [name, code] of Object.entries(mistakes)) {
    await project.write({ "tool.ts": code });
    assertIncludes(await project.refused("check-ts"), name);
  }

  await project.write({ "tool.ts": "export const count = 1\n" });
  await project.just("fmt-ts");
  assert.equal(project.text("tool.ts"), "export const count = 1;\n");
  assert.equal(await project.git("status", "--porcelain"), "M tool.ts");
});

test("a project's own settings can turn lint rules off and on", async (project) => {
  const settings = {
    ...fields(JSON.parse(denoSettings(COMPILER_OPTIONS))),
    lint: { rules: { exclude: ["eqeqeq"], include: ["no-console"] } },
  };
  await project.commit({
    "justfile": TYPESCRIPT_IMPORT + IMPORT,
    "deno.json": JSON.stringify(settings),
    "tool.ts": "export const isOne = (count: number): boolean => count == 1;\n",
  });
  await project.just("check-ts");
  await project.write({ "tool.ts": "console.log(1);\n" });
  assertIncludes(await project.refused("check-ts"), "no-console");
});

test("the settings need each compiler option of the TypeScript standard", async (project) => {
  await project.commit({ "justfile": TYPESCRIPT_IMPORT + IMPORT, "tool.ts": "export {};\n" });
  for (const option of Object.keys(COMPILER_OPTIONS)) {
    const { [option]: _, ...others } = COMPILER_OPTIONS;
    await project.write({ "deno.json": denoSettings(others) });
    assertIncludes(await project.refused("check-ts"), `deno.json needs "${option}": true`);
  }

  await project.write({ "deno.json": denoSettings({ ...COMPILER_OPTIONS, strict: false }) });
  assertIncludes(await project.refused("check-ts"), 'deno.json must not turn off "strict"');

  // Deno also reads settings with comments, under another name.
  await Deno.remove(join(project.folder, "deno.json"));
  await project.write({ "deno.jsonc": `// ours\n${denoSettings(COMPILER_OPTIONS)}` });
  await project.just("check-ts");
});

test("the compiler options are those at the project's root", async (project) => {
  await project.commit({
    "justfile": TYPESCRIPT_IMPORT + IMPORT,
    "deno.json": denoSettings(COMPILER_OPTIONS),
    "docs/deno.json": "{}\n",
    "tool.ts": "export {};\n",
  });
  // PowerShell and sh do not write an apostrophe between quotes in the same way.
  const folder = join(project.temp.path, "o'project");
  await Deno.rename(project.folder, folder);
  await project.temp.run(folder, "just", "check-ts");

  await write(folder, { "deno.json": "{}\n", "docs/deno.json": denoSettings(COMPILER_OPTIONS) });
  assertIncludes(await project.temp.fails(folder, "just", "check-ts"), "deno.json needs");
});

test("Deno knows each lint rule of the TypeScript standard", async (project) => {
  const said = await project.temp.run(project.folder, "deno", "lint", "--rules", "--json");
  const { rules } = fields(JSON.parse(said));
  assert(Array.isArray(rules));
  const known = new Map(rules.map(fields).map(({ code, tags }) => [code, tags]));
  const list = await Deno.readTextFile(join(ROOT, "standards/typescript/lint_rules.txt"));
  const names = list.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
  assert(names.length > 0);
  for (const name of names) {
    const tags = known.get(name);
    assert(Array.isArray(tags), `${name} is unknown`);
    assert(!tags.includes("recommended"), `${name} is recommended already`);
  }
});

test("the Python recipes alone name the Python to run", async (project) => {
  await project.commit({ "justfile": `${PYTHON_IMPORT}\nshow:\n    {{ python }} tool.py\n` });
  assert.match(await project.wouldRunText("show"), /^python3? tool\.py$/);
});

test("a Nix shell names the folder of the Python tools", async (project) => {
  await project.commit({ "justfile": PYTHON_IMPORT + IMPORT });
  for (
    const [given, start] of [["", ".python-tools/"], ["nix/tools/bin", "nix/tools/bin/"]] as const
  ) {
    project.env.PYTHON_TOOLS = given;
    for (const [recipe, count] of [["check-python", 5], ["fmt-python", 2]] as const) {
      const commands = await project.wouldRun([recipe]);
      const installs = commands.filter((line) => line.startsWith("uv sync "));
      assert.equal(installs.length, given === "" ? 1 : 0);
      const tools = commands.filter((line) => line.startsWith(start));
      assert.equal(tools.length, count);
      assert.equal(commands.length, installs.length + tools.length);
    }
  }
});

test("the Python recipes run in a path with an apostrophe", async (project) => {
  await project.commit({ "justfile": PYTHON_IMPORT + IMPORT, "tool.py": "one = 1\n" });
  const folder = join(project.temp.path, "o'project");
  await Deno.rename(project.folder, folder);
  await project.temp.run(folder, "just", "check-python");
  await project.temp.run(folder, "just", "fmt-python");
}, { when: HAS_UV || Boolean(Deno.env.get("PYTHON_TOOLS")) });

test("the user's environments do not disturb the Python tools", async (project) => {
  await project.commit({
    "justfile": PYTHON_IMPORT + IMPORT,
    "tool.py": "import own\n\nprint(own)\n",
  });
  await project.temp.run(project.folder, "uv", "venv", "-q", ".venv");
  const lib = join(project.folder, ".venv", ON_WINDOWS ? "Lib" : "lib");
  // Other systems have a folder in between, with the version of Python.
  const [first] = Deno.readDirSync(lib);
  assert(first !== undefined);
  const version = ON_WINDOWS ? "" : first.name;
  await Deno.writeTextFile(join(lib, version, "site-packages/own.py"), "");
  const other = join(project.temp.path, "other");
  Object.assign(project.env, {
    PYTHON_TOOLS: "",
    UV_DEFAULT_INDEX: "https://mirror.invalid/simple",
    UV_EXCLUDE_NEWER: "2026-01-01",
    UV_PROJECT_ENVIRONMENT: other,
  });
  // ty prefers an active environment to the project's own.
  delete project.env.VIRTUAL_ENV;
  delete project.env.CONDA_PREFIX;
  // ty also finds the project's own packages.
  await project.just("check-python");
  assert(!exists(other));
}, { when: HAS_UV });

test("Python code is checked beside Rust code", async (project) => {
  const good = "import sys\n\nprint(sys.argv)\n";
  const assertion = 'assert len("a") == 1\n';
  await project.commit({
    "justfile": PYTHON_IMPORT + IMPORT,
    "tool.py": good,
    "tests/tool.py": assertion,
    "test_tool.py": assertion,
    "tool_test.py": assertion,
    "conftest.py": assertion,
  });
  await project.just("check-python");
  assert.equal(await project.git("status", "--porcelain"), "");

  const mistakes: readonly (readonly [string, string])[] = [
    ["unannotated-parameter", "def one(n) -> int:\n    return 1\n"],
    ["unspecified-encoding", 'from pathlib import Path\n\nprint(Path("x").read_text())\n'],
    ["banned-api", "from typing import Any\n\nnames: Any = 1\n"],
    ["missing-type-argument", "def one(n: list) -> int:\n    return len(n)\n"],
    ["assert", "import sys\n\nassert sys.argv\n"],
    ...["linux", "darwin", "win32"].map((system) =>
      [
        "invalid-assignment",
        `import sys\n\nif sys.platform == "${system}":\n    n: int = ""\n`,
      ] as const
    ),
  ];
  for (const [rule, code] of mistakes) {
    await project.commit({ "tool.py": code });
    const said = await project.either("check-python");
    assertIncludes(said, rule);
    assertIncludes(said.toLowerCase(), "error: recipe `check-python` failed");
  }

  await project.commit({ "tool.py": "import sys\nimport os\nprint( os.name,sys.argv )\n" });
  await project.just("fmt-python");
  assert.equal(project.text("tool.py"), "import os\nimport sys\n\nprint(os.name, sys.argv)\n");
}, { when: HAS_UV || Boolean(Deno.env.get("PYTHON_TOOLS")) });

test("a warning fails the docs and Clippy", async (project) => {
  const code = "//! Tiny.\n\n/// Adds one.\npub fn one(n: u32) -> u32 {\n    n + 1\n}\n";
  await project.commit({ "Cargo.toml": TINY, "src/lib.rs": code });
  await project.temp.run(project.folder, "cargo", "generate-lockfile", "-q");
  await project.just("docs");
  await project.just("clippy");

  await project.commit({ "src/lib.rs": code.replace("one.", "[`gone`].") });
  assertIncludes(await project.refused("docs"), "unresolved link");
  await project.commit({ "src/lib.rs": code.replace("n + 1", "return n + 1;") });
  assertIncludes(await project.refused("clippy"), "needless_return");
}, { when: HAS_CARGO });

test("Clippy has the standard's lints", async (project) => {
  project.env.CLIPPY_CONF_DIR = join(ROOT, "standards/rust");
  await project.commit({
    "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\nresolver = "3"\n',
    "crates/tiny/Cargo.toml": TINY,
    "crates/tiny/src/lib.rs": ALLOWED,
    "crates/tiny/tests/whole.rs": ALLOWED_TESTS,
    "crates/tiny/tests/support/mod.rs": ALLOWED_SUPPORT,
  });
  await project.temp.run(project.folder, "cargo", "generate-lockfile", "-q");
  await project.just("clippy");

  await project.commit({
    "crates/tiny/src/lib.rs": FORBIDDEN,
    "crates/tiny/src/folder/mod.rs": "",
  });
  const said = await project.refused("clippy");
  const lints = Deno.readTextFileSync(join(ROOT, "standards/rust/lints.txt")).trim().split(/\s+/);
  for (const lint of lints) assertIncludes(said, `\`-D clippy::${lint.replaceAll("_", "-")}\``);
  const banned = ["panic::catch_unwind", "sync::PoisonError::into_inner", "env::set_current_dir"];
  for (const name of banned) assertIncludes(said, `disallowed method \`std::${name}\``);
}, { when: HAS_CARGO });

test("an older Rust fails Clippy", async (project) => {
  const { tools } = project.temp;
  project.programs = [tools, ...project.programs];
  const install = (version: string): Promise<void> =>
    writeProgram(tools, "cargo", {
      windows: `@echo cargo ${version}\n`,
      others: `#!/bin/sh\necho cargo ${version}\n`,
    });
  for (const version of ["1.9.0", "1.99.1"]) {
    await install(version);
    assertIncludes(await project.refused("clippy"), "rustup update stable");
  }
  await install("1.100.0");
  assertIncludes(await project.just("clippy"), "cargo 1.100.0");
});

test("an unused dependency fails Clippy", async (project) => {
  await project.commit({
    "Cargo.toml": `${TINY}\n[dependencies]\ndep = { path = "dep" }\n`,
    "src/lib.rs": "",
    "dep/Cargo.toml": TINY.replace("tiny", "dep"),
    "dep/src/lib.rs": "",
  });
  await project.temp.run(project.folder, "cargo", "generate-lockfile", "-q");
  assertIncludes(await project.refused("clippy"), "unused dependency `dep`");

  await project.commit({ "src/lib.rs": "use dep as _;\n" });
  await project.just("clippy");
}, { when: HAS_CARGO });
