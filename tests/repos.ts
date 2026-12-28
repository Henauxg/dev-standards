/** Throwaway git repositories, and the scripts run in them. */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";

import { isRecord } from "../skills/shared/commands.ts";

export const ROOT = join(import.meta.dirname ?? "", "..");
export const PROGRAMS = join(ROOT, "tests/programs");
export const ON_WINDOWS = Deno.build.os === "windows";
const SECONDS = 300;

/** Whether the program can be started. A test that needs it passes `ignore: !HAS_CARGO`. */
export function has(program: string): boolean {
  const command = new Deno.Command(program, {
    args: ["--version"],
    stdout: "null",
    stderr: "null",
  });
  try {
    // These programs only print their version, so they need no time limit. `outputSync` would ignore
    // one.
    return command.outputSync().success;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

export const HAS_CARGO = has("cargo");

/** A crate's manifest, with the local crates it depends on. */
export function crate(name: string, ...local: readonly string[]): string {
  const needs = local.map((one) => `${one} = { path = "../${one}" }\n`).join("");
  return `[package]\nname = "${name}"\nedition = "2024"\n\n[dependencies]\n${needs}`;
}

export type Files = Readonly<Record<string, string>>;
export type Command = readonly [string, ...string[]];

export interface Ended {
  readonly code: number;
  readonly output: string;
  readonly errors: string;
}

/** A temporary folder, deleted at the end of the test: `await using temp = await Temp.create()`. */
export class Temp implements AsyncDisposable {
  /** The environment of the commands, which has nothing of the user's git settings. */
  readonly env: Record<string, string>;
  readonly tools: string;

  protected constructor(readonly path: string) {
    this.tools = join(path, "tools");
    const kept = Object.entries(Deno.env.toObject()).filter(([name]) => !name.startsWith("GIT_"));
    this.env = {
      ...Object.fromEntries(kept),
      GIT_CONFIG_GLOBAL: ON_WINDOWS ? "NUL" : "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
  }

  static async create(): Promise<Temp> {
    return new Temp(await newFolder());
  }

  async [Symbol.asyncDispose](): Promise<void> {
    let last: unknown;
    // Windows keeps a folder for a moment after the last program in it ended.
    for (let left = 20; left > 0; left--) {
      try {
        await Deno.remove(this.path, { recursive: true });
        return;
      } catch (error) {
        if (error instanceof Deno.errors.NotFound) return;
        last = error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    console.error(`${this.path} could not be deleted: ${last}`);
  }

  /** What the command printed and its exit code, whatever they are. */
  async ran(folder: string, [name, ...args]: Command): Promise<Ended> {
    const limit = AbortSignal.timeout(SECONDS * 1000);
    const options = { args, cwd: folder, env: this.env, clearEnv: true, signal: limit } as const;
    const done = await new Deno.Command(name, { ...options, stdin: "null" }).output();
    assert(!limit.aborted, `${name} ${args.join(" ")} took more than ${SECONDS} seconds`);
    const text = (bytes: Uint8Array): string =>
      new TextDecoder().decode(bytes).replaceAll("\r\n", "\n").trim();
    return { code: done.code, output: text(done.stdout), errors: text(done.stderr) };
  }

  /** What the command printed. It must succeed. */
  async run(folder: string, ...command: Command): Promise<string> {
    const { code, output, errors } = await this.ran(folder, command);
    assert.equal(code, 0, `${command.join(" ")}\n${output}\n${errors}`);
    return output;
  }

  /** The errors that the command printed. It must fail. */
  async fails(folder: string, ...command: Command): Promise<string> {
    const { code, output, errors } = await this.ran(folder, command);
    assert.notEqual(code, 0, `${command.join(" ")} did not fail\n${output}\n${errors}`);
    return errors;
  }

  git(folder: string, ...args: readonly string[]): Promise<string> {
    return this.run(folder, "git", ...args);
  }

  /** What runs a script of this repository, such as `skills/review/scope.ts`. */
  script(script: string, ...args: readonly string[]): Command {
    const standIn = join(this.tools, "stand_in.ts");
    const preload = exists(standIn) ? ["--preload", standIn] : [];
    return [Deno.execPath(), "run", "-A", "--no-config", ...preload, join(ROOT, script), ...args];
  }

  /** Lets git clone a submodule from a folder, which it refuses by default. */
  async allowLocalSubmodules(): Promise<void> {
    await write(this.path, { gitconfig: '[protocol "file"]\n\tallow = always\n' });
    this.env.GIT_CONFIG_GLOBAL = join(this.path, "gitconfig");
  }

  /** Has the scripts run this TypeScript code in place of the program of that name. */
  async standIn(name: string, code: string): Promise<void> {
    await Deno.mkdir(this.tools, { recursive: true });
    await Deno.copyFile(join(PROGRAMS, "stand_in.ts"), join(this.tools, "stand_in.ts"));
    await Deno.writeTextFile(join(this.tools, `${name}.ts`), code);
  }

  async repo(name: string): Promise<string> {
    const folder = join(this.path, name);
    await Deno.mkdir(folder);
    await this.git(folder, "init", "-q", "-b", "main");
    return folder;
  }

  async commit(folder: string, files: Files, message = "change"): Promise<string> {
    await write(folder, files);
    await this.git(folder, "add", "-A");
    await this.git(folder, "commit", "-q", "--allow-empty", "-m", message);
    return await this.git(folder, "rev-parse", "HEAD");
  }
}

/** A pushed repository in `main`, and its branch `feat/x` in the worktree `work`. */
export class Project extends Temp {
  readonly remote = join(this.path, "remote.git");
  readonly main = join(this.path, "main");
  readonly work = join(this.path, "work");

  static async of(files: Files): Promise<Project> {
    const project = new Project(await newFolder());
    await project.git(project.path, "init", "-q", "--bare", "-b", "main", project.remote);
    await project.repo("main");
    await project.commit(project.main, files);
    await project.git(project.main, "remote", "add", "origin", project.remote);
    await project.git(project.main, "push", "-q", "-u", "origin", "main");
    await project.git(project.main, "worktree", "add", "-q", "-b", "feat/x", project.work);
    return project;
  }
}

/** Its real path, because the scripts print paths as git does, without links or short names. */
async function newFolder(): Promise<string> {
  return await Deno.realPath(await Deno.makeTempDir({ prefix: "dev-standards-" }));
}

/** The real files of this repository, by their paths in it. */
export function realFiles(...paths: readonly string[]): Files {
  return Object.fromEntries(paths.map((path) => [path, Deno.readTextFileSync(join(ROOT, path))]));
}

export function exists(path: string): boolean {
  try {
    Deno.lstatSync(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

export async function write(folder: string, files: Files): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await Deno.mkdir(dirname(join(folder, path)), { recursive: true });
    await Deno.writeTextFile(join(folder, path), text);
  }
}

/** The fields of a part of what `JSON.parse` gives. */
export function fields(value: unknown): Readonly<Record<string, unknown>> {
  assert(isRecord(value), `${JSON.stringify(value)} is no object`);
  return value;
}

/** Fails with both texts when `text` lacks `part`. */
export function assertIncludes(text: string, part: string): void {
  assert(text.includes(part), `no ${JSON.stringify(part)} in:\n${text}`);
}

export function assertLacks(text: string, part: string): void {
  assert(!text.includes(part), `${JSON.stringify(part)} is in:\n${text}`);
}
