# Dev standards

This repository contains coding standards for Rust, Python and TypeScript, and eight Claude Code skills. Three of the skills review code, one reviews documentation, one reviews a project's setup, one implements an agreed plan, one shows the progress of that work, and one updates a project's copy of this repository.

- [standards/rust/](standards/rust/README.md) explains how to organize, design, write and document Rust code, when to ask before adding a dependency, and how to make builds faster. Its `rustfmt.toml`, `clippy.toml` and `lints.txt` enforce the rules that tools can check.
- [standards/python/](standards/python/README.md) lists ten strict rules for Python code. It includes the settings for `ruff` and `ty`, which check most of them.
- [standards/typescript/](standards/typescript/README.md) lists thirteen strict rules for scripts, programs and tests in TypeScript, which run with Deno. It includes the lint rules that `just check-ts` adds to those that Deno recommends.
- [standards/develop.md](standards/develop.md) contains the rules that apply to every change in any language: which decisions belong to the user, how to write commits and comments, and how to keep tests off the user's desktop. The `implementation` skill describes the steps of a change.
- [standards/writing.md](standards/writing.md) explains how to write documentation that is easy to understand.
- [standards/just/](standards/just/README.md) contains the `just` recipes that projects share, such as `just check`, and the rules for writing project recipes.
- [standards/databases/](standards/databases/) contains the standards for database tools. Its page [sqlx.md](standards/databases/sqlx.md) explains how to format new sqlx migrations and check that the merged ones do not change. The folder also contains the script and the settings for that.
- [standards/android.md](standards/android.md) explains when to build an APK, and how several projects can share the emulators and adb on one computer.
- [standards/ui_guidelines.md](standards/ui_guidelines.md) contains the rules for graphical interfaces: mockups, icons, reactions to the user, progress, animations, dialogs and long names.
- [standards/window_tests/](standards/window_tests/README.md) explains how to test windows without disturbing the user. Its `run_hidden_window.ts` hides the windows, for now only on Windows.
- [skills/](skills/) contains the skills:
  - `review` looks for bugs and security holes. With `fix`, it also fixes them and adds a test for each one.
  - `review-standard` checks Rust, Python and TypeScript code against the standards. With `fix`, it also corrects the code.
  - `review-architecture` reviews the design of a crate and proposes a plan. It discusses the plan with you before changing anything.
  - `review-documentation` checks that documentation matches the code and follows `writing.md`. With `fix`, it also corrects the pages.
  - `review-dev-setup` compares a project's settings, recipes and instructions with the current standards. It shows what is missing, and you choose what to apply.
  - `implementation` builds a plan that you agreed to. It starts new agents to review the result with `review`, `review-standard` and `review-documentation`, fixes the problems they find, and asks you before merging. With `auto`, it merges and pushes without asking if no decision is left for you.
  - `implementation-status` shows a table with the status of each step. It first records the steps that the session forgot to record. The table uses these records and the current state of git and CI. It shows the plans of the current session, or every plan under way with `all`. `implementation` shows this table at the end of each run.
  - `update-dev-standards` starts an agent that updates a project's copy of this repository. The agent copies the new version, adapts the project to it, runs the checks, then merges and pushes. It asks you only if a decision is left for you.

  These TypeScript scripts do the mechanical steps, and run with Deno:
  - `review/scope.ts` lists what a review covers: the files, the crates that contain or embed them, and the crates that depend on those crates.
  - `implementation/merge_loop.ts` merges the default branch into a finished branch, runs the checks and calls `merge.ts`. If the default branch changes in the meantime, it starts again. It then runs fewer checks if the project has the recipes for that. If you accept the open findings of a review, `--accept <review>` merges the branch with them. You can start several at once, and they run one after the other.
  - `implementation/merge.ts` squash-merges a finished branch, pushes it, and removes the branch and its worktree.
  - `implementation/worktree.ts` adds a worktree that is ready to use, and removes one if no work would be lost.
  - `implementation/repeat_test.ts` runs a Rust test many times, alone and alongside other tests, to find out whether it is flaky.
  - `implementation-status/implementation_status.ts` runs the checks, records each step and prints the tables, for some branches or for every plan under way.
  - `shared/` contains the code that these scripts share.

## Use it in a project

1. Copy the standards and the skills into the project, as described in [Copy or update](#copy-or-update). If the project is a small library whose repository should not contain them, [use a submodule](#use-a-submodule) instead.
2. Copy `docs/standards/rust/rustfmt.toml` to the workspace root. Later updates keep this copy up to date. Its settings require nightly rustfmt (`cargo +nightly fmt`), but the code itself builds on stable Rust.
3. Import the shared recipes in the project's `justfile`, as described in [standards/just/](standards/just/README.md). These recipes run Clippy with the lints of the standard.
4. Add this line at the top of the project's `AGENTS.md`. Claude Code automatically loads a file referenced with `@`, and other agents read the file because the line tells them to:

   ```md
   Before anything else, read @docs/standards/develop.md and follow it.
   ```

   Claude Code also needs a `CLAUDE.md` that contains the line `@AGENTS.md`.
   In `AGENTS.md`, give the path of the Rust standard, and of the Python and TypeScript standards if the project has such code, so that agents and skills can find them. Otherwise, only add rules that are specific to the project.
5. Set up Cargo as described in [standards/rust/build_speed.md](standards/rust/build_speed.md#set-them-up). This makes builds faster, and tells Clippy where to find `clippy.toml`.

## Copy or update

[standards/update.ts](standards/update.ts) copies `standards/` (including the script itself) to `docs/standards/`, and `skills/` to `.claude/skills/`. It stages the changes so that you can commit them.
If the project also has skills for other agents in `.agents/skills/`, the script adds a link to each skill there.
If the `rustfmt.toml` at the project's root is a copy of the standard's file or a link to it, the script replaces it with a copy and refreshes it on each update. It does not change a `rustfmt.toml` that has the project's own settings.
The script requires git and [Deno](https://docs.deno.com/runtime/) 2.9 or later. The recipes and the skills need Deno too. Run it for the first time from the project's root:

```sh
curl -fsSL https://raw.githubusercontent.com/Henauxg/dev-standards/main/standards/update.ts | deno run -A --no-config -
```

In PowerShell: `irm https://raw.githubusercontent.com/Henauxg/dev-standards/main/standards/update.ts | deno run -A --no-config -`.

After that, use the project's copy of the script. `just update-standard` runs it, in a project that imports `rust.just`. This command changes nothing. It prints a line if main has a newer version:

```sh
deno run -A --no-config --lock=docs/standards/deno.lock --frozen docs/standards/update.ts --check
```

Without `--check`, it copies main, or the tag, the branch or the full commit hash that you give instead.

- In Claude Code, `/update-dev-standards` does the whole update: it runs the script, adapts the project, runs the checks, merges and pushes.
- `/implementation-status` also runs this check, so each run of `/implementation` tells you when an update is available.
- An update replaces all the copied files and deletes those that were removed from this repository. If the project has modified its copy, the script stops. Make such changes in this repository first.
- With or without `--check`, the script also prints a suggestion in these cases:
  - neither `AGENTS.md` nor `CLAUDE.md` contains the line of step 4 above;
  - the project has Python code, but its `justfile` does not import [python.just](standards/just/README.md#python-code);
  - a recipe of the project runs Clippy without the standard's lints;
  - a Rust project does not include the shared Cargo settings;
  - a project has the crate [`workspace_hack`](standards/rust/build_speed.md#unify-the-features-in-a-workspace), but its own `clippy` recipe does not check it;
  - a folder named `migrations` has files with the names that sqlx uses, and the project's `justfile` does not set [`migrations`](standards/databases/sqlx.md#set-them-up).
- If one of these suggestions does not fit the project, add a line such as `cargo-settings = "<reason>"` to `docs/dev-standards-declined.toml`. The script prints the name to use. After you add the line, it no longer prints the suggestion.
- The script detects only a few missing points. `/review-dev-setup` compares the whole setup with the standards.
- `docs/standards/dev-standards.json` records the version and the list of copied files.

## Use a submodule

A project can have this repository as a submodule instead of a copy. The project's repository then contains only a link to one version. `just install-dev-standards` copies the standards to `docs/standards/` in each clone and each worktree, and the skills to `.claude/skills/` for Claude Code and `.agents/skills/` for other agents, such as Codex. Git ignores these copies. Agents and recipes find the files at the same paths as in the other projects.

1. If the project already has committed copies, remove them with `git rm -r docs/standards`, and run `git rm -r .claude/skills/<folder>` for each folder that was copied, including `shared`. If the project has links to them in `.agents/skills/`, or if that folder is itself a link, remove those too.
2. Run `git submodule add https://github.com/Henauxg/dev-standards dev-standards`. The submodule must have this name.
3. Add these lines to `.gitignore`. If the project has skills of its own, replace the line of their folder with one line for each folder that dev-standards has in `skills/`, including `shared`:

   ```
   /docs/standards/
   /.claude/skills/
   /.agents/skills/
   ```

4. Put this in the project's `justfile`. The recipe requires just 1.44 or later.
   - The `?` lets `just` start in a new clone, which does not have the shared recipes yet. Write `import?` for `python.just` and `typescript.just` too.
   - `install-dev-standards` is a Deno script, because the shared recipes also select the shell on Windows. Until they are installed, the other recipes may not work there.
   - Do not set `windows-shell`, because `rust.just` sets it, and `just` refuses a setting that is set twice.

   ```just
   import? 'docs/standards/just/rust.just'

   # Lists the recipes.
   default:
       @just --list

   # Downloads the coding standards and the skills into this checkout. Run it again after a pull.
   [extension('.ts')]
   [script('deno', 'run', '-A', '--no-config')]
   install-dev-standards:
       const standards = "dev-standards/standards";
       const script = ["--no-config", `--lock=${standards}/deno.lock`, "--frozen", `${standards}/update.ts`];
       const commands = [
           ["git", "submodule", "update", "--init", "dev-standards"],
           ["deno", "run", "-A", ...script, "--install"],
       ];
       for (const [program, ...args] of commands) {
           const { success } = await new Deno.Command(program, { args }).spawn().status;
           if (!success) Deno.exit(1);
       }
   ```

   If a recipe of the project uses a shared recipe or variable, such as `check: check-rust check-links`, `just` cannot start before the standards are installed. In step 5, in a new clone, in CI and after a plain `git worktree add`, run these commands instead of the recipe. Give them in `AGENTS.md` too, instead of the recipe:

   ```sh
   git submodule update --init dev-standards
   deno run -A --no-config --lock=dev-standards/standards/deno.lock --frozen dev-standards/standards/update.ts --install
   ```

5. Run `just install-dev-standards`, then follow steps 2, 4 and 5 of [Use it in a project](#use-it-in-a-project). In `AGENTS.md`, after the line that names `develop.md`, add: "If `docs/standards/` is missing, run `just install-dev-standards` first."
6. If a crate is at the root of the repository, add `exclude = ["/dev-standards"]` to its `[package]`. Otherwise, `cargo publish` includes the submodule. A crate in a subfolder does not need this.

These points differ from a project with a copy:

- **New clone:** run `just install-dev-standards` once. In CI, run it before the other recipes. The project builds without it.
- **New worktree:** `just add-worktree <branch>` installs the standards too. After a plain `git worktree add`, run `just install-dev-standards` in the worktree.
- **Remove a worktree:** Git refuses to remove a worktree with a submodule, unless you pass `--force`. With `--force`, git does not check whether work would be lost. `just remove-worktree <branch>` first checks that no work would be lost. Run it from the main checkout.
- **Update:** `/update-dev-standards` and `just update-standard` work as with a copy. They move the submodule to the new version from its own remote, stage that, and make the copies again. After you pull such an update, run `just install-dev-standards`. Until you do, `update.ts --check` says that the copies are not of the submodule's version. In the main checkout, `merge_loop.ts` installs the new version itself.
- **Edited copies:** Git does not track the copies, so the script stops if one of them was edited. Make the change in this repository. To drop an edit, delete the file and run `just install-dev-standards` again.
- **Nix:** in `flake.nix`, import each `tools.nix` from `./dev-standards/standards/` instead of `./docs/standards/`, and add `inputs.self.submodules = true;`. A flake does not contain the files that git ignores, and contains the submodules only with this setting. It requires Nix 2.27 or later.

## Work on this repository

- `just check` checks the scripts with Deno, then runs their tests in temporary git repositories. It needs [Deno](https://docs.deno.com/runtime/) 2.9 or later, Rust with Clippy, and [uv](https://docs.astral.sh/uv/), which installs `ruff`, `ty` and `sqlfluff` for the tests. CI runs it on Windows and Linux.
- Install `cargo-hakari` too, with `cargo install cargo-hakari --locked`. Without it, the tests of `workspace_hack.ts` are skipped.
- `just update-python-tools` pins the newest `ruff`, `ty` and `sqlfluff` that are at least a week old in `standards/python/uv.lock` and `standards/databases/uv.lock`. Then run `just check`, because a new version can report new problems or rename a rule.
- `just fmt` formats the scripts.
- `just test turn` runs only the tests with "turn" in their name.
- `deno run -A tests/run.ts` runs all the tests without just. It skips the tests that need a missing tool, and lists them. Run `just python-tools` once before, because the tests of `python.just` have no network.
- `deno run -A --no-config skills/implementation/merge_loop.ts <branch>` squash-merges a branch.

## License

- The `just` recipes are under the [MIT license](standards/just/LICENSE.txt).
- `standards/rust/workspace_hack.ts` is under the MIT license. The rest of the Rust standard is under [CC BY 4.0](standards/rust/LICENSE). It is adapted from the [Google Rust Style Guide](https://google.github.io/styleguide/rustguide.html), by Google, licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
- [standards/python/](standards/python/LICENSE.txt), [standards/typescript/](standards/typescript/LICENSE.txt), [standards/databases/](standards/databases/LICENSE.txt) and [standards/window_tests/](standards/window_tests/LICENSE.txt) are under the MIT license.
- `standards/develop.md`, `standards/writing.md`, the skills and `standards/update.ts` are under the MIT license. Each folder in `skills/` contains it as `LICENSE.txt`.

Each license file is in the folder that it applies to, so it is included when you copy the folder.
