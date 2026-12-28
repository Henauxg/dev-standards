import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { join } from "node:path";

import {
  assertIncludes,
  assertLacks,
  type Command,
  exists,
  has,
  Project,
  realFiles,
  ROOT,
  write,
} from "./repos.ts";

const SCRIPT = "skills/implementation/worktree.ts";
const SKILL = ".claude/skills/a/SKILL.md";

const HAS_JUST = has("just");

/** A test on a project that has dev-standards as a submodule. */
function test(name: string, fn: (project: Project, folder: string) => Promise<void>): void {
  Deno.test(name, async () => {
    await using project = await Project.of({
      code: "old\n",
      ".gitignore": "/docs/standards/\n/.claude/skills/\n/.agents/skills/\n",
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

test("a new worktree has what another clone pushed", async (project, folder) => {
  const other = join(project.path, "other");
  await project.git(project.path, "clone", "-q", project.remote, other);
  const newest = await project.commit(other, { code: "newest\n" });
  await project.git(other, "push", "-q");

  await add(project);
  assert.equal(await project.git(folder, "rev-parse", "HEAD"), newest);
});

test("a branch that only the remote has stops the script", async (project) => {
  await project.git(project.main, "push", "-q", "origin", "main:refs/heads/feat/theirs");
  await project.git(project.main, "update-ref", "-d", "refs/remotes/origin/feat/theirs");

  const theirs = project.script(SCRIPT, "add", "feat/theirs");
  assertIncludes(await project.fails(project.main, ...theirs), "origin already has a branch");
  assert.equal(await project.git(project.main, "branch", "--list", "feat/theirs"), "");
});

test("an existing branch gets a ready worktree", async (project, folder) => {
  const existing = (branch: string): Command => project.script(SCRIPT, "add", "--existing", branch);
  await project.git(project.main, "branch", "feat/hex/grids");
  assertIncludes(await project.run(project.main, ...existing("feat/hex/grids")), "Checked out");
  assert(exists(join(folder, SKILL)));
  assert.equal(await project.git(folder, "branch", "--show-current"), "feat/hex/grids");

  const other = join(project.path, "other");
  await project.git(project.path, "clone", "-q", project.remote, other);
  await project.git(other, "switch", "-q", "-c", "feat/theirs");
  const tip = await project.commit(other, { code: "theirs\n" });
  await project.git(other, "push", "-q", "origin", "feat/theirs");
  await project.run(project.main, ...existing("feat/theirs"));
  const theirs = join(project.path, "main-theirs");
  assert(exists(join(theirs, SKILL)));
  assert.equal(await project.git(theirs, "rev-parse", "HEAD"), tip);
  assert.equal(
    await project.git(theirs, "rev-parse", "--abbrev-ref", "@{u}"),
    "origin/feat/theirs",
  );

  await project.run(project.main, ...project.script(SCRIPT, "remove", "feat/theirs"));
  await project.commit(other, { code: "newer\n" });
  await project.git(other, "push", "-q", "origin", "feat/theirs");
  const behind = await project.run(project.main, ...existing("feat/theirs"));
  assertIncludes(behind, "which lacks commits of origin/feat/theirs");

  assertIncludes(await project.fails(project.main, ...existing("feat/none")), "there is no branch");
  const remove = project.script(SCRIPT, "remove", "--existing", "feat/theirs");
  assertIncludes(await project.fails(project.main, ...remove), "usage:");
});

test("a branch that was deleted on the remote can come again", async (project, folder) => {
  await project.git(project.main, "push", "-q", "origin", "main:refs/heads/feat/hex/grids");
  await project.git(project.remote, "update-ref", "-d", "refs/heads/feat/hex/grids");
  await project.git(project.main, "rev-parse", "refs/remotes/origin/feat/hex/grids");

  await add(project);
  assert(exists(folder));
});

test("a worktree leaves, and its branch stays", async (project, folder) => {
  await add(project);
  const remove = project.script(SCRIPT, "remove", "feat/hex/grids");
  // A folder whose name starts like the worktree's is not in it.
  const beside = `${folder}-2`;
  await Deno.mkdir(beside);
  await project.git(beside, "init", "-q");
  assertIncludes(await project.fails(folder, ...remove), "this shell is in the worktree");
  assertIncludes(await project.fails(join(folder, "docs"), ...remove), "this shell is in the");
  const said = await project.run(project.main, ...remove);

  assertIncludes(said, "The branch feat/hex/grids stays");
  assert(!exists(folder));
  assertIncludes(await project.git(project.main, "branch"), "feat/hex/grids");
});

test("a worktree with work in it stays", async (project, folder) => {
  await add(project);
  const remove = project.script(SCRIPT, "remove", "feat/hex/grids");
  await write(folder, { "dev-standards/new": "x" });
  assertIncludes(await project.fails(project.main, ...remove), "dev-standards has uncommitted");
  assert(exists(join(folder, "dev-standards/new")));

  await Deno.remove(join(folder, "dev-standards/new"));
  await write(folder, { [SKILL]: "mine\n" });
  assertIncludes(await project.fails(project.main, ...remove), `git ignores them:\n${SKILL}`);
  await write(folder, { [SKILL]: "a\n" });
  const manifest = join(folder, "docs/standards/dev-standards.json");
  const text = await Deno.readTextFile(manifest);
  for (const damaged of ["", "{}", `{ "files": { "${SKILL}": [] } }`]) {
    await Deno.writeTextFile(manifest, damaged);
    assertIncludes(await project.fails(project.main, ...remove), "cannot be read");
  }
  await Deno.writeTextFile(manifest, text);
  await project.run(project.main, ...remove);
});

test("a locked worktree whose folder is gone is explained", async (project, folder) => {
  await add(project);
  await project.git(project.main, "worktree", "lock", folder);
  await Deno.rename(folder, join(project.path, "moved"));

  const remove = project.script(SCRIPT, "remove", "feat/hex/grids");
  assertIncludes(await project.fails(project.main, ...remove), "git worktree unlock");
});

test("an open branch merges after an update of the standards", async (project, folder) => {
  const other = join(project.path, "main-other");
  await add(project);
  await add(project, "feat/other");
  await project.commit(other, { more: "x\n" }, "More");
  await project.commit(join(project.path, "source"), { "skills/a/SKILL.md": "newer\n" });
  await project.git(join(folder, "dev-standards"), "pull", "-q", "origin", "main");
  await project.commit(folder, {}, "Update dev-standards");
  const merge = "skills/implementation/merge.ts";
  await project.run(project.main, ...project.script(merge, "feat/hex/grids"));

  const status = "skills/implementation-status/implementation_status.ts";
  await project.run(other, ...project.script(status, "start", "More"));
  for (const step of ["implement", "review", "review-standard"]) {
    await project.run(other, ...project.script(status, "set", step, "done"));
  }
  // The check passes only with the new standards.
  await write(project.path, {
    "check.ts": `Deno.exit(Deno.readTextFileSync("${SKILL}") === "newer\\n" ? 0 : 1);`,
  });
  const check = `deno run -A --no-config '${join(project.path, "check.ts").replaceAll("\\", "/")}'`;
  const loop = project.script("skills/implementation/merge_loop.ts", "feat/other");
  const source = join(project.path, "source");
  await Deno.rename(source, `${source}-gone`);
  const said = await project.fails(project.main, ...loop, "--check", check);
  assertIncludes(said, "`git submodule update --recursive` there");
  await Deno.rename(`${source}-gone`, source);
  await project.git(other, "submodule", "update", "-q");
  await write(other, { [SKILL]: "mine\n" });
  const edited = await project.fails(project.main, ...loop, "--check", check);
  assertIncludes(edited, "These copies were edited");
  assertLacks(edited, "git submodule update");
  await write(other, { [SKILL]: "a\n" });
  await project.run(project.main, ...loop, "--check", check);
  assert.equal(await project.git(project.remote, "show", "main:more"), "x");
});

test("no result is recorded with other copies than the project's", async (project, folder) => {
  await add(project);
  const status = "skills/implementation-status/implementation_status.ts";
  const run = project.script(status, "run", "checks", "--", "git", "--version");
  await write(folder, { [SKILL]: "mine\n" });
  assertIncludes(await project.fails(folder, ...run), `were edited`);
  await Deno.remove(join(folder, SKILL));
  assertIncludes(await project.fails(folder, ...run), "are missing");
  await project.run(folder, ...project.script(SCRIPT, "update", "feat/hex/grids"));
  // The folder that the command starts in does not matter.
  await project.run(join(folder, "docs"), ...run);

  // Without the script, a merge leaves the old copies.
  await project.commit(join(project.path, "source"), { "skills/a/SKILL.md": "newer\n" });
  await project.git(join(folder, "dev-standards"), "pull", "-q", "origin", "main");
  await project.commit(folder, {}, "Newer standards");
  assertIncludes(await project.fails(folder, ...run), "not of the version");
  // Nobody should commit the submodule at its old commit.
  await project.git(join(folder, "dev-standards"), "checkout", "-q", "HEAD~1");
  assertIncludes(await project.fails(folder, ...run), "not of the version");
  await project.git(folder, "submodule", "update", "-q");
  const update = join(folder, "dev-standards/standards/update.ts");
  await project.run(folder, Deno.execPath(), "run", "-A", "--no-config", update, "--install");
  await project.run(folder, ...run);

  const plain = join(project.path, "plain");
  await project.git(project.main, "worktree", "add", "-q", "-b", "feat/plain", plain);
  const said = await project.fails(plain, ...run);
  assertIncludes(said, "not installed");
  // The merge scripts start in another folder than the check.
  assertIncludes(said, `in ${plain}`);
});

test("an open conflict in the standards asks for a commit", async (project, folder) => {
  await add(project);
  const source = join(project.path, "source");
  await project.git(source, "branch", "other");
  for (const [place, branch] of [[folder, "main"], [project.main, "other"]] as const) {
    await project.git(source, "checkout", "-q", branch);
    await project.commit(source, { "skills/a/SKILL.md": `${branch}\n` });
    const inPlace = join(place, "dev-standards");
    await project.git(inPlace, "fetch", "-q", "origin");
    await project.git(inPlace, "checkout", "-q", `origin/${branch}`);
    await project.commit(place, {}, branch);
  }
  await project.git(project.main, "push", "-q");
  const update = project.script(SCRIPT, "update", "feat/hex/grids");
  assertIncludes(await project.fails(folder, ...update), "If a submodule conflicts");

  const status = "skills/implementation-status/implementation_status.ts";
  const run = project.script(status, "run", "checks", "--", "git", "--version");
  assertIncludes(await project.fails(folder, ...run), "commit first");
});

test("a merge by hand keeps the new standards", async (project, folder) => {
  await add(project);
  await project.commit(folder, { code: "mine\n" }, "Mine");
  const source = join(project.path, "source");
  await project.commit(source, { "skills/a/SKILL.md": "newer\n" });
  await project.git(join(project.main, "dev-standards"), "pull", "-q", "origin", "main");
  const newest = await project.git(join(project.main, "dev-standards"), "rev-parse", "HEAD");
  await project.commit(project.main, { more: "x\n" });
  await project.git(project.main, "push", "-q");

  const update = project.script(SCRIPT, "update", "feat/hex/grids");
  await write(folder, { code: "not committed\n" });
  assertIncludes(await project.fails(folder, ...update), "has uncommitted files");
  await project.git(folder, "restore", "code");
  assertIncludes(await project.run(folder, ...update), "Merged origin/main into feat/hex/grids");
  assert.equal(await Deno.readTextFile(join(folder, SKILL)), "newer\n");
  assert.equal(await project.git(folder, "status", "--porcelain"), "");

  // With a conflict, only the conflict is left to do.
  await project.commit(source, { "skills/a/SKILL.md": "newest\n" });
  await project.git(join(project.main, "dev-standards"), "pull", "-q", "origin", "main");
  await project.commit(project.main, { code: "theirs\n" });
  await project.git(project.main, "push", "-q");
  const said = await project.fails(folder, ...update);
  assertIncludes(said, "there.\ncode");
  assert.equal(await Deno.readTextFile(join(folder, SKILL)), "newest\n");
  await project.commit(folder, { code: "both\n" }, "Merge");
  const recorded = await project.git(folder, "rev-parse", "HEAD:dev-standards");
  assert.equal(recorded, await project.git(folder, "rev-parse", "origin/main:dev-standards"));
  assert.notEqual(recorded, newest);
});

test("a merge takes the newer standards when both sides moved them", async (project, folder) => {
  await add(project);
  const source = join(project.path, "source");
  await project.commit(source, { "skills/a/SKILL.md": "first\n" });
  await project.git(join(folder, "dev-standards"), "pull", "-q", "origin", "main");
  await project.commit(folder, {}, "First");
  await project.commit(source, { "skills/a/SKILL.md": "second\n" });
  await project.git(join(project.main, "dev-standards"), "pull", "-q", "origin", "main");
  await project.commit(project.main, {}, "Second");
  await project.git(project.main, "push", "-q");

  await project.run(folder, ...project.script(SCRIPT, "update", "feat/hex/grids"));
  assert.equal(await Deno.readTextFile(join(folder, SKILL)), "second\n");
  assert.equal(await project.git(folder, "status", "--porcelain"), "");
});

test("an update needs no submodule that did not change", async (project, folder) => {
  await add(project);
  await project.commit(project.main, { more: "x\n" });
  await project.git(project.main, "push", "-q");
  await Deno.rename(join(project.path, "source"), join(project.path, "gone"));

  await project.run(folder, ...project.script(SCRIPT, "update", "feat/hex/grids"));
  assert(exists(join(folder, "more")));
  assert.equal(await Deno.readTextFile(join(folder, SKILL)), "a\n");
});

test("a merge names its conflicts also when the submodules fail", async (project, folder) => {
  await add(project);
  const url = join(project.path, "source").replaceAll("\\", "/");
  for (const [place, name] of [[folder, "mine"], [project.main, "theirs"]] as const) {
    await project.git(place, "submodule", "add", "-q", url, name);
    await project.commit(place, {}, name);
  }
  await project.git(project.main, "push", "-q");

  const update = project.script(SCRIPT, "update", "feat/hex/grids");
  const said = await project.fails(folder, ...update);
  assertIncludes(said, "the merge is open");
  assertIncludes(said, "\n.gitmodules");
  assertIncludes(said, "Also, the submodules of");
});

test("a conflict names the command that merges by hand", async (project, folder) => {
  await add(project);
  await project.commit(folder, { code: "mine\n" }, "Mine");
  await project.commit(project.main, { code: "theirs\n" });
  await project.git(project.main, "push", "-q");
  const status = "skills/implementation-status/implementation_status.ts";
  await project.run(folder, ...project.script(status, "start", "Mine"));
  for (const step of ["implement", "review", "review-standard"]) {
    await project.run(folder, ...project.script(status, "set", step, "done"));
  }

  const loop = project.script("skills/implementation/merge_loop.ts", "feat/hex/grids");
  const said = await project.fails(project.main, ...loop, "--check", "deno --version");
  assertIncludes(said, "run `worktree.ts update feat/hex/grids`");
});

test("a merge that replaces the copies by the submodule installs it", async (project, folder) => {
  // The main checkout has committed copies, and the branch has the submodule instead.
  await project.git(project.main, "rm", "-q", "--cached", "dev-standards", ".gitmodules");
  await project.git(project.main, "config", "--remove-section", "submodule.dev-standards");
  await Deno.remove(join(project.main, "dev-standards"), { recursive: true });
  await Deno.remove(join(project.main, ".gitmodules"));
  await Deno.remove(join(project.main, ".git/modules"), { recursive: true });
  await project.commit(project.main, {
    ".gitignore": "x\n",
    "docs/standards/develop.md": "old\n",
    [SKILL]: "old\n",
  });
  await project.git(project.main, "push", "-q");
  await add(project);
  await project.git(folder, "rm", "-r", "-q", "docs/standards", ".claude/skills");
  const url = join(project.path, "source").replaceAll("\\", "/");
  await project.git(folder, "submodule", "add", "-q", url, "dev-standards");
  await project.commit(folder, {
    ".gitignore": "/docs/standards/\n/.claude/skills/\n/.agents/skills/\n",
  }, "Switch");

  const merge = project.script("skills/implementation/merge.ts", "feat/hex/grids");
  await project.run(project.main, ...merge);
  assert.equal(await Deno.readTextFile(join(project.main, SKILL)), "a\n");
  assert.equal(await project.git(project.main, "status", "--porcelain"), "");
});

test("a merge downloads no submodule that the main checkout lacks", async (project, folder) => {
  await project.git(project.main, "submodule", "deinit", "-q", "--force", "dev-standards");
  await add(project);
  await project.commit(folder, { code: "new\n" });

  await project.run(
    project.main,
    ...project.script("skills/implementation/merge.ts", "feat/hex/grids"),
  );
  assert(!exists(join(project.main, "dev-standards/.git")));
});

Deno.test({
  name: "the documented recipes set up a clone and its worktrees",
  ignore: !HAS_JUST,
  fn: async () => {
    const readme = (await Deno.readTextFile(join(ROOT, "README.md"))).replaceAll("\r\n", "\n");
    const [, block] = /```just\n(.*?)\n {3}```/s.exec(readme) ?? [];
    assert(block !== undefined, "README.md shows no justfile");
    await using project = await Project.of({
      // A recipe that needs a shared one must not keep just from starting.
      justfile: `${block.replaceAll(/^ {3}/gm, "")}\n\ncheck: check-rust\n`,
      ".gitignore": "/docs/standards/\n/.claude/skills/\n/.agents/skills/\n",
    });
    await project.allowLocalSubmodules();
    const source = await project.repo("source");
    for (const name of ["standards", "skills"]) {
      await cp(join(ROOT, name), join(source, name), { recursive: true });
    }
    await project.commit(source, {});
    const url = source.replaceAll("\\", "/");
    await project.git(project.main, "submodule", "add", "-q", url, "dev-standards");
    await project.commit(project.main, {});
    await project.git(project.main, "push", "-q");
    const clone = join(project.path, "clone");
    await project.git(project.path, "clone", "-q", project.remote, clone);

    assertIncludes(await project.fails(clone, "just"), "rust.just");
    await project.git(clone, "submodule", "update", "-q", "--init", "dev-standards");
    await project.run(clone, "just", "install-dev-standards");
    await project.run(clone, "just", "add-worktree", "feat/one");
    const folder = join(project.path, "clone-one");
    assert(exists(join(folder, ".claude/skills/review/SKILL.md")));
    assertIncludes(
      await project.fails(folder, "just", "remove-worktree", "feat/one"),
      "this shell is in the worktree",
    );
    assert(exists(join(folder, "justfile")));
    await project.run(clone, "just", "remove-worktree", "feat/one");
    assert(!exists(folder));
    await project.run(clone, "just", "add-worktree", "feat/one", "--existing");
    assert(exists(join(folder, "justfile")));
  },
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
