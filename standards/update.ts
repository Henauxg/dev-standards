/**
 * Copies the standards and the skills of dev-standards into the project it runs in.
 *
 *     deno run -A --no-config update.ts [ref]      copies a tag, a branch or a full commit hash
 *                                                  (main without one)
 *     deno run -A --no-config update.ts --check    says when main has a newer version, and changes
 *                                                  nothing
 *     deno run -A --no-config update.ts --install  copies the version of the submodule
 *
 * `standards/` goes to `docs/standards/` and `skills/` to `.claude/skills/`. A project that keeps
 * skills in `.agents/skills/` too, for other agents, gets a link there to each one. A `rustfmt.toml`
 * at the project's root that is the standard's, a link or a copy, becomes a copy that follows it.
 * The copy is staged, for the user to commit. `docs/standards/dev-standards.json` keeps what was
 * copied, so that the next update finds what the project changed since, and removes what
 * dev-standards dropped.
 *
 * A project can have dev-standards as the submodule `dev-standards` instead. Git then ignores the
 * copies, and `--install` makes them in each checkout, from the version that the submodule has. It also
 * copies the skills to `.agents/skills/`, for other agents. An update moves the submodule and stages
 * that.
 *
 * It also prints suggestions for a few things that the project's setup lacks.
 * `docs/dev-standards-declined.toml` lists the suggestions that the user declined, one per line, as a
 * name and a reason. The script does not print those. A line without a reason has no effect.
 *
 * It needs git and Deno 2.9 or later. It needs every permission, because Deno does not limit git,
 * which it starts. It imports no other file, because a project's first run reads
 * it from the web. SPDX-License-Identifier: MIT
 */

import { existsSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { parseArgs } from "node:util";

// deno-lint-ignore no-import-prefix -- a project has no import map for this file
import { parse as parseToml } from "jsr:@std/toml@1.0.11";

const SOURCE = "https://github.com/Henauxg/dev-standards";
const MANIFEST = "docs/standards/dev-standards.json";
const DECLINED = "docs/dev-standards-declined.toml";
const FOLDERS: ReadonlyMap<string, string> = new Map([
  ["standards", "docs/standards"],
  ["skills", ".claude/skills"],
]);
/** The file of a skill in a project, with the name of its folder. */
const SKILL = /^\.claude\/skills\/(?:.*\/)?([^/]+)\/SKILL\.md$/s;
/** Where a project that has dev-standards as a submodule keeps it. */
const SUBMODULE = "dev-standards";
const SUBMODULE_MODE = "160000";
const LINKS = ".agents/skills";
const LINK_MODE = "120000";
/**
 * Where a project with the submodule gets each folder. Other agents get copies and not links, because
 * git on Windows makes no links by default.
 */
const INSTALLED: readonly (readonly [string, string])[] = [...FOLDERS, ["skills", LINKS]];
// rustfmt reads the root's settings. They are no link: Git on Windows makes none by default.
const SETTINGS = "docs/standards/rust/rustfmt.toml";
const ROOT_SETTINGS = "rustfmt.toml";
const RULES = "docs/standards/develop.md";
const PYTHON_RECIPES = "python.just";
const RUST_RECIPES = "rust.just";
const CLIPPY_LINTS = "docs/standards/rust/lints.txt";
const CARGO_SETTINGS = "docs/standards/rust/cargo_config.toml";
const HACK_SCRIPT = "docs/standards/rust/workspace_hack.ts";
const HACK_SETTINGS = ".config/hakari.toml";
const MIGRATIONS_SCRIPT = "docs/standards/databases/migrations.ts";
const HACK_CHECK = "check-workspace-hack";
const SECONDS = 60;
const FETCH_SECONDS = 600;
const CHECK_SECONDS = 10;

const USAGE = `usage: update.ts [--check | --install] [--force] [--source <repository>] [ref]

Copies dev-standards into this project, staged.

  ref                     tag, branch or full commit hash (default: main)
  --check                 change nothing, and say when main is newer
  --install               copy the version of the submodule dev-standards, which git ignores
  --force                 drop the project's own changes
  --source <repository>   another repository to copy from (default: the submodule's own, or GitHub)
  -h, --help              show this text`;

type Commit = string & { readonly commit: unique symbol };

/** A reason to stop, for the user. */
class UpdateError extends Error {
  override name = "UpdateError";
}

/** A file as git's index has it. */
interface Entry {
  readonly mode: string;
  readonly blob: string;
}

/** Each file by its path, as git writes it. */
type Files = ReadonlyMap<string, Entry>;

interface Manifest {
  readonly commit: Commit;
  readonly files: Files;
}

// Git

interface GitOptions {
  readonly cwd?: string;
  readonly stdin?: string;
  readonly seconds?: number;
}

async function git(
  args: readonly [string, ...string[]],
  { cwd, stdin, seconds = SECONDS }: GitOptions = {},
): Promise<string> {
  const limit = AbortSignal.timeout(seconds * 1000);
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command("git", {
      args: [...args],
      ...(cwd === undefined ? {} : { cwd }),
      env: { GIT_TERMINAL_PROMPT: "0" },
      stdin: stdin === undefined ? "inherit" : "piped",
      stdout: "piped",
      stderr: "piped",
      signal: limit,
    }).spawn();
  } catch (error) {
    if (isMissing(error)) throw new UpdateError("git is not installed", { cause: error });
    throw error;
  }
  const [stdout, stderr] = await Promise.all([
    bytesOf(child.stdout, limit),
    bytesOf(child.stderr, limit),
    stdin === undefined ? undefined : write(child.stdin, stdin),
  ]);
  const { success } = await child.status;
  if (stdout === null || stderr === null || (limit.aborted && !success)) {
    throw new UpdateError(`git ${args[0]} took too long`);
  }
  if (!success) {
    const said = new TextDecoder().decode(stderr).trim();
    throw new UpdateError(said || `git ${args[0]} failed`);
  }
  // A path that is not UTF-8 must stop the script, because it would name another file.
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stdout);
}

/**
 * What comes until the stream ends, or `null` if the limit comes first. The program that git starts
 * for a remote can outlive git, and keep its output open.
 */
async function bytesOf(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  limit: AbortSignal,
): Promise<Uint8Array | null> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  try {
    const into = new WritableStream<Uint8Array<ArrayBuffer>>({
      write: (chunk) => void chunks.push(chunk),
    });
    await stream.pipeTo(into, { signal: limit });
  } catch (error) {
    if (limit.aborted) return null;
    throw error;
  }
  return new Blob(chunks).bytes();
}

async function write(stream: WritableStream<Uint8Array>, text: string): Promise<void> {
  const writer = stream.getWriter();
  try {
    await writer.write(new TextEncoder().encode(text));
    await writer.close();
  } catch (error) {
    // Git may end before it read everything. Its exit code tells whether that is a failure.
    if (!(error instanceof Deno.errors.BrokenPipe)) throw error;
  }
}

/** The entries of a list that git printed with `-z`. */
function entriesOf(listed: string): string[] {
  return listed.split("\0").filter(Boolean);
}

/** The paths of the index that match one of the patterns, or all of them without a pattern. */
async function tracked(...patterns: readonly string[]): Promise<string[]> {
  return entriesOf(await git(["ls-files", "-z", "--", ...patterns]));
}

/** The path and the file that git prints on a line of `ls-tree` or of `ls-files -s`. */
function pathAndEntry(line: string): readonly [string, Entry] {
  const [, mode, blob, path] = /^(\d+) (?:[a-z]+ )?([\da-f]+)[^\t]*\t(.+)$/s.exec(line) ?? [];
  if (mode === undefined || blob === undefined || path === undefined) {
    throw new UpdateError(`git listed a file in an unknown way: ${line}`);
  }
  return [path, { mode, blob }];
}

// The files

function isMissing(error: unknown): boolean {
  return error instanceof Deno.errors.NotFound;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The file's text, or `null` when it is missing. Leaves out the mark that Windows may start it with.
 * `fatal` refuses a file that is not UTF-8, with a `TypeError`.
 */
async function read(path: string, { fatal }: { readonly fatal: boolean }): Promise<string | null> {
  try {
    const text = new TextDecoder("utf-8", { fatal }).decode(await Deno.readFile(path));
    return text.replaceAll(/\r\n?/g, "\n");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** The standards and the skills of the commit, by their paths in a project. */
async function copiesOf(commit: Commit, options: GitOptions = {}): Promise<Map<string, Entry>> {
  const files = new Map<string, Entry>();
  const listed = await git(["ls-tree", "-r", "-z", commit, "--", ...FOLDERS.keys()], options);
  for (const [path, entry] of entriesOf(listed).map(pathAndEntry)) {
    const slash = path.indexOf("/");
    const folder = FOLDERS.get(path.slice(0, slash));
    if (folder === undefined) throw new Error(`git listed ${path}, which was not asked for`);
    files.set(`${folder}${path.slice(slash)}`, entry);
  }
  if (files.size === 0) throw new UpdateError(`${commit} has no standards or skills`);
  return files;
}

/** What an installation of the commit makes, by its paths in a project. */
async function installedFrom(commit: Commit, options: GitOptions = {}): Promise<Files> {
  const files = await copiesOf(commit, options);
  const skills = `${FOLDERS.get("skills")}/`;
  const forOthers = [...files].filter(([path]) => path.startsWith(skills))
    .map(([path, entry]) => [`${LINKS}/${path.slice(skills.length)}`, entry] as const);
  return new Map([...files, ...forOthers]);
}

/** Each file the project gets, by its path there. */
async function filesOf(commit: Commit, copied: Files): Promise<Files> {
  const files = await copiesOf(commit);
  if (await git(["ls-files", "--", LINKS]) !== "") {
    for (const [path, link] of await linksTo(files)) files.set(path, link);
  }
  const settings = files.get(SETTINGS);
  if (settings !== undefined && await rootSettings(copied) !== null) {
    files.set(ROOT_SETTINGS, settings);
  }
  return files;
}

/** The rustfmt settings at the project's root, unless they are its own. */
async function rootSettings(copied: Files): Promise<Entry | null> {
  const found = (await stagedFiles([ROOT_SETTINGS])).get(ROOT_SETTINGS);
  if (found === undefined) return null;
  const blob = (await git(["hash-object", "--stdin"], { stdin: SETTINGS })).trim();
  const isStandard = copied.has(ROOT_SETTINGS) || isSame(found, { mode: LINK_MODE, blob }) ||
    isSame(found, copied.get(SETTINGS));
  return isStandard ? found : null;
}

async function linksTo(files: Files): Promise<Files> {
  const links = new Map<string, Entry>();
  for (const path of files.keys()) {
    const [, skill] = SKILL.exec(path) ?? [];
    if (skill !== undefined) {
      const target = `../../.claude/skills/${skill}`;
      // `-w` keeps the link's text in the repository, where the index looks for it.
      const blob = (await git(["hash-object", "-w", "--stdin"], { stdin: target })).trim();
      links.set(`${LINKS}/${skill}`, { mode: LINK_MODE, blob });
    }
  }
  return links;
}

async function stagedFiles(places: readonly string[]): Promise<Files> {
  const listed = await git(["ls-files", "-s", "-z", "--", ...places]);
  return new Map(entriesOf(listed).map(pathAndEntry));
}

function isSame(one: Entry | undefined, other: Entry | undefined): boolean {
  return one?.mode === other?.mode && one?.blob === other?.blob;
}

/** The paths that only one of them has, or that they have with another content. */
function differing(one: Files, other: Files): string[] {
  const paths = new Set([...one.keys(), ...other.keys()]);
  return [...paths].filter((path) => !isSame(one.get(path), other.get(path)));
}

/** What the copy replaces whole: a skill's or a standard's folder, or a file beside them. */
function placesOf(paths: Iterable<string>): string[] {
  const folders = [...FOLDERS.values(), LINKS].map((folder) => `${folder}/`);
  const places = new Set<string>();
  for (const path of paths) {
    if (path === ROOT_SETTINGS) {
      places.add(path);
      continue;
    }
    const folder = folders.find((folder) => path.startsWith(folder));
    if (folder === undefined) throw new UpdateError(`${MANIFEST} names ${path}, which is no copy`);
    places.add(folder + path.slice(folder.length).split("/")[0]);
  }
  return [...places].sort();
}

// The manifest

function manifestFrom(about: unknown): Manifest {
  if (!isRecord(about) || typeof about.commit !== "string" || !isRecord(about.files)) {
    throw new Error("it names no commit or no files");
  }
  const files = Object.entries(about.files).map(([path, file]) => [path, entryFrom(file)] as const);
  return { commit: about.commit as Commit, files: new Map(files) };
}

function entryFrom(about: unknown): Entry {
  if (Array.isArray(about) && about.length === 2) {
    const [mode, blob]: unknown[] = about;
    if (typeof mode === "string" && typeof blob === "string") return { mode, blob };
  }
  throw new Error(`${JSON.stringify(about)} is no mode and blob`);
}

/** The manifest, or `null` if there is none. Throws an `UpdateError` if its text cannot be read. */
async function readManifest(): Promise<Manifest | null> {
  let bytes: Uint8Array;
  try {
    bytes = await Deno.readFile(MANIFEST);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return manifestFrom(JSON.parse(text));
  } catch (error) {
    throw new UpdateError(`${MANIFEST} cannot be read: ${messageOf(error)}`, { cause: error });
  }
}

/** One line per file, for a short manifest with a readable diff. */
function manifestText({ commit, files }: Manifest): string {
  const lines = [...files].map(([path, { mode, blob }]) =>
    `    ${asciiJson(path)}: [${asciiJson(mode)}, ${asciiJson(blob)}]`
  );
  return `{\n  "commit": ${asciiJson(commit)},\n  "files": {\n${lines.join(",\n")}\n  }\n}\n`;
}

/** The text in JSON, with every character outside of ASCII escaped, so that updates keep one format. */
function asciiJson(text: string): string {
  return JSON.stringify(text).replaceAll(
    /[\u007f-\uffff]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// The update

interface UpdateOptions {
  readonly force: boolean;
}

async function update(source: string, ref: string, { force }: UpdateOptions): Promise<string> {
  await git(["fetch", "-q", "--no-tags", source, ref], { seconds: FETCH_SECONDS });
  const commit = (await git(["rev-parse", "FETCH_HEAD^{commit}"])).trim() as Commit;
  const copied: Files = (await readManifest())?.files ?? new Map();
  const files = await filesOf(commit, copied);
  const places = placesOf([...copied.keys(), ...files.keys()]);
  if (!force) await refuseChanges(copied, files, places);
  const shown = (await git(["log", "-1", "--format=%h (%s)", commit])).trim();
  if (
    differing(files, copied).length === 0 &&
    differing(await stagedFiles(places), files).length === 0
  ) {
    return `Already the same as dev-standards ${shown}.`;
  }

  await git(["rm", "-r", "-q", "-f", "--ignore-unmatch", "--", ...places]);
  const entries = [...files].map(([path, { mode, blob }]) => `${mode} ${blob}\t${path}\n`);
  await git(["update-index", "--add", "--index-info"], { stdin: entries.join("") });
  await git(["checkout-index", "-f", "-z", "--stdin"], { stdin: [...files.keys()].join("\0") });
  await Deno.writeTextFile(MANIFEST, manifestText({ commit, files }));
  await git(["add", "--", MANIFEST]);
  return `Copied dev-standards ${shown}. Commit it.`;
}

/** Stops the script if the copy would undo a change of the project. */
async function refuseChanges(
  copied: Files,
  files: Files,
  places: readonly string[],
): Promise<void> {
  const changed = (await git(["status", "--porcelain", "--", ...places, MANIFEST])).trimEnd();
  if (changed !== "") {
    throw new UpdateError(
      `These copies have uncommitted changes. Commit or restore them first:\n${changed}`,
    );
  }
  if (copied.size === 0) return;
  const staged = await stagedFiles(places);
  // A file the project added itself is no edit when it is what the copy would put there. The root's
  // settings are in `files` only when they are the standard's.
  const added = [...staged].filter(([path, entry]) =>
    files.has(path) && !copied.has(path) &&
    (path === ROOT_SETTINGS || isSame(entry, files.get(path)))
  );
  const edited = differing(staged, new Map([...copied, ...added]));
  if (edited.length > 0) {
    throw new UpdateError(
      "The project changed these copies, and an update would undo that. Make the change in " +
        `dev-standards, or pass --force to drop it:\n${edited.sort().join("\n")}`,
    );
  }
}

// The submodule

/** The commit of dev-standards that the project records, or `null` if it has no such submodule. */
async function recordedCommit(): Promise<Commit | null> {
  const entry = (await stagedFiles([SUBMODULE])).get(SUBMODULE);
  return entry?.mode === SUBMODULE_MODE ? entry.blob as Commit : null;
}

/** The copies that the last installation made. A manifest of committed copies names other files too. */
async function installed(): Promise<Files> {
  const files = (await readManifest())?.files ?? new Map<string, Entry>();
  const folders = INSTALLED.map(([, target]) => `${target}/`);
  return new Map([...files].filter(([path]) => folders.some((folder) => path.startsWith(folder))));
}

/** Copies the version that the project records from the submodule, where git ignores the copies. */
async function install({ force }: UpdateOptions): Promise<string[]> {
  if (await recordedCommit() === null) {
    throw new UpdateError(
      `the project has no submodule ${SUBMODULE}, so there is nothing to install`,
    );
  }
  const inSubmodule = { cwd: SUBMODULE };
  const old = await submoduleHead();
  await git(["submodule", "update", "-q", "--init", "--", SUBMODULE], { seconds: FETCH_SECONDS });
  const commit = (await git(["rev-parse", "HEAD"], inSubmodule)).trim() as Commit;
  if (old !== null && old !== commit) {
    // After a pull, this script can be the old version's.
    await installWith(`${SUBMODULE}/standards`, { force });
    return [];
  }
  const files = await installedFrom(commit, inSubmodule);
  const copied = await installed();
  const places = placesOf([...copied.keys(), ...files.keys()]);
  const committed = placesOf((await stagedFiles([...places, MANIFEST])).keys());
  // The whole folder can be a link, such as one from `.agents/skills` to `.claude/skills`.
  const targets = INSTALLED.map(([, target]) => target);
  const whole = await stagedFiles(targets);
  committed.push(...targets.filter((target) => whole.has(target)));
  if (committed.length > 0) {
    throw new UpdateError(
      "The project has committed files where the copies go. Remove committed copies of " +
        "dev-standards and links to them with `git rm -r`. Move or rename the project's own files:\n" +
        committed.join("\n"),
    );
  }
  if (!force) await refuseEdits(copied, files);

  for (const path of copied.keys()) if (!files.has(path)) await removeCopy(path);
  for (const [folder, target] of INSTALLED) {
    // Git writes `skills/a` at `.claude/skills/a` when the prefix is `.claude/`.
    const prefix = `${join(Deno.cwd(), dirname(target))}/`;
    const listed = await git(
      ["ls-tree", "-r", "-z", "--name-only", commit, "--", folder],
      inSubmodule,
    );
    await git(["checkout-index", "-q", "-f", "-z", "--stdin", `--prefix=${prefix}`], {
      ...inSubmodule,
      stdin: listed,
    });
  }
  await Deno.writeTextFile(MANIFEST, manifestText({ commit, files }));
  const shown = (await git(["log", "-1", "--format=%h (%s)", commit], inSubmodule)).trim();
  return [`Installed dev-standards ${shown}.`, await ignoreReminder(places)];
}

/** Stops the script if the copy would replace a file that differs from the last copy. */
async function refuseEdits(copied: Files, files: Files): Promise<void> {
  const present = [...new Set([...copied.keys(), ...files.keys()])].filter(existsSync);
  if (present.length === 0) return;
  const hashes = await git(["hash-object", "--stdin-paths"], { stdin: `${present.join("\n")}\n` });
  const blobs = hashes.trimEnd().split("\n");
  const edited = present.filter((path, at) =>
    blobs[at] !== copied.get(path)?.blob && blobs[at] !== files.get(path)?.blob
  );
  if (edited.length > 0) {
    throw new UpdateError(
      "These copies were edited, and git does not track them. Make the change in dev-standards, " +
        `or pass --force to drop it:\n${edited.sort().join("\n")}`,
    );
  }
}

/** Removes a file that dev-standards dropped, and the folders that it leaves empty. */
async function removeCopy(path: string): Promise<void> {
  try {
    await Deno.remove(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const kept = new Set(INSTALLED.map(([, target]) => target));
  for (let folder = dirname(path); !kept.has(folder); folder = dirname(folder)) {
    if (!existsSync(folder)) continue;
    if ([...Deno.readDirSync(folder)].length > 0) return;
    await Deno.remove(folder);
  }
}

/** The lines that `.gitignore` lacks for git to ignore the copies, or nothing. */
async function ignoreReminder(places: readonly string[]): Promise<string> {
  const listed = await git(["ls-files", "-o", "-z", "--exclude-standard", "--", ...places]);
  if (listed === "") return "";
  const folders = INSTALLED.map(([, target]) => target)
    .filter((folder) => listed.includes(`${folder}/`));
  return "Git does not ignore the copies yet. Add these lines to .gitignore. If the project has " +
    "skills of its own, name the folders of the copied skills instead of the whole folder:\n" +
    folders.map((folder) => `/${folder}/`).join("\n");
}

/** Moves the submodule to another version, staged, and has that version copy itself. */
async function moveSubmodule(
  recorded: Commit,
  given: string | null,
  ref: string,
  { force }: UpdateOptions,
): Promise<string> {
  await git(["submodule", "update", "-q", "--init", "--", SUBMODULE], { seconds: FETCH_SECONDS });
  const inSubmodule = { cwd: SUBMODULE };
  const changed = (await git(["status", "--porcelain"], inSubmodule)).trimEnd();
  if (changed !== "") {
    throw new UpdateError(
      `The submodule ${SUBMODULE} has uncommitted changes. Commit or restore them first:\n${changed}`,
    );
  }
  const fetching = { ...inSubmodule, seconds: FETCH_SECONDS };
  // The remote's branches show later that the new commit is not only here.
  await git(["fetch", "-q", "origin"], fetching);
  await git(["fetch", "-q", "--no-tags", given ?? "origin", ref], fetching);
  const commit = (await git(["rev-parse", "FETCH_HEAD^{commit}"], inSubmodule)).trim() as Commit;
  const files = await copiesOf(commit, inSubmodule);
  const settings = await settingsToMove(await copiesOf(recorded, inSubmodule), files);
  if (settings !== null && !force) {
    const edited = await git(["status", "--porcelain", "--", ROOT_SETTINGS]);
    if (edited !== "") {
      throw new UpdateError(
        `${ROOT_SETTINGS} has uncommitted changes. Commit or restore it first, or pass --force to ` +
          "drop them.",
      );
    }
  }
  const shown = (await git(["log", "-1", "--format=%h (%s)", commit], inSubmodule)).trim();
  try {
    await stageVersion(commit);
    await installWith(`${SUBMODULE}/standards`, { force });
  } catch (error) {
    try {
      await stageVersion(recorded);
    } catch (second) {
      // Print any error, because the first one must still be thrown.
      console.error(
        `The submodule may not be back at its old version. Check it with \`git status\`: ${
          messageOf(second)
        }`,
      );
    }
    throw error;
  }
  if (settings !== null) {
    const text = await git(["cat-file", "blob", settings.blob], inSubmodule);
    // It can be a link. A write would then change the file that it leads to, and git on Windows would
    // still stage a link.
    await git(["rm", "-q", "-f", "--", ROOT_SETTINGS]);
    await Deno.writeTextFile(ROOT_SETTINGS, text);
    await git(["add", "--", ROOT_SETTINGS]);
  }
  if (commit === recorded) {
    return settings === null
      ? `Already the same as dev-standards ${shown}.`
      : `Copied ${ROOT_SETTINGS} from dev-standards ${shown}. Commit it.`;
  }
  return `Moved the submodule to dev-standards ${shown}. Commit it.`;
}

async function stageVersion(commit: Commit): Promise<void> {
  await git(["checkout", "-q", "--detach", commit], { cwd: SUBMODULE });
  await git(["add", "--", SUBMODULE]);
}

/** The new rustfmt settings, if the project's root has the standard's old ones or a link to them. */
async function settingsToMove(old: Files, files: Files): Promise<Entry | null> {
  const found = await rootSettings(old);
  const settings = files.get(SETTINGS);
  return found === null || settings === undefined || isSame(found, settings) ? null : settings;
}

/** Runs the script of the new version, because it can copy something that this one does not. */
async function installWith(standards: string, { force }: UpdateOptions): Promise<void> {
  const lock = [`--lock=${standards}/deno.lock`, "--frozen"];
  const options = force ? ["--force"] : [];
  const limit = AbortSignal.timeout(FETCH_SECONDS * 1000);
  const { success } = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--no-config", ...lock, `${standards}/update.ts`, "--install", ...options],
    stdin: "null",
    signal: limit,
  }).spawn().status;
  if (!success && limit.aborted) {
    throw new UpdateError("the installation of the new version took too long");
  }
  if (!success) throw new UpdateError("the new version could not be installed");
}

/** Where the submodule comes from, or `null` if the project does not have its files. */
function submoduleSource(): Promise<string | null> {
  return askSubmodule(["remote", "get-url", "origin"]);
}

/** The commit that the submodule is at, or `null` if the project does not have its files. */
async function submoduleHead(): Promise<Commit | null> {
  return await askSubmodule(["rev-parse", "HEAD"]) as Commit | null;
}

/** What git prints in the submodule, or `null` if the project does not have its files. */
async function askSubmodule(args: readonly [string, ...string[]]): Promise<string | null> {
  // Without its own `.git`, git would answer for the project.
  if (!existsSync(`${SUBMODULE}/.git`)) return null;
  return (await git(args, { cwd: SUBMODULE })).trim();
}

/**
 * What to tell the user if main has something newer, or if the copies are not those of the submodule.
 * Empty if there is nothing to say.
 */
async function check(given: string | null): Promise<string> {
  const manifest = await readManifest();
  if (manifest === null) return "";
  const recorded = await recordedCommit();
  if (recorded !== null && recorded !== manifest.commit) {
    return "The copies of dev-standards are not of the version that the submodule has. Run " +
      "this command to copy them again:\n" +
      `deno run -A --no-config --lock=${SUBMODULE}/standards/deno.lock --frozen ` +
      `${SUBMODULE}/standards/update.ts --install`;
  }
  const source = given ?? (recorded === null ? null : await submoduleSource()) ?? SOURCE;
  const listed = await git(["ls-remote", source, "refs/heads/main"], { seconds: CHECK_SECONDS });
  const newest = listed.trim().replace(/\s.*$/s, "") as Commit;
  if (newest === "") throw new UpdateError(`${source} has no main branch`);
  // With a submodule, only an update looks at the root's settings.
  const root = recorded === null ? await rootSettings(manifest.files) : null;
  // An older version of this script copies this one, but does not replace the link.
  const isLinked = root?.mode === LINK_MODE && !manifest.files.has(ROOT_SETTINGS);
  if (newest === manifest.commit && !isLinked) return "";
  const copied: Files = root === null
    ? manifest.files
    : new Map([[ROOT_SETTINGS, root], ...manifest.files]);
  // Other files of the repository change too: only the copied ones count.
  const fetch = ["fetch", "-q", "--no-tags", "--no-write-fetch-head"] as const;
  await git([...fetch, source, newest], { seconds: CHECK_SECONDS });
  const files = recorded === null ? await filesOf(newest, copied) : await installedFrom(newest);
  const changed = differing(files, copied);
  if (changed.length === 0) return "";
  // A skill can be in two places.
  const names = [...new Set(placesOf(changed).map((place) => basename(place)))].join(", ");
  return `dev-standards has a newer version (${names}). To update, the user can run ` +
    "/update-dev-standards, or this command to only copy the files:\n" +
    "deno run -A --no-config --lock=docs/standards/deno.lock --frozen docs/standards/update.ts";
}

// The suggestions

/** What the project's setup lacks and the project did not decline, and how to decline it. */
async function reminders(copied: Files): Promise<string[]> {
  const found = [
    ["shared-rules", await rulesReminder()],
    ["python-recipes", await pythonReminder(copied)],
    ...await clippyReminders(copied),
    ["cargo-settings", await cargoReminder(copied)],
    ["workspace-hack", await hackReminder(copied)],
    ["sqlx-migrations", await migrationsReminder(copied)],
  ] as const;
  const { declined, problem } = await readDeclined();
  const said = found.filter(([name, text]) => text !== "" && !declined.has(name));
  if (said.length === 0) return [problem];
  return [
    problem,
    ...said.map(([, text]) => text),
    `If the user declines a suggestion, add its line to ${DECLINED}, with the reason:`,
    ...said.map(([name]) => `  ${name} = "<reason>"`),
  ];
}

interface Declined {
  readonly declined: ReadonlySet<string>;
  /** Why the file cannot be read, or nothing. */
  readonly problem: string;
}

async function readDeclined(): Promise<Declined> {
  let reasons: Readonly<Record<string, unknown>>;
  try {
    reasons = parseToml(await read(DECLINED, { fatal: true }) ?? "");
  } catch (error) {
    if (!isUnreadable(error)) throw error;
    return { declined: new Set(), problem: `${DECLINED} cannot be read: ${messageOf(error)}` };
  }
  const declined = Object.entries(reasons)
    .filter(([, reason]) => typeof reason === "string" && reason.trim() !== "")
    .map(([name]) => name);
  return { declined: new Set(declined), problem: "" };
}

/** Whether the file holds something else than UTF-8 or than TOML. */
function isUnreadable(error: unknown): boolean {
  return error instanceof TypeError || error instanceof SyntaxError;
}

/** The shared recipes to import. In a new clone with the submodule, the copies do not exist yet. */
async function recipesIn(name: typeof PYTHON_RECIPES | typeof RUST_RECIPES): Promise<string> {
  const standards = await recordedCommit() === null ? "docs/standards" : `${SUBMODULE}/standards`;
  return `${standards}/just/${name}`;
}

/** What to add for the project's own Python code to be checked, when its recipes are not. */
async function pythonReminder(copied: Files): Promise<string> {
  if (!existsSync(`docs/standards/just/${PYTHON_RECIPES}`)) return "";
  const code = (await tracked("*.py")).filter((path) => !copied.has(path));
  // Loaded with `mod`, the recipes run in their own folder, and find no code.
  if (code.length === 0 || /^import\b.*python\.just/m.test(await ownRecipes(copied))) return "";
  return `No recipe checks this project's Python code yet, such as ${
    code[0]
  }. Add the recipes of ` +
    `${await recipesIn(PYTHON_RECIPES)} to the justfile, as the README.md beside it shows.`;
}

/**
 * What to add for the project's own Clippy commands to have the standard's lints, by the name of the
 * suggestion. Each recipe has its own suggestion, so that the project can decline it alone.
 */
async function clippyReminders(copied: Files): Promise<(readonly [string, string])[]> {
  if (!existsSync(CLIPPY_LINTS)) return [];
  const recipes = await ownRecipes(copied);
  // A variable may hold the lints, with what else its commands share.
  const named = recipes.matchAll(/^([\w-]+)\s*:=.*\bclippy_lints\b/gm).map(([, name]) => name);
  const hasLints = new RegExp(`\\{\\{.*\\b(${["clippy_lints", ...named].join("|")})\\b`);
  const lacking = new Map<string, string[]>();
  let recipe = "";
  for (const line of recipes.split("\n")) {
    // A recipe starts with its name, and its commands are indented.
    recipe = /^@?([\w-]+)/.exec(line)?.[1] ?? recipe;
    const command = line.trim();
    const runsClippy = command.includes("cargo clippy") && !command.startsWith("#");
    if (runsClippy && !hasLints.test(command)) {
      lacking.set(recipe, [...lacking.get(recipe) ?? [], `  ${command}`]);
    }
  }
  const isImported = /^import\b.*rust\.just/m.test(recipes);
  const first = isImported
    ? ""
    : ` Import ${await recipesIn(RUST_RECIPES)} first, which defines them.`;
  return [...lacking].map(([recipe, commands]) => [
    `clippy-lints-${recipe}`,
    `\`${recipe}\` runs Clippy without the standard's lints. Add \`{{ clippy_lints }}\` after the ` +
    `\`-- -D warnings\` of each command below.${first}\n${commands.join("\n")}`,
  ]);
}

/** What to add for Cargo to read the shared settings, in a project with Rust code. */
async function cargoReminder(copied: Files): Promise<string> {
  const settings = ".cargo/config.toml";
  if (
    !existsSync(CARGO_SETTINGS) || !await hasCrate(copied) ||
    await includesShared(settings)
  ) {
    return "";
  }
  // Without its copies, a new clone of a project with the submodule must still build.
  const line = await recordedCommit() === null
    ? `include = ["../${CARGO_SETTINGS}"]`
    : `include = [{ path = "../${CARGO_SETTINGS}", optional = true }]`;
  return "Cargo does not read the shared settings yet. Add this line at the top of " +
    `${settings}, and remove the settings that the shared file has too:\n${line}`;
}

/** Whether these settings of Cargo include the shared ones. */
async function includesShared(settings: string): Promise<boolean> {
  const text = await read(settings, { fatal: false });
  if (text === null) return false;
  let files: unknown;
  try {
    files = parseToml(text).include;
  } catch (error) {
    if (!isUnreadable(error)) throw error;
    // Cargo reads a newer version of TOML than this package. That version allows an inline table on
    // several lines.
    return text.split("\n").some((line) =>
      /^include\b/.test(line) && line.includes(CARGO_SETTINGS)
    );
  }
  return Array.isArray(files) &&
    files.some((file: unknown) => JSON.stringify(file).includes(CARGO_SETTINGS));
}

/** What a project with the crate workspace_hack lacks to check it. */
async function hackReminder(copied: Files): Promise<string> {
  if (!existsSync(HACK_SCRIPT) || !existsSync(HACK_SETTINGS)) return "";
  const recipes = await ownRecipes(copied);
  if (!/^@?clippy(?![\w-])(?!\s*:=).*:/m.test(recipes) || recipes.includes(HACK_CHECK)) return "";
  return "The project's own recipe `clippy` replaces the one that checks the crate " +
    `workspace_hack. Add \`${HACK_CHECK}\` to its dependencies.`;
}

/** What to add for the project's sqlx migrations to be checked. */
async function migrationsReminder(copied: Files): Promise<string> {
  if (!existsSync(MIGRATIONS_SCRIPT)) return "";
  if (/^(export\s+)?migrations\s*:=/m.test(await ownRecipes(copied))) return "";
  // Diesel has a folder for each migration instead of a file.
  const named = /^(?:(.+)\/)?\d+_[^/]*\.sql$/;
  const found = (await tracked("*.sql")).flatMap((path) => named.exec(path)?.[1] ?? []);
  const folders = new Set(found.filter((folder) => folder.split("/").includes("migrations")));
  if (folders.size === 0) return "";
  return "No recipe checks this project's migrations yet. If sqlx applies them, import " +
    `${await recipesIn(RUST_RECIPES)} in the justfile, and add this line:\n` +
    `migrations := "${[...folders].sort().join(" ")}"\n` +
    "If the database is not SQLite, also set `sql_dialect`, as " +
    "docs/standards/databases/sqlx.md shows.";
}

/** Whether the project has a Rust crate of its own. */
async function hasCrate(copied: Files): Promise<boolean> {
  return (await tracked("Cargo.toml", "*/Cargo.toml")).some((path) => !copied.has(path));
}

/** The text of the project's own justfiles. */
async function ownRecipes(copied: Files): Promise<string> {
  const texts: string[] = [];
  for (const path of await tracked()) {
    // Just takes the first two names in any case.
    const isJust = ["justfile", ".justfile"].includes(basename(path).toLowerCase()) ||
      extname(path) === ".just";
    if (!isJust || copied.has(path)) continue;
    const text = await read(path, { fatal: false });
    if (text !== null) texts.push(text);
  }
  return texts.join("\n");
}

/** What to add for agents to read the rules, when neither file they start from names them. */
async function rulesReminder(): Promise<string> {
  if (!existsSync(RULES)) return "";
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    if ((await read(name, { fatal: false }))?.includes(RULES)) return "";
  }
  return "Agents do not read the shared rules yet. Add this line at the top of AGENTS.md:\n" +
    `Before anything else, read @${RULES} and follow it.`;
}

// The command line

/** What to do. The `source` is the repository to copy from, if the user chose one. */
type Arguments =
  | { readonly mode: "check"; readonly source: string | null }
  | { readonly mode: "install"; readonly force: boolean }
  | {
    readonly mode: "update";
    readonly ref: string;
    readonly source: string | null;
    readonly force: boolean;
  };

/** The arguments, or the exit code if the script printed its help or refused the arguments. */
function readArguments(): Arguments | number {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        check: { type: "boolean", default: false },
        install: { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        source: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    if (values.help) {
      console.log(USAGE);
      return 0;
    }
    const { source = null, force } = values;
    if (values.install) {
      if (values.check || source !== null || positionals.length > 0) {
        throw new Error("--install takes no --check, --source or ref");
      }
      return { mode: "install", force };
    }
    if (positionals.length > 1) throw new Error("give one ref");
    if (values.check) return { mode: "check", source };
    return { mode: "update", ref: positionals[0] ?? "main", source, force };
  } catch (error) {
    console.error(`${USAGE}\n\nupdate: ${messageOf(error)}`);
  }
  return 2;
}

function say(lines: readonly string[]): void {
  for (const line of lines) if (line !== "") console.log(line);
}

async function act(given: Arguments): Promise<void> {
  switch (given.mode) {
    case "install":
      say(await install(given));
      return;
    case "check":
      await remind();
      // Last, because only this needs the network.
      say([await check(given.source)]);
      return;
    case "update": {
      const { ref, source, force } = given;
      const recorded = await recordedCommit();
      say([
        recorded === null
          ? await update(source ?? SOURCE, ref, { force })
          : await moveSubmodule(recorded, source, ref, { force }),
      ]);
      // An older copy of this script, which does not say it, may have made the last update.
      await remind();
      return;
    }
    default:
      throw new Error(`unknown mode: ${given satisfies never}`);
  }
}

async function remind(): Promise<void> {
  const manifest = await readManifest();
  say(await reminders(manifest?.files ?? new Map()));
}

async function main(): Promise<number> {
  const given = readArguments();
  if (typeof given === "number") return given;
  try {
    Deno.chdir((await git(["rev-parse", "--show-toplevel"])).trim());
    await act(given);
  } catch (error) {
    if (!(error instanceof UpdateError)) throw error;
    console.error(`dev-standards: ${error.message}`);
    return 1;
  }
  return 0;
}

if (import.meta.main) Deno.exitCode = await main();
