/** `run.ts`, copied beside tests made up here. */

import assert from "node:assert/strict";
import { join } from "node:path";

import { assertIncludes, type Ended, ROOT, Temp, write } from "./repos.ts";

const PASSES = 'Deno.test("a", () => {});\n';

async function runTests(temp: Temp, code: string, ...args: readonly string[]): Promise<Ended> {
  await Deno.copyFile(join(ROOT, "tests/run.ts"), join(temp.path, "run.ts"));
  await write(temp.path, { "it_test.ts": code });
  return await temp.ran(temp.path, [
    ...[Deno.execPath(), "run", "-A", "--no-config", "run.ts"] as const,
    ...args,
  ]);
}

Deno.test("it counts, and names what was skipped", async () => {
  await using temp = await Temp.create();
  const skipped = 'Deno.test({ name: "b", ignore: true, fn: () => {} });\n';
  const { code, output } = await runTests(temp, PASSES + skipped);
  assert.equal(code, 0, output);
  assertIncludes(output, "it_test.ts: b ... skipped");
  assertIncludes(output, "2 tests, 0 failed, 1 skipped");
});

Deno.test("a failure shows, whatever its text", async () => {
  await using temp = await Temp.create();
  const fails = 'Deno.test("a", () => { throw new Error("é✅"); });\n';
  const { code, output } = await runTests(temp, fails);
  assert.equal(code, 1, output);
  assertIncludes(output, "error: Error: é✅");
  assertIncludes(output, "1 tests, 1 failed, 0 skipped");
});

Deno.test("a file that cannot be loaded fails every run", async () => {
  await using temp = await Temp.create();
  await write(temp.path, { "broken_test.ts": 'import "./nothing_here.ts";\n' });
  const { code, errors } = await runTests(temp, PASSES, "it_test.ts: a");
  assert.equal(code, 1, errors);
  assertIncludes(errors, "nothing_here.ts");
});

Deno.test("a name that no test has fails", async () => {
  await using temp = await Temp.create();
  const { code, output } = await runTests(temp, PASSES, "other");
  assert.equal(code, 1, output);
  assertIncludes(output, "'other'");
});

Deno.test("two tests with the same name are refused", async () => {
  await using temp = await Temp.create();
  const { code, output } = await runTests(temp, PASSES + PASSES);
  assert.equal(code, 1, output);
  assert.equal(output, "two tests have the name it_test.ts: a");
});

Deno.test("a name with the special characters of a regular expression runs", async () => {
  await using temp = await Temp.create();
  const name = JSON.stringify("^a.b* (c|d) [e]? {1}+ $f \\w /g");
  const { code, output } = await runTests(temp, `Deno.test(${name}, () => {});\n`);
  assert.equal(code, 0, output);
  assert.equal(output, "1 tests, 0 failed, 0 skipped");

  // Without the escapes, the first name would also start the second test.
  const alike = await runTests(temp, 'Deno.test("a.c", () => {});\nDeno.test("abc", () => {});\n');
  assert.equal(alike.output, "2 tests, 0 failed, 0 skipped");
});
