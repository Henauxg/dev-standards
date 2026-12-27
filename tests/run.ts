/**
 * Runs the tests at once, each in a process of its own:
 *
 *     deno run -A tests/run.ts [part of a name]
 *
 * A test's name is its file's and its own, such as `scope_test.ts: a pull request`.
 *
 * The tests need every permission, because they start the scripts and programs such as git.
 */

import { join } from "node:path";
import { pathToFileURL } from "node:url";

const HERE = import.meta.dirname ?? "";
const SECONDS = 600;

interface Test {
  readonly file: string;
  readonly name: string;
  readonly isSkipped: boolean;
}

interface Result {
  readonly passed: boolean;
  readonly said: string;
}

/** The tests that the files define. Nothing runs them here. */
async function testsOf(files: readonly string[]): Promise<Test[]> {
  const found: Test[] = [];
  for (const file of files) {
    const define = (options: string | Deno.TestDefinition): void => {
      if (typeof options === "string") found.push({ file, name: options, isSkipped: false });
      else found.push({ file, name: options.name, isSkipped: options.ignore ?? false });
    };
    Object.defineProperty(Deno, "test", { value: define, configurable: true });
    await import(pathToFileURL(join(HERE, file)).href);
  }
  return found;
}

async function run({ file, name }: Test): Promise<Result> {
  const limit = AbortSignal.timeout(SECONDS * 1000);
  const filter = `/^${name.replaceAll(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$/`;
  const done = await new Deno.Command(Deno.execPath(), {
    args: ["test", "-A", "--no-check", "--filter", filter, join(HERE, file)],
    env: { NO_COLOR: "1" },
    signal: limit,
  }).output();
  const text = new TextDecoder();
  const said = text.decode(done.stdout) + text.decode(done.stderr);
  if (limit.aborted) return { passed: false, said: `${name} took more than ${SECONDS} seconds` };
  // Deno also succeeds when no test has the name.
  return { passed: done.success && /\b1 passed\b/.test(said), said };
}

/** Runs the function on each item, on a few of them at once. */
async function forEach<T>(
  items: readonly T[],
  atOnce: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const left = items.values();
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (const item of left) await work(item);
  }));
}

async function main(): Promise<number> {
  const wanted = Deno.args[0] ?? "";
  const files = [...Deno.readDirSync(HERE)].map(({ name }) => name)
    .filter((name) => name.endsWith("_test.ts")).sort();
  const all = await testsOf(files);
  const names = all.map(({ file, name }) => `${file}: ${name}`);
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice !== undefined) {
    console.log(`two tests have the name ${twice}`);
    return 1;
  }
  const found = all.filter(({ file, name }) => `${file}: ${name}`.includes(wanted));
  if (found.length === 0) {
    console.log(`no test has '${wanted}' in its name`);
    return 1;
  }
  const failed: string[] = [];
  const skipped = found.filter(({ isSkipped }) => isSkipped);
  // Most of a test is waiting for git.
  const atOnce = Math.min(16, 2 * navigator.hardwareConcurrency);
  await forEach(found.filter(({ isSkipped }) => !isSkipped), atOnce, async (test) => {
    const { passed, said } = await run(test);
    if (!passed) failed.push(said);
  });
  for (const { file, name } of skipped) console.log(`${file}: ${name} ... skipped`);
  for (const said of failed) console.log(said);
  console.log(`${found.length} tests, ${failed.length} failed, ${skipped.length} skipped`);
  return failed.length > 0 ? 1 : 0;
}

if (import.meta.main) Deno.exit(await main());
