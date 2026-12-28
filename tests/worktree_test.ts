import assert from "node:assert/strict";
import { join } from "node:path";

import { assertIncludes, exists, Project, realFiles, write } from "./repos.ts";

const SCRIPT = "skills/implementation/worktree.ts";
const SKILL = ".claude/skills/a/SKILL.md";

/** A test on a project that has dev-standards as a submodule. */
function test(name: string, fn: (project: Project, folder: string) => Promise<void>): void {
  Deno.test(name, async () => {
    await using project = await Project.of({
      code: "old\n",
      ".gitignore": "/docs/standards/\n/.claude/skills/\n",
    });
    await project.allowLocalSubmodules();
    const source = await project.repo("source");
    await project.commit(source, {
      ...realFiles("standards/update.ts", "standards/deno.lock"),
      "skills/a/SKILL.md": "a\n",
    });
    const url = source.replaceAll("\\", "/");
    await project.git(project.main, "submodule", "add", "-q", url, "dev-standards");
    await project.commit(project.main, {});
    await project.git(project.main, "push", "-q");
    await fn(project, join(project.path, "main-hex-grids"));
  });
}

function add(project: Project, branch = "feat/hex/grids"): Promise<string> {
  return project.run(project.main, ...project.script(SCRIPT, "add", branch));
}

test("a new worktree starts from the remote, with its standards", async (project, folder) => {
  await project.git(project.main, "commit", "-q", "--allow-empty", "-m", "not pushed");

  assertIncludes(await add(project), `Created feat/hex/grids from origin/main, in ${folder}`);
  assert.equal(await Deno.readTextFile(join(folder, SKILL)), "a\n");
  assert.equal(await project.git(folder, "status", "--porcelain"), "");
  const [tip, pushed] = await Promise.all([
    project.git(folder, "rev-parse", "HEAD"),
    project.git(folder, "rev-parse", "origin/main"),
  ]);
  assert.equal(tip, pushed);
  const { code } = await project.ran(folder, ["git", "rev-parse", "@{upstream}"]);
  assert.notEqual(code, 0, "the branch follows origin/main");
});

test("a branch or a folder that exists stops the script", async (project, folder) => {
  await write(folder, { mine: "x" });
  const again = project.script(SCRIPT, "add", "feat/hex-grids");
  assertIncludes(await project.fails(project.main, ...again), "exists already");
  assert.equal(await project.git(project.main, "branch", "--list", "feat/hex-grids"), "");

  const known = project.script(SCRIPT, "add", "feat/x");
  assertIncludes(await project.fails(project.main, ...known), "the branch feat/x exists already");
});

test("a worktree leaves, and its branch stays", async (project, folder) => {
  await add(project);
  const said = await project.run(folder, ...project.script(SCRIPT, "remove", "feat/hex/grids"));

  assertIncludes(said, "The branch feat/hex/grids stays");
  assertIncludes(said, "is gone: move to another one");
  assert(!exists(folder));
  assertIncludes(await project.git(project.main, "branch"), "feat/hex/grids");
});

test("a worktree with work in it stays", async (project, folder) => {
  await add(project);
  const remove = project.script(SCRIPT, "remove", "feat/hex/grids");
  await write(folder, { "dev-standards/new": "x" });
  assertIncludes(await project.fails(project.main, ...remove), "dev-standards has uncommitted");
  assert(exists(join(folder, "dev-standards/new")));
});

test("the main checkout stays", async (project) => {
  const remove = project.script(SCRIPT, "remove", "main");
  assertIncludes(await project.fails(project.main, ...remove), "in the main checkout");
});

test("a merge gives the main checkout the new standards", async (project, folder) => {
  await project.git(project.main, "submodule", "update", "-q", "--init");
  await add(project);
  await project.commit(join(project.path, "source"), { "skills/a/SKILL.md": "newer\n" });
  const inWorktree = join(folder, "dev-standards");
  await project.git(inWorktree, "pull", "-q", "origin", "main");
  await project.commit(folder, {}, "Update dev-standards");

  await project.run(
    project.main,
    ...project.script("skills/implementation/merge.ts", "feat/hex/grids"),
  );
  assert.equal(await Deno.readTextFile(join(project.main, SKILL)), "newer\n");
  assert.equal(await project.git(project.main, "status", "--porcelain"), "");
});

test("a command without a branch shows the usage", async (project) => {
  for (const args of [[], ["add"], ["toString", "x"]]) {
    const errors = await project.fails(project.main, ...project.script(SCRIPT, ...args));
    assertIncludes(errors, "usage: worktree.ts");
  }
});
