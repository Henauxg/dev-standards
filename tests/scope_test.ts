import assert from "node:assert/strict";
import { join } from "node:path";

import {
  assertIncludes,
  assertLacks,
  crate,
  HAS_CARGO,
  ON_WINDOWS,
  Project,
  write,
} from "./repos.ts";

const SCRIPT = "skills/review/scope.ts";
const CODE = Array.from({ length: 10 }, (_, line) => `// line ${line + 1}\n`).join("");

const FILES = {
  "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\nresolver = "3"\n',
  ".gitignore": "target/\nCargo.lock\n",
  "crates/base/Cargo.toml": crate("base"),
  "crates/base/src/lib.rs": CODE,
  "crates/base/src/part.rs": CODE,
  "crates/middle/Cargo.toml": crate("middle", "base"),
  "crates/middle/src/lib.rs": "",
  "crates/top/Cargo.toml": crate("top", "middle"),
  "crates/top/src/lib.rs": "",
  "crates/apart/Cargo.toml": crate("apart"),
  "crates/apart/src/lib.rs": "",
  "docs/notes.md": "notes\n",
};

function test(
  name: string,
  fn: (project: Project) => Promise<void>,
  { when = true }: { readonly when?: boolean } = {},
): void {
  Deno.test({
    name,
    ignore: !HAS_CARGO || !when,
    fn: async () => {
      await using project = await Project.of(FILES);
      await fn(project);
    },
  });
}

function scope(project: Project, ...args: readonly string[]): Promise<string> {
  return project.run(project.work, ...project.script(SCRIPT, ...args));
}

function refused(project: Project, ...args: readonly string[]): Promise<string> {
  return project.fails(project.work, ...project.script(SCRIPT, ...args));
}

/** The crates on the line with this title. */
async function crates(project: Project, title = "Crates"): Promise<string[]> {
  const lines = (await scope(project)).split("\n");
  const line = lines.find((line) => line.startsWith(`${title}: `));
  return line === undefined ? [] : line.slice(title.length + 2).split(", ");
}

/** Commits on the default branch, and gives the commit to `feat/x`. */
async function onBoth(project: Project, files: Readonly<Record<string, string>>): Promise<void> {
  await project.commit(project.main, files);
  await project.git(project.main, "push", "-q");
  await project.git(project.work, "merge", "-q", "--ff-only", "main");
}

test("a branch covers what is committed and what is not", async (project) => {
  const changed = CODE.replace("line 3", "changed 3");
  await project.commit(project.work, { "crates/base/src/lib.rs": changed });
  await write(project.work, {
    "docs/notes.md": "notes\nmore\n",
    "crates/apart/src/new é.rs": "x\n",
  });

  const said = await scope(project);
  assertIncludes(said, "- crates/base/src/lib.rs (changed, 1 new or changed line)");
  assertIncludes(said, "- docs/notes.md (changed, 1 new or changed line)");
  assertIncludes(said, "- crates/apart/src/new é.rs (untracked)");
  assertIncludes(said, "Crates: apart, base");
  assertIncludes(said, "Depend on them: middle, top");
});

test("what main got since is not the branch's", async (project) => {
  await project.commit(project.work, { "docs/notes.md": "mine\n" });
  await project.commit(project.main, { "crates/base/src/lib.rs": "theirs\n" });
  await project.git(project.main, "push", "-q");

  const said = await scope(project);
  assertLacks(said, "crates/base");
  assertLacks(said, "Crates:");
});

test("deleted, renamed and misleading lines", async (project) => {
  await project.git(project.work, "mv", "crates/base/src/part.rs", "crates/base/src/other.rs");
  await project.git(project.work, "rm", "-q", "docs/notes.md");
  await project.commit(project.work, { tricky: "++ b/tricky\n@@ -1 +1 @@\nlast\n" });

  const said = await scope(project);
  assertIncludes(said, "- crates/base/src/other.rs (renamed from ");
  assertIncludes(said, "- docs/notes.md (deleted)");
  assertIncludes(said, "- tricky (added, 3 new or changed lines)");
});

test("a path, a branch and a range", async (project) => {
  await project.commit(project.work, { "crates/top/src/lib.rs": "// one\n" });
  await project.commit(project.work, { "crates/apart/src/lib.rs": "// two\n" });

  const whole = await scope(project, "crates/top");
  assertIncludes(whole, "- crates/top/src/lib.rs (whole)");
  assertIncludes(whole, "Crates: top");
  assertIncludes(await scope(project, "feat/x"), "Crates: apart, top");
  assertIncludes(await scope(project, "HEAD~1..HEAD"), "Crates: apart");
  const elsewhere = await project.run(project.main, ...project.script(SCRIPT, "feat/x"));
  assertIncludes(elsewhere, "check out");
  assertIncludes(await refused(project, "nothing-such"), "nothing-such is no path");
});

test("a pull request", async (project) => {
  await project.commit(project.work, { "crates/top/src/lib.rs": "// one\n" });
  await project.git(project.work, "push", "-q", "origin", "HEAD:refs/pull/7/head");
  await project.standIn("gh", `console.log('{"baseRefName": "main", "title": "Better top"}');`);

  const said = await scope(project, "#7");
  assertIncludes(said, "Pull request 7, Better top: 1 file");
  assertIncludes(said, "Crates: top");

  await project.standIn("gh", "console.log('{}');");
  assertIncludes(await refused(project, "#7"), "nothing readable of pull request 7");
});

test("a file that moved counts for both crates", async (project) => {
  await project.git(project.work, "mv", "crates/base/src/part.rs", "crates/apart/src/part.rs");
  await project.commit(project.work, {});

  const said = await scope(project);
  assertIncludes(said, "apart/src/part.rs (renamed from crates/base/src/part.rs)");
  assert.deepEqual(await crates(project), ["apart", "base"]);
});

test("a file that a crate embeds counts for it", async (project) => {
  const code = 'const NOTES: &str = include_str!("../../../docs/notes.md");\n' +
    "const MORE: &str = include_str!(concat!(\n" +
    '    env!("CARGO_MANIFEST_DIR"),\n    "/../../docs/more.md"\n));\n';
  await onBoth(project, { "crates/top/src/lib.rs": code, "docs/more.md": "more\n" });

  for (const path of ["docs/notes.md", "docs/more.md"]) {
    await Deno.writeTextFile(join(project.work, path), "new\n");
    assert.deepEqual(await crates(project), ["top"], path);
    await project.git(project.work, "restore", path);
  }
});

test("a folder whose name git has in another case", async (project) => {
  await project.commit(project.work, { "crates/base/src/part.rs": "" });
  await Deno.rename(join(project.work, "crates"), join(project.work, "Crates"));

  assert.deepEqual(await crates(project), ["base"]);
  assert.deepEqual(await crates(project, "Depend on them"), ["middle", "top"]);
}, { when: ON_WINDOWS });

test("code that names what cannot be a file", async (project) => {
  const names = ["<path>", "a*?|b", "http://a.b/c", "x".repeat(300)];
  const lines = names.map((name) => `//! \`include_str!("${name}")\`\n`).join("");
  await project.commit(project.work, { "crates/top/src/lib.rs": lines });

  assert.deepEqual(await crates(project), ["top"]);
});

test("a folder that a file replaced", async (project) => {
  await Deno.remove(join(project.work, "crates/apart"), { recursive: true });
  await write(project.work, { "crates/apart": "" });

  assertIncludes(await scope(project), "- crates/apart/src/lib.rs (deleted)");
});

test("a crate outside the workspace that depends on one", async (project) => {
  const needs = '[dependencies]\nbase = { path = ".." }';
  const fuzz = crate("base-fuzz").replace("[dependencies]", needs);
  await onBoth(project, {
    "crates/base/fuzz/Cargo.toml": `${fuzz}\n[workspace]\n`,
    "crates/base/fuzz/src/lib.rs": "",
  });
  await project.commit(project.work, { "crates/base/src/lib.rs": "// new\n" });

  assert.deepEqual(await crates(project, "Depend on them"), ["base-fuzz", "middle", "top"]);
});

test("what every crate builds with is said", async (project) => {
  assertLacks(await scope(project), "Every crate");
  const toolchain = '[toolchain]\nchannel = "stable"\n';
  await project.commit(project.work, { "rust-toolchain.toml": toolchain });

  assertIncludes(await scope(project), "Every crate below it builds with rust-toolchain.toml");
});

test("a manifest that cargo cannot read is said", async (project) => {
  const files = { "old/Cargo.toml": "[package\n", "crates/top/src/lib.rs": "// x\n" };
  await project.commit(project.work, files);

  assertIncludes(await scope(project), "Cargo cannot read old/Cargo.toml");
  assert.deepEqual(await crates(project), ["top"]);
});
