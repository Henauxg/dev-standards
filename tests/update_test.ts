import assert from "node:assert/strict";
import { join } from "node:path";

import {
  assertIncludes,
  assertLacks,
  type Command,
  type Ended,
  exists,
  fields,
  type Files,
  ON_WINDOWS,
  realFiles,
  Temp,
  write,
} from "./repos.ts";

const MANIFEST = "docs/standards/dev-standards.json";
const DECLINED = "docs/dev-standards-declined.toml";
const SETTINGS = "docs/standards/rust/rustfmt.toml";
const README = "docs/standards/rust/README.md";
const CLIPPY = "clippy:\n    cargo clippy -q -- -D warnings";
const SETTINGS_100 = { "standards/rust/rustfmt.toml": "max_width = 100\n" };
const SETTINGS_90 = { "standards/rust/rustfmt.toml": "max_width = 90\n" };

/** The command that the documentation gives, for the project's own copy of the script. */
const OWN_COPY: readonly string[] = [
  ...["run", "-A", "--no-config", "--lock=docs/standards/deno.lock", "--frozen"],
  "docs/standards/update.ts",
];

/** A repository that stands for dev-standards, and a project that copies it. */
class Copy {
  private constructor(
    readonly temp: Temp,
    readonly source: string,
    readonly folder: string,
  ) {}

  static async of(temp: Temp): Promise<Copy> {
    const source = await temp.repo("source");
    await temp.commit(source, {
      "standards/rust/README.md": "one\n",
      "skills/a/SKILL.md": "a\n",
      "README.md": "x\n",
    });
    const folder = await temp.repo("project");
    await temp.commit(folder, { ".claude/skills/own/SKILL.md": "own\n", "docs/other.md": "o\n" });
    return new Copy(temp, source, folder);
  }

  command(...args: readonly string[]): Command {
    return this.temp.script("standards/update.ts", "--source", this.source, ...args);
  }

  update(...args: readonly string[]): Promise<string> {
    return this.temp.run(this.folder, ...this.command(...args));
  }

  refused(...args: readonly string[]): Promise<string> {
    return this.temp.fails(this.folder, ...this.command(...args));
  }

  /** Installs the version of the submodule. */
  install(...args: readonly string[]): Promise<string> {
    return this.temp.run(this.folder, ...this.installation(...args));
  }

  installRefused(...args: readonly string[]): Promise<string> {
    return this.temp.fails(this.folder, ...this.installation(...args));
  }

  private installation(...args: readonly string[]): Command {
    return this.temp.script("standards/update.ts", "--install", ...args);
  }

  /** Updates, and commits the copy. */
  async copied(): Promise<void> {
    await this.update();
    await this.git("commit", "-q", "-m", "copy");
  }

  git(...args: readonly string[]): Promise<string> {
    return this.temp.git(this.folder, ...args);
  }

  /** Commits to dev-standards. */
  publish(files: Files): Promise<string> {
    return this.temp.commit(this.source, files);
  }

  /** Commits to the project. */
  commit(files: Files): Promise<string> {
    return this.temp.commit(this.folder, files);
  }

  text(path: string): string {
    return Deno.readTextFileSync(join(this.folder, path));
  }

  has(path: string): boolean {
    return exists(join(this.folder, path));
  }

  async links(): Promise<string[]> {
    return linesOf(await this.git("ls-files", "-s", ".agents"));
  }

  async linked(): Promise<string[]> {
    return (await this.links()).map((line) => line.replace(/^.*\t/, ""));
  }

  /** Commits a link. It goes through the index, since Windows lets few users make a link. */
  async link(path: string, to: string): Promise<void> {
    const target = join(this.temp.path, "target");
    await Deno.writeTextFile(target, to);
    const blob = await this.git("hash-object", "-w", target);
    await this.git("update-index", "--add", "--cacheinfo", `120000,${blob},${path}`);
    await this.git("checkout-index", "-f", path);
    await this.git("commit", "-q", "-m", "link");
  }

  linkSkill(name: string): Promise<void> {
    return this.link(`.agents/skills/${name}`, `../../.claude/skills/${name}`);
  }

  linkSettings(): Promise<void> {
    return this.link("rustfmt.toml", SETTINGS);
  }

  async rootMode(): Promise<string> {
    return (await this.git("ls-files", "-s", "rustfmt.toml")).replace(/ .*$/, "");
  }

  /** The project's own copy of the script, with the submodule's remote as the source. */
  fromSubmodule(...args: readonly string[]): Promise<Ended> {
    return this.temp.ran(this.folder, [Deno.execPath(), ...OWN_COPY, ...args]);
  }

  /** What the project's own copy of the script printed. */
  async own(...args: readonly string[]): Promise<string> {
    const source = ["--source", this.source];
    return await this.temp.run(this.folder, Deno.execPath(), ...OWN_COPY, ...source, ...args);
  }

  /** Leaves what `update.py` leaves: the files of dev-standards and its manifest, staged. */
  async copyAsPythonDid(): Promise<void> {
    const commit = await this.temp.git(this.source, "rev-parse", "HEAD");
    await this.git("fetch", "-q", "--no-tags", this.source, "main");
    await this.git(
      "rm",
      "-r",
      "-q",
      "-f",
      "--ignore-unmatch",
      "docs/standards",
      ".claude/skills/a",
    );
    const listed = await this.git("ls-tree", "-r", commit, "--", "standards", "skills");
    const files: string[] = [];
    for (const line of linesOf(listed)) {
      const [about = "", from = ""] = line.split("\t");
      const [mode = "", , blob = ""] = about.split(" ");
      const path = from.replace(/^standards/, "docs/standards").replace(
        /^skills/,
        ".claude/skills",
      );
      await this.git("update-index", "--add", "--cacheinfo", `${mode},${blob},${path}`);
      files.push(`    "${path}": ["${mode}", "${blob}"]`);
    }
    await this.git("checkout-index", "-f", "-a");
    const text = `{\n  "commit": "${commit}",\n  "files": {\n${files.join(",\n")}\n  }\n}\n`;
    await write(this.folder, { [MANIFEST]: text });
    await this.git("add", "--", MANIFEST);
  }
}

function linesOf(text: string): string[] {
  return text === "" ? [] : text.split("\n");
}

function printed({ output, errors }: Ended): string {
  return `${output}\n${errors}`;
}

/** The real script and its lock file, as dev-standards has them. */
function realScript(): Files {
  return realFiles("standards/update.ts", "standards/deno.lock");
}

function test(name: string, fn: (project: Copy) => Promise<void>): void {
  Deno.test(name, async () => {
    await using temp = await Temp.create();
    await fn(await Copy.of(temp));
  });
}

test("the first copy is staged, and leaves the project's own files", async (project) => {
  assertIncludes(await project.update(), "Commit it");

  const staged = linesOf(await project.git("diff", "--cached", "--name-only"));
  assert.deepEqual(staged, [".claude/skills/a/SKILL.md", MANIFEST, README]);
  assert.equal(await project.git("diff"), "");
  assert.equal(project.text(".claude/skills/own/SKILL.md"), "own\n");
});

test("an update adds, changes and removes", async (project) => {
  await project.copied();
  await project.temp.git(project.source, "rm", "-q", "-r", "skills/a");
  await project.publish({ "standards/rust/README.md": "two\n", "skills/b/SKILL.md": "b\n" });
  await project.update();

  assert.equal(project.text(README), "two\n");
  assert.equal(project.text(".claude/skills/b/SKILL.md"), "b\n");
  assert(!project.has(".claude/skills/a"));
  assert.equal(project.text(".claude/skills/own/SKILL.md"), "own\n");
});

test("the same version changes nothing", async (project) => {
  await project.copied();

  assertIncludes(await project.update(), "Already the same");
  assert.equal(await project.git("status", "--porcelain"), "");
});

test("a copy that the project changed is kept until forced", async (project) => {
  await project.copied();
  await project.commit({ [README]: "mine\n" });

  assertIncludes(await project.refused(), README);
  assert.equal(project.text(README), "mine\n");
  await project.update("--force");
  assert.equal(project.text(README), "one\n");
});

test("uncommitted changes of a copy stop it", async (project) => {
  await project.copied();
  await write(project.folder, { [README]: "mine\n" });

  assertIncludes(await project.refused(), "uncommitted");
  assert.equal(project.text(README), "mine\n");
});

test("the check speaks only of a newer copy", async (project) => {
  assert.equal(await project.update("--check"), "", "nothing copied yet");
  await project.copied();
  assert.equal(await project.update("--check"), "", "the same commit");
  await project.publish({ "README.md": "y\n" });
  assert.equal(await project.update("--check"), "", "a file the project does not get");
  await project.publish({ "skills/a/SKILL.md": "newer\n" });

  const said = await project.update("--check");
  assertIncludes(said, "newer version (a)");
  assertIncludes(said, "/update-dev-standards");
  assert.equal(await project.git("status", "--porcelain"), "");
});

test("the check gives up on a remote that never answers", async (project) => {
  await project.copied();
  using server = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const start = performance.now();

  const source = `http://127.0.0.1:${server.addr.port}/x`;
  assertIncludes(await project.refused("--check", "--source", source), "took too long");
  assert(performance.now() - start < 40_000);
});

test("it reminds of the line that has agents read the rules", async (project) => {
  assertLacks(await project.update("--force"), "AGENTS.md");
  await project.publish({ "standards/develop.md": "rules\n" });
  assertIncludes(await project.update("--force"), "read @docs/standards/develop.md");
  assertIncludes(await project.update("--check"), "read @docs/standards/develop.md");

  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const line = "Before anything else, read @docs/standards/develop.md and follow it.\n";
    await write(project.folder, { [name]: line });
    assertLacks(await project.update("--force"), "@docs");
    await Deno.remove(join(project.folder, name));
  }
});

test("a project without agents' skills gets no links", async (project) => {
  await project.copied();

  assert.deepEqual(await project.links(), []);
});

test("a project with agents' skills gets a link to each skill", async (project) => {
  await project.linkSkill("own");
  await project.publish({ "skills/shared/helper.ts": "x\n" });
  await project.copied();

  assert.deepEqual(await project.linked(), [".agents/skills/a", ".agents/skills/own"]);
  assert((await project.links()).every((line) => line.startsWith("120000")));
  let skill = join(project.folder, ".agents/skills/a");
  if (ON_WINDOWS && Deno.statSync(skill).isFile) {
    // Where it may make no link, Git writes a file that holds the path.
    skill = join(skill, "..", Deno.readTextFileSync(skill));
  }
  assert.equal(Deno.readTextFileSync(join(skill, "SKILL.md")), "a\n");

  await project.temp.git(project.source, "rm", "-q", "-r", "skills/a");
  await project.publish({ "skills/b/SKILL.md": "b\n" });
  await project.update();
  assert.deepEqual(await project.linked(), [".agents/skills/b", ".agents/skills/own"]);
});

test("a link made by hand is taken over", async (project) => {
  await project.copied();
  await project.linkSkill("a");

  assertIncludes(await project.update(), "Commit it");
  await project.git("commit", "-q", "-m", "links");
  assertIncludes(await project.update(), "Already the same");
});

test("a link to the settings becomes a copy that follows them", async (project) => {
  await project.publish(SETTINGS_100);
  await project.linkSettings();
  await project.copied();

  assert.equal(await project.rootMode(), "100644");
  assert(!Deno.lstatSync(join(project.folder, "rustfmt.toml")).isSymlink);
  assert.equal(project.text("rustfmt.toml"), "max_width = 100\n");
  assertIncludes(await project.update(), "Already the same");

  await project.publish(SETTINGS_90);
  await project.copied();
  assert.equal(project.text("rustfmt.toml"), "max_width = 90\n");
  assert.equal(await project.git("status", "--porcelain"), "");
});

test("the check speaks of a link left at the same version", async (project) => {
  await project.publish(SETTINGS_100);
  await project.copied();
  await project.linkSettings();

  assertIncludes(await project.update("--check"), "(rustfmt.toml)");
  await project.copied();
  assert.equal(await project.rootMode(), "100644");
  assert.equal(await project.update("--check"), "");
});

test("a copy of the settings follows them", async (project) => {
  await project.publish(SETTINGS_100);
  await project.copied();
  await project.commit({ "rustfmt.toml": "max_width = 100\n" });
  await project.publish({ "README.md": "y\n" });
  assert.equal(await project.update("--check"), "");

  await project.publish(SETTINGS_90);
  await project.copied();
  assert.equal(project.text("rustfmt.toml"), "max_width = 90\n");

  await project.commit({ "rustfmt.toml": "max_width = 80\n" });
  assertIncludes(await project.refused(), "\nrustfmt.toml");
  assert.equal(project.text("rustfmt.toml"), "max_width = 80\n");
});

test("settings of the project's own are left alone", async (project) => {
  await project.publish(SETTINGS_100);
  await project.copied();
  assert(!project.has("rustfmt.toml"));

  await project.commit({ "rustfmt.toml": "max_width = 80\n" });
  await project.publish(SETTINGS_90);
  await project.copied();
  assert.equal(project.text("rustfmt.toml"), "max_width = 80\n");
  assert(!Object.hasOwn(fields(fields(JSON.parse(project.text(MANIFEST))).files), "rustfmt.toml"));
});

test("a skill of the project's own with the same name is kept", async (project) => {
  await project.copied();
  await project.commit({ ".claude/skills/b/SKILL.md": "mine\n" });
  await project.publish({ "skills/b/SKILL.md": "b\n" });

  assertIncludes(await project.refused(), ".claude/skills/b/SKILL.md");
  assert.equal(project.text(".claude/skills/b/SKILL.md"), "mine\n");
});

test("a manifest that names another file removes nothing", async (project) => {
  await project.copied();
  const manifest = fields(JSON.parse(project.text(MANIFEST)));
  const files = { ...fields(manifest.files), "docs/other.md": ["100644", "0"] };
  await project.commit({ [MANIFEST]: JSON.stringify({ ...manifest, files }) });

  assertIncludes(await project.refused("--force"), "which is no copy");
  assert.equal(project.text("docs/other.md"), "o\n");
});

test("a manifest that cannot be read stops it", async (project) => {
  await project.copied();
  for (const text of ["{", "{}", '{"commit": "x", "files": {"docs/other.md": "100644"}}']) {
    await project.commit({ [MANIFEST]: text });
    assertIncludes(await project.refused(), `${MANIFEST} cannot be read`);
  }

  const inUtf16 = Uint8Array.of(0xff, 0xfe, 0x7b, 0, 0x7d, 0);
  await Deno.writeFile(join(project.folder, MANIFEST), inUtf16);
  await project.commit({});
  assertIncludes(await project.refused(), `${MANIFEST} cannot be read`);
});

test("Python code that no recipe checks is named", async (project) => {
  await project.publish({ "standards/just/python.just": "", "skills/a/run.py": "\n" });
  // The copies are not the project's own code.
  assertLacks(await project.update(), "Python");
  await project.commit({ "tools/own.py": "\n", "Justfile": "check:\n" });
  assertIncludes(await project.update(), "Python code yet, such as tools/own.py");
  assertIncludes(await project.update("--check"), "Python code yet, such as tools/own.py");
  const others = [
    "# To do: import python.just\n",
    "mod py 'docs/standards/just/python.just'\n",
  ];
  for (const other of others) {
    await project.commit({ "Justfile": other });
    assertIncludes(await project.update(), "Python code yet");
  }

  const recipes = "import '../docs/standards/just/python.just'\n";
  await project.commit({
    "Justfile": "import 'just/dev.just'\n",
    "just/dev.just": `\ufeff${recipes}`,
  });
  assertLacks(await project.update(), "Python");
  assert.equal(await project.update("--check"), "");
});

test("a Clippy command without the lints is named", async (project) => {
  await project.publish({ "standards/rust/lints.txt": "", "standards/just/rust.just": CLIPPY });
  // The copy is not the project's own recipe.
  assertLacks(await project.update(), "clippy");
  await project.commit({ "justfile": CLIPPY });
  const first = await project.update();
  assertIncludes(first, "  cargo clippy -q -- -D warnings");
  assertIncludes(first, "Import docs/standards/just/rust.just first");
  assertIncludes(first, '  clippy-lints-clippy = "<reason>"');

  const good = "import 'docs/standards/just/rust.just'\n" +
    "all-shared := '-- -D warnings ' + clippy_lints\n" +
    "# Not cargo clippy.\na:\n    cargo clippy {{ all-shared }}\n" +
    "    cargo clippy {{ clippy_lints }}\n";
  await project.commit({ "justfile": `${good}b:\n    cargo clippy -p b # →\n` });
  const second = await project.update("--check");
  const named = linesOf(second).filter((line) => line.includes("cargo clippy"));
  assert.deepEqual(named, ["  cargo clippy -p b # →"]);
  assertLacks(second, "Import");

  await project.commit({ "justfile": good });
  assert.equal(await project.update("--check"), "");
});

test("the Clippy command of one recipe can be declined", async (project) => {
  await project.publish({ "standards/rust/lints.txt": "" });
  await project.update();
  const recipes =
    "@fuzz *args: a\n    cargo clippy -p f\n[unix]\nb:\n    cd b\n\n    cargo clippy -p b\n";
  await project.commit({ "justfile": recipes, [DECLINED]: 'clippy-lints-fuzz = "x"\n' });

  const said = await project.update("--check");
  assertIncludes(said, "`b` runs Clippy");
  assertIncludes(said, '  clippy-lints-b = "<reason>"');
  assertLacks(said, "fuzz");
  assertLacks(said, "-p f");
});

test("the suggestions need no network", async (project) => {
  await project.publish({ "standards/rust/cargo_config.toml": "" });
  await project.copied();
  await project.commit({ "Cargo.toml": "[package]\n" });
  await Deno.rename(project.source, join(project.temp.path, "gone"));

  const all = printed(await project.temp.ran(project.folder, project.command("--check")));
  assertIncludes(all, '  cargo-settings = "<reason>"');
  assertIncludes(all, "dev-standards: ");
});

test("a project that lacks the settings of Cargo is told", async (project) => {
  await project.publish({ "standards/rust/cargo_config.toml": "" });
  // This project has no Rust code yet.
  assertLacks(await project.update(), "Cargo");
  await project.commit({ "Cargo.toml": "[package]\n" });
  const line = 'include = ["../docs/standards/rust/cargo_config.toml"]';
  assertIncludes(await project.update("--check"), line);

  for (const other of [`# ${line}\n`, `[env]\n${line}\n`, "include = 1\n", "[\n"]) {
    await project.commit({ ".cargo/config.toml": other });
    assertIncludes(await project.update("--check"), line);
  }

  // Cargo reads this table, but the package that the script uses does not.
  const newer = "[env]\nA = {\n    value = 'x',\n}\n";
  await project.commit({ ".cargo/config.toml": newer });
  assertIncludes(await project.update("--check"), line);
  await project.commit({ ".cargo/config.toml": `${line}\n${newer}` });
  assert.equal(await project.update("--check"), "");

  await project.commit({ ".cargo/config.toml": `${line}\n` });
  assert.equal(await project.update("--check"), "");
});

test("a suggestion that the project declined is left out", async (project) => {
  await project.publish({
    "standards/rust/cargo_config.toml": "",
    "standards/just/python.just": "",
  });
  await project.commit({ "Cargo.toml": "[package]\n", "own.py": "\n" });
  const first = await project.update();
  assertIncludes(first, "Cargo does not read");
  assertIncludes(first, "Python code yet");
  assertIncludes(first, `${DECLINED}, with the reason:\n  python-recipes = "<reason>"\n`);

  await project.commit({ [DECLINED]: '\ufeffcargo-settings = "x"\nother-point = "y"\n' });
  for (const said of [await project.update("--check"), await project.update()]) {
    assertLacks(said, "Cargo");
    assertLacks(said, "cargo-settings");
    assertIncludes(said, '  python-recipes = "<reason>"');
  }

  await project.commit({ [DECLINED]: 'cargo-settings = "x"\npython-recipes = "y"\n' });
  assert.equal(await project.update("--check"), "");
});

test("the line on the rules can be declined", async (project) => {
  await project.publish({ "standards/develop.md": "rules\n" });
  assertIncludes(await project.update(), '  shared-rules = "<reason>"');
  await project.commit({ [DECLINED]: 'shared-rules = "x"\n' });
  assertLacks(await project.update(), "Agents");
});

test("a suggestion is declined only with a reason, in a valid file", async (project) => {
  await project.publish({ "standards/rust/cargo_config.toml": "" });
  await project.commit({ "Cargo.toml": "[package]\n" });
  await project.update();
  for (const reason of ['""', '" "', "true", '{ reason = "x" }']) {
    await project.commit({ [DECLINED]: `cargo-settings = ${reason}\n` });
    assertIncludes(await project.update("--check"), "Cargo does not read");
  }
  await project.commit({ [DECLINED]: "cargo-settings = no\n" });
  const invalid = await project.update("--check");
  assertIncludes(invalid, `${DECLINED} cannot be read`);
  assertIncludes(invalid, "Cargo does not read");

  await project.git("rm", "-q", "Cargo.toml");
  await project.commit({});
  const alone = await project.update("--check");
  assertIncludes(alone, `${DECLINED} cannot be read`);
  assertLacks(alone, "<reason>");
});

test("migrations that no recipe checks are named", async (project) => {
  await project.publish({ "standards/databases/migrations.ts": "" });
  await project.copied();
  await project.commit({
    "migrations/2026-01-02-030405_users/up.sql": "",
    "data/1_users.sql": "",
  });
  assertLacks(await project.update(), "migrations");

  await project.commit({
    "migrations/0001_users.sql": "",
    "crates/app/migrations/2_titles.up.sql": "",
  });
  const said = await project.update("--check");
  assertIncludes(said, 'migrations := "crates/app/migrations migrations"');
  assertIncludes(said, '  sqlx-migrations = "<reason>"');
  await project.commit({ [DECLINED]: 'sqlx-migrations = "x"\n' });
  assertLacks(await project.update("--check"), "migrations");

  await project.git("rm", "-q", DECLINED);
  await project.commit({ "justfile": 'migrations := "migrations"\n' });
  assertLacks(await project.update(), "migrations");
});

test("an own Clippy recipe that skips the helper crate is named", async (project) => {
  await project.publish({ "standards/rust/workspace_hack.ts": "" });
  await project.update();
  await project.commit({
    "a/Cargo.toml": "[package]\n",
    "b/Cargo.toml": "[package]\n",
    "Cargo.toml": "[workspace]\n",
    "justfile": "clippy:\n",
  });
  assert.equal(await project.update("--check"), "", "the helper crate is optional");
  await project.commit({ ".config/hakari.toml": "", "justfile": "clippy := 'x'\n" });
  assertLacks(await project.update("--check"), "check-workspace-hack");
  await project.commit({ "justfile": "clippy-fuzz:\n" });
  assertLacks(await project.update("--check"), "check-workspace-hack");
  for (const recipe of ["clippy:\n", "@clippy *args: fmt\n", 'clippy args="":\n']) {
    await project.commit({ "justfile": recipe });
    assertIncludes(await project.update("--check"), "Add `check-workspace-hack`");
  }
  await project.commit({ "justfile": "clippy: check-workspace-hack\n" });
  assertLacks(await project.update("--check"), "check-workspace-hack");
});

test("a project that update.py updated last goes on with update.ts", async (project) => {
  await project.publish({ "standards/update.py": "old\n" });
  await project.copyAsPythonDid();
  await project.git("commit", "-q", "-m", "a copy with the old script");

  await project.temp.git(project.source, "rm", "-q", "standards/update.py");
  await project.publish(realScript());
  await project.copyAsPythonDid();
  await project.git("commit", "-q", "-m", "a copy with the new script");
  assert(!project.has("docs/standards/update.py"));

  assert.equal(await project.own("--check"), "");
  assertIncludes(await project.own(), "Already the same");
  assert.equal(await project.git("status", "--porcelain"), "");

  await project.publish({ "skills/a/SKILL.md": "newer\n" });
  const said = await project.own("--check");
  assertIncludes(said, "newer version (a)");
  assert(said.endsWith(`\ndeno ${OWN_COPY.join(" ")}`), said);
  assertIncludes(await project.own(), "Commit it");
  assert.equal(project.text(".claude/skills/a/SKILL.md"), "newer\n");
  // Only the commit and the changed file differ, so the manifest has the same format as before.
  const changed = await project.git("diff", "--cached", "--numstat", "--", MANIFEST);
  assert.equal(changed, `2\t2\t${MANIFEST}`);
  await project.git("commit", "-q", "-m", "copy");
  assert.equal(await project.own("--check"), "");
});

test("the documented command leaves the project's own deno.lock alone", async (project) => {
  await project.publish(realScript());
  await project.copied();
  const lock = '{\n  "version": "5"\n}\n';
  await project.commit({ "deno.json": '{ "imports": {} }\n', "deno.lock": lock });
  await project.publish({ "skills/a/SKILL.md": "newer\n" });

  assertIncludes(await project.own("--check"), "newer version (a)");
  assertIncludes(await project.own(), "Commit it");
  assert.equal(project.text(".claude/skills/a/SKILL.md"), "newer\n");
  assert.equal(project.text("deno.lock"), lock);
  assert.equal(await project.git("status", "--porcelain", "--", "deno.json", "deno.lock"), "");
});

/** Gives the project dev-standards as a submodule, with git ignoring the copies, and installs it. */
async function withSubmodule(project: Copy): Promise<void> {
  await project.temp.allowLocalSubmodules();
  await project.git("rm", "-r", "-q", ".claude/skills/own");
  await project.publish({ ...realScript(), "skills/old/deep/file": "old\n" });
  await project.git(
    "submodule",
    "add",
    "-q",
    project.source.replaceAll("\\", "/"),
    "dev-standards",
  );
  await project.commit({ ".gitignore": "/docs/standards/\n/.claude/skills/\n/.agents/skills/\n" });
  assertIncludes(await project.install(), "Installed dev-standards");
}

test("a submodule is copied where git ignores it", async (project) => {
  await withSubmodule(project);

  assert.equal(project.text(README), "one\n");
  assert.equal(project.text(".claude/skills/old/deep/file"), "old\n");
  assert.equal(project.text(".agents/skills/old/deep/file"), "old\n");
  assert.equal(await project.git("status", "--porcelain"), "");
  assertLacks(await project.own("--check"), "newer version");
  // A second time changes nothing.
  await project.install();
  assert.equal(project.text(README), "one\n");
});

test("an update moves the submodule and copies its new version", async (project) => {
  await withSubmodule(project);
  await project.temp.git(project.source, "rm", "-r", "-q", "skills/old");
  const newest = await project.publish({ "skills/a/SKILL.md": "newer\n" });
  assertIncludes(await project.own("--check"), "newer version (a, old)");

  assertIncludes(await project.own(), "Moved the submodule");
  assert.equal(await project.git("status", "--porcelain"), "M  dev-standards");
  assertIncludes(await project.git("ls-files", "-s", "dev-standards"), newest);
  assert.equal(project.text(".claude/skills/a/SKILL.md"), "newer\n");
  assert(!project.has(".claude/skills/old"));
  assert(!project.has(".agents/skills/old"));
  assertLacks(await project.own("--check"), "newer version");
  assertIncludes(await project.own(), "Already the same");
});

test("an update with a submodule refreshes the rustfmt.toml of the root", async (project) => {
  await project.publish(SETTINGS_100);
  await withSubmodule(project);
  await project.commit({ "rustfmt.toml": SETTINGS_100["standards/rust/rustfmt.toml"] });
  await project.publish(SETTINGS_90);
  await project.own();
  assert.equal(project.text("rustfmt.toml"), "max_width = 90\n");
  assertIncludes(await project.git("status", "--porcelain"), "M  rustfmt.toml");

  await project.commit({ "rustfmt.toml": "max_width = 80\n" });
  await project.publish(SETTINGS_100);
  await project.own();
  assert.equal(project.text("rustfmt.toml"), "max_width = 80\n");
});

test("an uncommitted change of the root's rustfmt.toml stops the update", async (project) => {
  await project.publish(SETTINGS_100);
  await withSubmodule(project);
  await project.commit({ "rustfmt.toml": SETTINGS_100["standards/rust/rustfmt.toml"] });
  await project.publish(SETTINGS_90);
  await write(project.folder, { "rustfmt.toml": "max_width = 100\nmine = 1\n" });

  assertIncludes(await project.refused(), "rustfmt.toml has uncommitted changes");
  assertIncludes(project.text("rustfmt.toml"), "mine");
  assertLacks(await project.git("status", "--porcelain"), "dev-standards");
});

test("the check says when the copies are not those of the submodule", async (project) => {
  await withSubmodule(project);
  const newest = await project.publish({ "skills/a/SKILL.md": "newer\n" });
  await project.git("-C", "dev-standards", "fetch", "-q");
  await project.git("-C", "dev-standards", "checkout", "-q", newest);
  await project.commit({});

  const said = await project.own("--check");
  assertIncludes(said, "not of the version that the submodule has");
  assertIncludes(said, "--install");
});

test("after a pull, the new version installs itself", async (project) => {
  await withSubmodule(project);
  const old = await project.temp.git(project.source, "rev-parse", "HEAD");
  const newest = await project.publish({
    "standards/update.ts": 'Deno.writeTextFileSync("by-the-new-script", Deno.args.join());\n',
  });
  await project.git("-C", "dev-standards", "pull", "-q", "origin", "main");
  await project.commit({});
  // A pull moves only the recorded commit.
  await project.git("-C", "dev-standards", "checkout", "-q", old);
  await project.install("--force");
  assert.equal(await project.git("-C", "dev-standards", "rev-parse", "HEAD"), newest);
  assert.equal(project.text("by-the-new-script"), "--install,--force");
});

test("with a submodule, the suggestions name its recipes", async (project) => {
  await project.publish({
    "standards/rust/lints.txt": "",
    "standards/databases/migrations.ts": "",
    "standards/just/python.just": "",
    "standards/just/rust.just": CLIPPY,
  });
  await withSubmodule(project);
  await project.commit({ "justfile": CLIPPY, "own.py": "\n", "migrations/1_a.sql": "\n" });
  const said = await project.own("--check");
  assertIncludes(said, "Import dev-standards/standards/just/rust.just first");
  assertIncludes(said, "recipes of dev-standards/standards/just/python.just");
  assertIncludes(said, "import dev-standards/standards/just/rust.just in the justfile");
  assertLacks(said, "docs/standards/just");
});

test("an edited copy stops the installation", async (project) => {
  await withSubmodule(project);
  await write(project.folder, { [README]: "mine\n" });

  assertIncludes(await project.installRefused(), `drop it:\n${README}`);
  assert.equal(project.text(README), "mine\n");
  await project.install("--force");
  assert.equal(project.text(README), "one\n");
});

test("uncommitted changes in the submodule stop the update", async (project) => {
  await withSubmodule(project);
  await write(project.folder, { "dev-standards/README.md": "mine\n" });

  assertIncludes(await project.refused(), "has uncommitted changes");
  assert.equal(project.text("dev-standards/README.md"), "mine\n");
});

test("committed copies stop the installation", async (project) => {
  await project.publish(realScript());
  await project.copied();
  await project.temp.allowLocalSubmodules();
  await project.git(
    "submodule",
    "add",
    "-q",
    project.source.replaceAll("\\", "/"),
    "dev-standards",
  );

  assertIncludes(await project.installRefused(), "docs/standards/rust");
  assertIncludes(await project.installRefused(), MANIFEST);
  await project.git("rm", "-r", "-q", "docs/standards", ".claude/skills/a");
  const said = await project.install();
  assertIncludes(said, "Add these lines to .gitignore");
  assertIncludes(said, "/docs/standards/\n/.claude/skills/\n/.agents/skills/");
});

test("the installation leaves the files that a committed copy had elsewhere", async (project) => {
  await project.publish({ ...realScript(), ...SETTINGS_100 });
  await project.commit({ "rustfmt.toml": SETTINGS_100["standards/rust/rustfmt.toml"] });
  await project.copied();
  await project.publish({ "skills/a/SKILL.md": "newer\n" });
  await project.copied();
  assertIncludes(project.text(MANIFEST), '"rustfmt.toml"');
  await project.temp.allowLocalSubmodules();
  await project.git(
    "submodule",
    "add",
    "-q",
    project.source.replaceAll("\\", "/"),
    "dev-standards",
  );
  await project.git("rm", "-r", "-q", "--cached", "docs/standards", ".claude/skills/a");

  await project.install();
  assert(project.has("rustfmt.toml"));
});

test("an update takes the submodule's own remote", async (project) => {
  await withSubmodule(project);
  const wanted = await project.publish({ "skills/a/SKILL.md": "newer\n" });
  await project.publish({ "skills/a/SKILL.md": "newest\n" });

  assertIncludes(printed(await project.fromSubmodule("--check")), "newer version (a)");
  assertIncludes(printed(await project.fromSubmodule(wanted)), "Moved the submodule");
  assert.equal(project.text(".claude/skills/a/SKILL.md"), "newer\n");
  // So that the removal of a worktree finds the commit on the remote.
  const remotes = await project.git("-C", "dev-standards", "branch", "-r", "--contains", wanted);
  assertIncludes(remotes, "origin/main");
});

test("an update that fails leaves the submodule as it was", async (project) => {
  await project.publish({ "standards/update.ts": "Deno.exit(1);\n" });
  const old = await project.temp.git(project.source, "rev-parse", "HEAD");
  await withSubmodule(project);
  await project.refused(old);
  assert.equal(await project.git("status", "--porcelain"), "");

  await project.publish({ "standards/rust/README.md": "two\n" });
  await write(project.folder, { [README]: "mine\n" });
  assertIncludes(await project.refused(), "drop it");
  assert.equal(await project.git("status", "--porcelain"), "");
  assertIncludes(await project.update("--force"), "Moved the submodule");
  assert.equal(project.text(README), "two\n");
});

test("with a submodule, a link at the root becomes a copy", async (project) => {
  await project.publish(SETTINGS_100);
  await withSubmodule(project);
  await project.linkSettings();
  assertIncludes(await project.own(), "Copied rustfmt.toml");
  assert.equal(await project.rootMode(), "100644");
  await project.commit({});
  await project.publish(SETTINGS_90);

  await project.own();
  assert.equal(project.text("rustfmt.toml"), "max_width = 90\n");
  assert.equal(project.text(SETTINGS), "max_width = 90\n");
});

test("with a submodule, the project keeps its own skills", async (project) => {
  const own = ".agents/skills/own/SKILL.md";
  await project.commit({ [own]: "own\n" });
  await withSubmodule(project);
  await project.publish({ "README.md": "y\n" });
  assertLacks(await project.own("--check"), "newer version");
  assert.equal(project.text(own), "own\n");
});

test("a committed link to a skill stops the installation", async (project) => {
  await project.commit({ ".gitignore": "" });
  await project.linkSkill("a");
  await project.publish(realScript());
  await project.temp.allowLocalSubmodules();
  await project.git(
    "submodule",
    "add",
    "-q",
    project.source.replaceAll("\\", "/"),
    "dev-standards",
  );
  assertIncludes(await project.installRefused(), "\n.agents/skills/a");

  await project.git("rm", "-r", "-q", "--cached", ".agents", ".claude");
  await project.git("commit", "-q", "-m", "remove");
  await Deno.remove(join(project.folder, ".agents"), { recursive: true });
  await project.link(".agents/skills", "../.claude/skills");
  const said = await project.installRefused();
  assert(said.endsWith("own files:\n.agents/skills"), said);
});

test("only a project with the submodule can install", async (project) => {
  assertIncludes(await project.installRefused(), "has no submodule");
  for (const option of ["--check", "--source=x", "main"]) {
    assertIncludes(await project.installRefused(option), "usage:");
  }
});

test("the Cargo settings of a submodule are optional", async (project) => {
  await project.publish({ "standards/rust/cargo_config.toml": "[env]\n" });
  await withSubmodule(project);
  await project.commit({ "Cargo.toml": "[workspace]\n" });
  assertIncludes(await project.own("--check"), "optional = true");
});
