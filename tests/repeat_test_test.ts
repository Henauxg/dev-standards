import assert from "node:assert/strict";
import { join } from "node:path";

import {
  assertIncludes,
  crate,
  type Ended,
  exists,
  HAS_CARGO,
  ON_WINDOWS,
  Project,
} from "./repos.ts";

const SCRIPT = "skills/implementation/repeat_test.ts";
// `beside` fails only when `noisy` ran in the same process, as it does before it: on one thread, the
// tests run by name.
const CODE = `
#[cfg(test)]
mod tests {
    mod quiet {
        #[test]
        fn steady() {}

        #[test]
        fn beside() {
            assert!(!super::super::NOISE.load(std::sync::atomic::Ordering::SeqCst), "noise");
        }
    }

    #[test]
    fn noisy() {
        super::NOISE.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

#[cfg(test)]
static NOISE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
`;
const FILES = {
  "Cargo.toml": crate("demo"),
  ".gitignore": "target/\nCargo.lock\n",
  "src/lib.rs": CODE,
  "tests/more.rs": "#[test]\nfn outer() {}\n",
};

function test(
  name: string,
  fn: (project: Project) => Promise<void>,
  { ignore = false }: { readonly ignore?: boolean } = {},
): void {
  Deno.test({
    name,
    ignore: !HAS_CARGO || ignore,
    fn: async () => {
      await using project = await Project.of(FILES);
      project.env.RUST_TEST_THREADS = "1";
      await fn(project);
    },
  });
}

function repeat(project: Project, name: string, ...args: readonly string[]): Promise<Ended> {
  const command = project.script(SCRIPT, "demo", name, "--times", "3", ...args);
  return project.ran(project.work, command);
}

/** The worktrees that `--main` left beside the checkout. */
function leftFolders(project: Project): string[] {
  return [...Deno.readDirSync(project.path)].map(({ name }) => name)
    .filter((name) => name.startsWith("work-main-"));
}

test("a steady test passes every round", async (project) => {
  const { code, output } = await repeat(project, "tests::quiet::steady");

  assert.equal(code, 0);
  assert.deepEqual(output.split("\n"), [
    "Alone: 3 of 3 passed",
    "With tests::quiet: 3 of 3 passed",
    "With its whole binary: 3 of 3 passed",
  ]);
});

test("a test that fails beside others", async (project) => {
  const { code, output } = await repeat(project, "tests::quiet::beside");

  assert.equal(code, 1);
  assertIncludes(output, "Alone: 3 of 3 passed");
  assertIncludes(output, "With tests::quiet: 3 of 3 passed");
  assertIncludes(output, "With its whole binary: 0 of 3 passed");
  assertIncludes(output, "The first failure, with its whole binary");
  assertIncludes(output, "noise");
});

test("a test of another binary has no module", async (project) => {
  const { code, output } = await repeat(project, "outer");

  assert.equal(code, 0);
  assert.equal(output.split("\n").length, 2);
});

test("a name that is not whole runs nothing", async (project) => {
  const { code, errors } = await repeat(project, "steady");

  assert.equal(code, 2);
  assertIncludes(errors, "no test has the name steady");
});

test("a name that several binaries have runs nothing", async (project) => {
  await project.commit(project.work, { "tests/again.rs": "#[test]\nfn outer() {}\n" });

  const { code, output, errors } = await repeat(project, "outer");
  assert.equal(code, 2);
  assert.equal(output, "");
  assertIncludes(errors, "several binaries have outer: choose one after --");
  assert.equal((await repeat(project, "outer", "--", "--test", "again")).code, 0);
});

test("tests that do not build are no failure of the test", async (project) => {
  await project.commit(project.work, { "src/lib.rs": "broken\n" });

  const { code, errors } = await repeat(project, "tests::quiet::steady");
  assert.equal(code, 2);
  assertIncludes(errors, "the tests do not build");
});

test("arguments that cannot be read run nothing", async (project) => {
  const wrong = [["demo"], ["demo", "a", "b"], ["demo", "a", "--times", "x"], [
    "demo",
    "a",
    "--no",
  ]];
  for (const args of wrong) {
    const { code, errors } = await project.ran(project.work, project.script(SCRIPT, ...args));
    assert.equal(code, 2, args.join(" "));
    assertIncludes(errors, "usage: repeat_test.ts");
  }
});

test("the default branch is tried too and leaves nothing", async (project) => {
  const broken = CODE.replace("fn steady() {}", "fn steady() { panic!() }");
  await project.commit(project.work, { "src/lib.rs": broken });

  const { code, output } = await repeat(project, "tests::quiet::steady", "--main");
  assert.equal(code, 1);
  const [mine = "", theirs = ""] = output.split("On origin/main");
  assertIncludes(mine, "Alone: 0 of 3 passed");
  assertIncludes(theirs, "Alone: 3 of 3 passed");
  assert.equal((await project.git(project.main, "worktree", "list")).split("\n").length, 2);
  assert.deepEqual(leftFolders(project), []);
});

test("a default branch that cannot be checked out says why", async (project) => {
  await project.git(project.main, "remote", "remove", "origin");
  await project.git(project.main, "branch", "-q", "-m", "main", "trunk");

  const { code, errors } = await repeat(project, "tests::quiet::steady", "--main");
  assert.equal(code, 2);
  assertIncludes(errors, "invalid reference: master");
  assert.deepEqual(leftFolders(project), []);
});

test("Ctrl+C on the default branch leaves nothing", async (project) => {
  const began = join(project.path, "began");
  // It outlives cargo, and ends once the test deletes the file with its folder.
  const slow = `fn steady() {
            let began = std::path::Path::new(${JSON.stringify(began)});
            std::fs::write(began, "").unwrap();
            while began.exists() {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }`;
  const files = { "src/lib.rs": CODE.replace("fn steady() {}", slow) };
  await project.commit(project.main, files);
  await project.git(project.main, "push", "-q");

  const [name, ...args] = project.script(
    SCRIPT,
    "demo",
    "tests::quiet::steady",
    "--times",
    "1",
    "--main",
  );
  const { env, work: cwd } = project;
  const options = { args, cwd, env, clearEnv: true, stdin: "null", stdout: "null" } as const;
  await using running = new Deno.Command(name, options).spawn();
  const end = performance.now() + 120_000;
  while (!exists(began)) {
    assert(performance.now() < end, "the test on the default branch did not start");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(leftFolders(project).length, 1);
  running.kill("SIGINT");

  assert.equal((await running.status).code, 128 + 2);
  assert.deepEqual(leftFolders(project), []);
  assert.equal((await project.git(project.main, "worktree", "list")).split("\n").length, 2);
}, { ignore: ON_WINDOWS });
