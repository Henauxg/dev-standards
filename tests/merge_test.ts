import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ask, need, Stop } from "../skills/shared/commands.ts";
import {
  assertIncludes,
  assertLacks,
  type Command,
  exists,
  ON_WINDOWS,
  Project,
  ROOT,
  write,
} from "./repos.ts";

const SCRIPT = "skills/implementation/merge.ts";
const STATUS = "skills/implementation-status/implementation_status.ts";
const LOCAL = "commits that its remote does not have:\n";
const REMOVED = "Removed the branch and its worktree";
const MINUTES = 60 * 1000;

/** A test on a project whose branch `feat/x` has one commit. */
function test(name: string, fn: (project: Project) => Promise<void>): void {
  Deno.test(name, async () => {
    await using project = await Project.of({ code: "old\n" });
    await project.commit(project.work, { code: "new\n" }, "Better code\n\nIt is better.");
    await fn(project);
  });
}

function merge(project: Project, ...args: readonly string[]): Promise<string> {
  return project.run(project.main, ...project.script(SCRIPT, "feat/x", ...args));
}

function refused(project: Project, ...args: readonly string[]): Promise<string> {
  return project.fails(project.main, ...project.script(SCRIPT, "feat/x", ...args));
}

function status(project: Project, ...args: readonly string[]): Promise<string> {
  return project.run(project.work, ...project.script(STATUS, ...args));
}

function onRemote(project: Project): Promise<string> {
  return project.git(project.remote, "log", "--format=%s", "main");
}

function branches(project: Project): Promise<string> {
  return project.git(project.main, "branch", "--format=%(refname:short)");
}

async function assertUntouched(project: Project): Promise<void> {
  assert.equal(await onRemote(project), "change");
  assert.equal(await project.git(project.main, "log", "--format=%s", "main"), "change");
  assert(exists(project.work));
  assert.equal(await branches(project), "feat/x\nmain");
}

/** Writes the message in a file, and returns its path. */
async function message(project: Project, text = "Better code\n"): Promise<string> {
  await write(project.path, { message: text });
  return join(project.path, "message");
}

/** The path as `sh` reads it, on Windows too. */
function posix(...parts: readonly string[]): string {
  return join(...parts).replaceAll("\\", "/");
}

/** Has git run this code of `sh` in the repository whose git folder this is. */
async function hook(gitFolder: string, name: string, code: string): Promise<void> {
  await write(join(gitFolder, "hooks"), { [name]: `#!/bin/sh\n${code}\n` });
  if (!ON_WINDOWS) await Deno.chmod(join(gitFolder, "hooks", name), 0o755);
}

/** Has the script run this TypeScript code before its own. */
async function preloading(
  project: Project,
  code: string,
  ...args: readonly string[]
): Promise<Command> {
  await write(project.path, { "preload.ts": code });
  const file = join(project.path, "preload.ts");
  const options = ["run", "-A", "--no-config", "--preload", file];
  return [Deno.execPath(), ...options, join(ROOT, SCRIPT), "feat/x", ...args];
}

test("the branch becomes one pushed commit and leaves", async (project) => {
  const said = await merge(project);

  assertIncludes(said, REMOVED);
  assert.equal(await onRemote(project), "Better code\nchange");
  const text = await project.git(project.main, "log", "-1", "--format=%B");
  assert.equal(text, "Better code\n\nIt is better.");
  assert.equal(await Deno.readTextFile(join(project.main, "code")), "new\n");
  assert.equal(await project.git(project.main, "status", "--porcelain"), "");
  assert.equal(await branches(project), "main");
  assert(!exists(project.work));
});

test("it runs from the branch's own folder", async (project) => {
  const said = await project.run(project.work, ...project.script(SCRIPT, "feat/x"));

  assertIncludes(said, "is gone: move to another one");
  assert(!exists(project.work));
});

test("several commits need a message", async (project) => {
  await project.commit(project.work, { more: "x\n" }, "Fix it");
  assertIncludes(await refused(project), "2 commits");
  await assertUntouched(project);

  await merge(project, "-F", await message(project, "Better code, whole\n"));
  assert.equal(await onRemote(project), "Better code, whole\nchange");
});

test("uncommitted files stop it", async (project) => {
  for (const folder of [project.work, project.main]) {
    await write(folder, { left: "x" });
    assertIncludes(await refused(project), `${folder} has uncommitted files:\n?? left`);
    await Deno.remove(join(folder, "left"));
  }
  await assertUntouched(project);
});

test("a default branch that moved stops it", async (project) => {
  const other = join(project.path, "other");
  await project.git(project.path, "clone", "-q", project.remote, other);
  await project.commit(other, { theirs: "x\n" }, "Theirs");
  await project.git(other, "push", "-q");

  assertIncludes(await refused(project), "1 commit(s) the branch lacks");
  await project.git(project.work, "merge", "-q", "--no-edit", "origin/main");
  await merge(project);
  assert.equal(await onRemote(project), "Better code\nTheirs\nchange");
  assert(exists(join(project.main, "theirs")));
});

test("unpushed commits of the default branch stop it", async (project) => {
  await project.commit(project.main, { mine: "x\n" });

  assertIncludes(await refused(project), "not pushed");
  assert.equal(await onRemote(project), "change");
  assert(exists(project.work));
});

test("a refused push changes nothing", async (project) => {
  await hook(project.remote, "pre-receive", "echo closed\nexit 1");

  assertIncludes(await refused(project), "closed");
  await assertUntouched(project);
});

test("a push that another one overtakes changes nothing", async (project) => {
  const other = join(project.path, "other");
  await project.git(project.path, "clone", "-q", project.remote, other);
  await project.commit(other, { theirs: "x\n" }, "Theirs");
  const push = "unset $(git rev-parse --local-env-vars)\n" +
    `git -C '${posix(other)}' push -q origin HEAD:main`;
  await hook(join(project.main, ".git"), "pre-push", push);

  assertIncludes(await refused(project), "`git push` failed: ");
  assert.equal(await onRemote(project), "Theirs\nchange");
  assert.equal(await project.git(project.main, "log", "--format=%s"), "change");
  assert.equal(await branches(project), "feat/x\nmain");
  assert(exists(project.work));
});

test("a push never overwrites a commit that came since the fetch", async (project) => {
  const other = join(project.path, "other");
  await project.git(project.path, "clone", "-q", project.remote, other);
  await project.commit(other, { theirs: "x\n" }, "Theirs");
  const theirs = ["-C", other, "push", "-q", "origin", "HEAD:main"];
  const code = `
    const RealCommand = Deno.Command;
    class LateCommand extends RealCommand {
      constructor(name: string | URL, options: Deno.CommandOptions = {}) {
        if (options.args?.[0] === "push") {
          new RealCommand("git", { args: ${JSON.stringify(theirs)} }).outputSync();
        }
        super(name, options);
      }
    }
    Object.defineProperty(Deno, "Command", { value: LateCommand });`;
  const said = await project.fails(project.main, ...await preloading(project, code));

  assertIncludes(said, "`git push` failed: ");
  assert.equal(await onRemote(project), "Theirs\nchange");
  assert.equal(await branches(project), "feat/x\nmain");
  assert(exists(project.work));
});

/** Merges, with a command for `sh` that spoils the plan's record during the push. */
async function cannotRecord(project: Project, spoil: string): Promise<void> {
  await status(project, "set", "implement", "done", "all");
  const record = posix(project.main, ".git/implement-status/feat%2Fx.json");
  await hook(project.remote, "post-receive", `record='${record}'\n${spoil}`);

  assertIncludes(await merge(project, "--unfinished"), "record the merge: ");
  assert(!exists(project.work));
}

test(
  "a merge with a damaged record still cleans up",
  (project) => cannotRecord(project, "echo '{' > \"$record\""),
);

test(
  "a merge with a record that no one can open still cleans up",
  (project) => cannotRecord(project, 'rm "$record"; mkdir "$record"'),
);

test("a record that cannot be read before the merge stops it", async (project) => {
  await write(project.main, { ".git/implement-status/feat%2Fx.json": "{" });

  assertIncludes(await refused(project), "holds no plan");
  assertIncludes(await refused(project, "--unfinished"), "holds no plan");
  await assertUntouched(project);
});

test("a step that is not done stops it", async (project) => {
  await status(project, "set", "implement", "done", "all");
  assertIncludes(await refused(project), "Checks: not recorded");
  await assertUntouched(project);

  await merge(project, "--unfinished");
  const shown = await project.run(project.main, ...project.script(STATUS));
  assertIncludes(shown, "| ✅ | Merge ");
});

test("CI that has not run does not stop it", async (project) => {
  await project.commit(project.work, { ".github/workflows/ci.yml": "on: push\n" }, "Add CI");
  for (const step of ["implement", "checks", "review", "review-standard"]) {
    await status(project, "set", step, "done");
  }
  assertIncludes(await status(project), "| ⏳ | CI ");

  assertIncludes(await merge(project, "-F", await message(project)), "and pushed it");
});

test("a branch of the only checkout goes back to main", async (project) => {
  await project.git(project.main, "worktree", "remove", project.work);
  await project.git(project.main, "switch", "-q", "feat/x");
  await merge(project);

  assert.equal(await project.git(project.main, "branch", "--show-current"), "main");
  assert.equal(await Deno.readTextFile(join(project.main, "code")), "new\n");
  assert.equal(await branches(project), "main");
});

test("what is left is said", async (project) => {
  await project.git(project.work, "push", "-q", "origin", "feat/x");

  assertIncludes(await merge(project), "origin still has the branch feat/x");
});

/** The merge was pushed, and the worktree and its branch are still there. */
async function assertWorktreeKept(project: Project, said: string): Promise<void> {
  assertIncludes(said, "and pushed it");
  assertIncludes(said, "Left to do by hand");
  assert.equal(await onRemote(project), "Better code\nchange");
  assert(exists(join(project.work, "code")));
  assert.equal(await branches(project), "feat/x\nmain");
}

test("a worktree that cannot go does not hide the merge", async (project) => {
  await project.git(project.main, "worktree", "lock", project.work);

  await assertWorktreeKept(project, await merge(project));
});

test("an untracked file that git status hides keeps the worktree", async (project) => {
  await project.git(project.main, "config", "status.showUntrackedFiles", "no");
  await write(project.work, { new: "x" });

  const said = await merge(project);
  assertIncludes(said, "the worktree has uncommitted files:\n?? new");
  await assertWorktreeKept(project, said);
  assert(exists(join(project.work, "new")));
});

test("a file written during the push keeps the worktree", async (project) => {
  await hook(project.remote, "post-receive", `echo x > '${posix(project.work, "late")}'`);

  await assertWorktreeKept(project, await merge(project));
  assert(exists(join(project.work, "late")));
});

test("a change made in the main checkout during the push is kept", async (project) => {
  await hook(project.remote, "post-receive", `echo mine > '${posix(project.main, "code")}'`);
  const said = await merge(project);

  assertIncludes(said, "and pushed it");
  assertIncludes(said, "- `git merge` failed: ");
  assert.equal(await Deno.readTextFile(join(project.main, "code")), "mine\n");
  assert.equal(await project.git(project.main, "log", "--format=%s"), "change");
});

test("a branch that the main checkout cannot leave stays", async (project) => {
  await project.git(project.main, "worktree", "remove", project.work);
  await project.git(project.main, "switch", "-q", "feat/x");
  const trunk = join(project.path, "trunk");
  await project.git(project.main, "worktree", "add", "-q", trunk, "main");
  const said = await merge(project);

  assertIncludes(said, "- `git switch` failed: ");
  assertLacks(said, "`git branch`");
  assert.equal(await project.git(project.main, "branch", "--show-current"), "feat/x");
  assert.equal(await Deno.readTextFile(join(trunk, "code")), "new\n");
});

test("a locked worktree whose folder is gone stops it", async (project) => {
  await status(project, "start", "Better code");
  await project.git(project.main, "worktree", "lock", project.work);
  await Deno.rename(project.work, join(project.path, "moved"));

  assertIncludes(await refused(project), `run \`git worktree unlock "${posix(project.work)}"\``);
  const shown = await project.run(project.main, ...project.script(STATUS, "show", "feat/x"));
  assertIncludes(shown, "| ⏳ | Merge ");
  await Deno.rename(join(project.path, "moved"), project.work);
  await assertUntouched(project);
});

test("a worktree whose folder is gone does not stop it", async (project) => {
  await Deno.remove(project.work, { recursive: true });
  const said = await merge(project);

  assertIncludes(said, "and pushed it");
  assertIncludes(said, "- `git branch` failed: ");
  assert.equal(await onRemote(project), "Better code\nchange");
});

/**
 * Gives the branch a submodule in `libs/outer`, which has one in `inner`. Returns the folder of the
 * first.
 */
async function withSubmodules(project: Project): Promise<string> {
  await project.allowLocalSubmodules();
  for (const name of ["inner", "outer"]) {
    await project.commit(await project.repo(name), { text: "one\n", ".gitignore": "built\n" });
  }
  const source = join(project.path, "outer");
  await project.git(source, "submodule", "add", "-q", "../inner", "inner");
  await project.git(source, "commit", "-q", "-m", "inner");
  await project.git(project.work, "submodule", "add", "-q", posix(source), "libs/outer");
  await project.git(project.work, "submodule", "update", "-q", "--init", "--recursive");
  await project.git(project.work, "commit", "-q", "--amend", "--no-edit");
  return join(project.work, "libs/outer");
}

async function assertKept(project: Project, ...reasons: readonly string[]): Promise<string> {
  const said = await merge(project);
  assertIncludes(said, "and pushed it");
  assertIncludes(said, "stays, because its removal could lose work");
  for (const reason of reasons) assertIncludes(said, reason);
  assert(exists(join(project.work, "libs/outer/text")));
  assertIncludes(await branches(project), "feat/x");
  return said;
}

/** Leaves the repository a commit that is on its branch `mine` alone. */
async function commitApart(project: Project, folder: string): Promise<void> {
  const before = await project.git(folder, "rev-parse", "HEAD");
  await project.commit(folder, { text: "two\n" });
  await project.git(folder, "branch", "mine");
  await project.git(folder, "checkout", "-q", "--detach", before);
}

test("a worktree with submodules leaves", async (project) => {
  const outer = await withSubmodules(project);
  for (const folder of [outer, join(outer, "inner")]) await write(folder, { built: "x" });

  assertIncludes(await merge(project), REMOVED);
  assert(!exists(project.work));
  assert.equal(await branches(project), "main");
  assertLacks(await project.git(project.main, "worktree", "list"), "\n");
});

test("the main checkout gets the new version of a submodule", async (project) => {
  await withSubmodules(project);
  await merge(project);
  await project.git(project.main, "submodule", "update", "-q", "--init", "--recursive");
  const source = join(project.path, "outer");
  await project.commit(source, { text: "two\n" });

  await project.git(project.main, "worktree", "add", "-q", "-b", "feat/x", project.work);
  await project.git(project.work, "submodule", "update", "-q", "--init");
  const outer = join(project.work, "libs/outer");
  await project.git(outer, "fetch", "-q");
  await project.git(outer, "checkout", "-q", "--detach", "origin/main");
  await project.commit(project.work, {}, "Newer outer");

  assertIncludes(await merge(project), REMOVED);
  assert.equal(await project.git(project.main, "status", "--porcelain"), "");
  assert.equal(await Deno.readTextFile(join(project.main, "libs/outer/text")), "two\n");
});

test("a worktree with uncommitted files in a submodule stays", async (project) => {
  const outer = await withSubmodules(project);
  // So that git does not report these files before the merge.
  await project.git(project.work, "config", "diff.ignoreSubmodules", "all");
  await write(outer, { text: "two\n", "inner/new": "x" });

  await assertKept(
    project,
    "libs/outer has uncommitted files:\nM text",
    "libs/outer/inner has uncommitted files:\n?? new",
  );
});

test("a worktree with a submodule's only copy of a commit stays", async (project) => {
  const outer = await withSubmodules(project);
  for (const folder of [outer, join(outer, "inner")]) {
    await commitApart(project, folder);
    await project.git(folder, "submodule", "update", "-q");
  }

  await assertKept(project, `libs/outer has ${LOCAL}`, `libs/outer/inner has ${LOCAL}`);
});

test("a worktree with a submodule's commit on no branch stays", async (project) => {
  const outer = await withSubmodules(project);
  await project.git(outer, "checkout", "-q", "--detach");
  for (let number = 0; number < 12; number++) {
    await project.commit(outer, { text: `${number}\n` }, `Step ${number}`);
  }
  await project.git(project.work, "submodule", "update", "-q");

  const said = await assertKept(project, `libs/outer has ${LOCAL}`);
  assertIncludes(said, "Step 11\n");
  assertIncludes(said, "and 2 more");
});

test("a worktree with uncommitted files that git status hides stays", async (project) => {
  const outer = await withSubmodules(project);
  await project.commit(join(project.path, "outer"), { text: "newer\n" });
  await project.git(outer, "fetch", "-q");
  await project.git(outer, "checkout", "-q", "--detach", "origin/main");
  await project.git(project.work, "config", "diff.ignoreSubmodules", "all");
  await project.git(project.work, "config", "status.showUntrackedFiles", "no");
  await write(project.work, { new: "x" });

  await assertKept(project, "the worktree has uncommitted files:\nM libs/outer\n?? new");
});

test("a worktree with a stash in a submodule stays", async (project) => {
  const inner = join(await withSubmodules(project), "inner");
  await write(inner, { text: "two\n" });
  await project.git(inner, "stash", "-q");

  const stash = new RegExp(`libs/outer/inner has ${LOCAL}(.+\n)?.+ WIP on`);
  assert.match(await assertKept(project), stash);
});

test("a worktree with commits of a submodule without its folder stays", async (project) => {
  const outer = await withSubmodules(project);
  await project.commit(join(outer, "inner"), { text: "two\n" });
  await project.git(project.work, "submodule", "deinit", "-q", "--force", "libs/outer");

  assertIncludes(await merge(project), `inner has ${LOCAL}`);
  assert(exists(project.work));
});

test("a submodule whose repository is in its own folder keeps the worktree", async (project) => {
  await withSubmodules(project);
  const own = join(project.work, "libs/own");
  await project.git(project.path, "clone", "-q", join(project.path, "inner"), own);
  await commitApart(project, own);
  await project.git(project.work, "add", "libs/own");
  await project.git(project.work, "commit", "-q", "--amend", "--no-edit");

  await assertKept(project, `libs/own has ${LOCAL}`);
});

test("a submodule without a remote keeps the worktree", async (project) => {
  const outer = await withSubmodules(project);
  await project.git(outer, "remote", "remove", "origin");

  await assertKept(project, `libs/outer has ${LOCAL}`);
});

test("a submodule that git cannot read keeps the worktree", async (project) => {
  const outer = await withSubmodules(project);
  const gitFolder = await project.git(outer, "rev-parse", "--absolute-git-dir");
  await hook(project.remote, "post-receive", `echo broken > '${posix(gitFolder, "HEAD")}'`);

  assertIncludes(await merge(project), "- `git ls-files` failed: fatal: ");
  assert(exists(join(outer, "text")));
  assertIncludes(await branches(project), "feat/x");
});

test("a submodule that the system does not let read keeps the worktree", async (project) => {
  const outer = await withSubmodules(project);
  const code = `
    const real = Deno.statSync;
    const refused = ${JSON.stringify(join(outer, ".git"))};
    Deno.statSync = (path) => {
      if (path === refused) throw new Deno.errors.PermissionDenied("closed to you");
      return real(path);
    };`;
  const said = await project.run(project.main, ...await preloading(project, code));

  assertIncludes(said, "- closed to you");
  assert(exists(join(outer, "text")));
  assertIncludes(await branches(project), "feat/x");
});

test("a locked worktree with submodules stays", async (project) => {
  await withSubmodules(project);
  await project.git(project.main, "worktree", "lock", project.work);

  await assertWorktreeKept(project, await merge(project));
});

test("commits that the remote of a submodule has do not keep the worktree", async (project) => {
  const outer = await withSubmodules(project);
  const source = join(project.path, "outer");
  await project.git(source, "switch", "-q", "--detach");
  await project.commit(source, { text: "released\n" });
  await project.git(source, "tag", "-a", "v1", "-m", "v1");
  await project.git(source, "switch", "-q", "main");
  await project.git(outer, "fetch", "-q", "--tags");
  await project.git(outer, "checkout", "-q", "v1");
  await project.commit(project.work, {}, "Use the release");

  assertIncludes(await merge(project, "-F", await message(project)), REMOVED);
});

test("a remote that git cannot read leaves a doubt", async (project) => {
  const outer = await withSubmodules(project);
  await project.git(outer, "checkout", "-q", "--detach");
  await project.commit(outer, { text: "two\n" }, "Mine");
  await project.git(project.work, "submodule", "update", "-q");
  await project.git(outer, "remote", "set-url", "origin", join(project.path, "gone"));

  const said = await assertKept(
    project,
    "libs/outer has commits that its remote may not have:\n",
  );
  assertIncludes(said, "git cannot read the remote of libs/outer");
});

test("a shallow submodule does not keep the worktree", async (project) => {
  const outer = await withSubmodules(project);
  const source = join(project.path, "outer");
  await project.commit(source, { text: "newer\n" });
  await project.git(project.work, "submodule", "deinit", "-q", "--force", "libs/outer");
  const gitFolder = await project.git(project.work, "rev-parse", "--absolute-git-dir");
  await Deno.remove(join(gitFolder, "modules"), { recursive: true });
  await project.git(source, "config", "uploadpack.allowAnySHA1InWant", "true");
  // Git makes no shallow clone from a path.
  const url = pathToFileURL(source).href;
  await project.git(project.work, "config", "submodule.libs/outer.url", url);
  await project.git(project.work, "submodule", "update", "-q", "--init", "--depth", "1");
  assert.equal(await project.git(outer, "rev-parse", "--is-shallow-repository"), "true");

  assertIncludes(await merge(project), REMOVED);
});

test("a worktree with a large build folder has time to go", async (project) => {
  const file = join(project.path, "limits");
  const code = `
    const limits = new WeakMap<AbortSignal, number>();
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (limit) => {
      const signal = timeout.call(AbortSignal, limit);
      limits.set(signal, limit);
      return signal;
    };
    const RealCommand = Deno.Command;
    class RecordedCommand extends RealCommand {
      constructor(name: string | URL, options: Deno.CommandOptions = {}) {
        super(name, options);
        const limit = options.signal && limits.get(options.signal);
        const line = JSON.stringify([[name, ...options.args ?? []].join(" "), limit]);
        Deno.writeTextFileSync(${JSON.stringify(file)}, line + "\\n", { append: true });
      }
    }
    Object.defineProperty(Deno, "Command", { value: RecordedCommand });`;
  assertIncludes(await project.run(project.main, ...await preloading(project, code)), REMOVED);

  const recorded = (await Deno.readTextFile(file)).trim().split("\n").map((line) => {
    const entry: unknown = JSON.parse(line);
    assert(Array.isArray(entry) && typeof entry[0] === "string", line);
    return { command: entry[0], limit: entry[1] as unknown };
  });
  const limitOf = (start: string): unknown =>
    recorded.find(({ command }) => command.startsWith(start))?.limit;
  assert.equal(limitOf("git fetch"), 1 * MINUTES);
  assert.equal(limitOf("git push"), 10 * MINUTES);
  assert.equal(limitOf(`git worktree remove ${project.work}`), 10 * MINUTES);
});

test("a message file that is missing", async (project) => {
  assertIncludes(await refused(project, "-F", "nowhere"), "cannot be read");
  await assertUntouched(project);
});

test("a message that is empty or no text stops it", async (project) => {
  const file = await message(project, " \n\n");
  assertIncludes(await refused(project, "-F", file), "the message is empty");
  await Deno.writeFile(file, new Uint8Array([0x61, 0xff, 0x0a]));
  assertIncludes(await refused(project, "-F", file), "the message cannot be read");
  assertIncludes(await refused(project, "-F", "-"), "the message is empty");
  await assertUntouched(project);
});

test("a message from the input", async (project) => {
  const [name, ...args] = project.script(SCRIPT, "feat/x", "-F", "-");
  const options = { args, cwd: project.main, env: project.env, clearEnv: true } as const;
  await using running = new Deno.Command(name, { ...options, stdin: "piped", stdout: "null" })
    .spawn();
  await new Response("Better é\n\nWhy.\n").body?.pipeTo(running.stdin);

  assert((await running.status).success);
  const text = await project.git(project.main, "log", "-1", "--format=%B");
  assert.equal(text, "Better é\n\nWhy.");
});

test("no such branch", async (project) => {
  for (const name of ["main", "feat/none"]) {
    const said = await project.fails(project.main, ...project.script(SCRIPT, name));
    assertIncludes(said, `no branch ${name}`);
  }
  await assertUntouched(project);
});

test("a branch that changes nothing", async (project) => {
  await project.commit(project.work, { code: "old\n" }, "Undo it");

  const said = await refused(project, "-F", await message(project));
  assertIncludes(said, "feat/x changes nothing");
  await assertUntouched(project);
});

test("a commit that cannot be signed stops it", async (project) => {
  await project.git(project.main, "config", "commit.gpgsign", "true");
  await project.git(project.main, "config", "gpg.program", join(project.path, "nowhere"));

  assertIncludes(await refused(project), "`git commit-tree` failed: ");
  await assertUntouched(project);
});

test("an origin that does not answer stops it", async (project) => {
  const away = join(project.path, "away.git");
  await Deno.rename(project.remote, away);

  assertIncludes(await refused(project), "`git fetch` failed: ");
  await Deno.rename(away, project.remote);
  await assertUntouched(project);
});

test("an origin without a default branch stops it", async (project) => {
  await project.git(project.remote, "update-ref", "refs/heads/trunk", "main");
  await project.git(project.remote, "update-ref", "-d", "refs/heads/main");
  await project.git(project.main, "update-ref", "-d", "refs/remotes/origin/main");

  assertIncludes(await refused(project), "origin has no default branch");
  assert.equal(await project.git(project.remote, "log", "--format=%s", "trunk"), "change");
  assert(exists(project.work));
});

test("arguments that cannot be read merge nothing", async (project) => {
  for (const args of [[], ["feat/x", "main"], ["feat/x", "--force"], ["feat/x", "-F"]]) {
    const { code, errors } = await project.ran(project.main, project.script(SCRIPT, ...args));
    assert.equal(code, 2, args.join(" "));
    assertIncludes(errors, "usage: merge.ts");
  }
  await assertUntouched(project);
});

Deno.test("a remote that never answers ends the command at its limit", async () => {
  // Git starts another program for such a remote, which outlives git and keeps its output open.
  using server = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const command = ["git", "ls-remote", `http://127.0.0.1:${server.addr.port}/x`] as const;
  const start = performance.now();

  await assert.rejects(
    need(command, { seconds: 2 }),
    new Stop("`git ls-remote` took more than 2 seconds"),
  );
  assert(performance.now() - start < 30_000);
});

Deno.test("output that the limit cut off does not count", async () => {
  const command = [Deno.execPath(), "eval", "console.log('out')"] as const;
  const answer = ask(command, { seconds: 1 });
  // The limit passes while this process does nothing, as when the computer sleeps.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);

  assert([null, "out"].includes(await answer));
});

Deno.test("a command that fails, that is too slow or that is not installed", async () => {
  const deno = Deno.execPath();
  const slow = [deno, "eval", "setTimeout(() => {}, 100_000)"] as const;
  const failed = [deno, "eval", "console.log('out'); Deno.exit(3)"] as const;
  const missing = ["no-such-program"] as const;

  await assert.rejects(
    need(slow, { seconds: 1 }),
    new Stop(`\`${deno} eval\` took more than 1 seconds`),
  );
  await assert.rejects(need(failed), new Stop(`\`${deno} eval\` failed: out`));
  await assert.rejects(need(missing), new Stop("no-such-program is not installed"));
  assert.equal(await ask(slow, { seconds: 1 }), null);
  assert.equal(await ask(failed), null);
  assert.equal(await ask(missing), null);
});
