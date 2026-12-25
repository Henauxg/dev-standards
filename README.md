# Dev standards

Coding standards for Rust and Python, and five Claude Code skills: three review code with them, one takes a plan from agreed to merged, and one shows how far it got.

- [standards/rust/](standards/rust/README.md) says how Rust code is organized, designed, written and documented. Its `rustfmt.toml`, `clippy.toml` and `lints.txt` apply the rules that tools can check.
- [standards/python/](standards/python/README.md) holds ten strict rules for Python code on one page, and the settings for `ruff` and `ty`, which check most of them.
- [standards/develop.md](standards/develop.md) holds the rules for every change, in any language: who decides, and how to write commits, comments and docs. The steps of a change are in the `implementation` skill.
- [standards/just/](standards/just/README.md) holds the `just` recipes that projects share, such as `just check`, and the rules for a project's own.
- [standards/android.md](standards/android.md) says when to build an APK, and how to share a computer's emulators and adb between projects.
- [skills/](skills/) holds the skills:
  - `review` looks for bugs and security holes. With `fix`, it fixes each one with a test.
  - `review-standard` checks Rust and Python code against their standards. With `fix`, it makes the code follow it.
  - `review-architecture` reviews a crate's design, and proposes a plan to discuss before anything changes.
  - `implementation` builds a plan you agreed to, has new agents review it with `review` and `review-standard`, fixes what they find, and asks before the merge. With `auto`, it merges and pushes when nothing is left to decide.
  - `implementation-status` shows where that work stands, as a table with a row per step, from what `implementation` recorded and what git and CI say. `implementation` ends with it.

  They leave what needs no judgment to Python scripts:
  - `review/scope.py` lists what a review covers: the files, the crates that hold or embed them, and the crates that depend on those.
  - `implementation/merge_loop.py` brings the default branch into a finished branch, runs the checks and calls `merge.py`. It starts again when the default branch moved meanwhile, with fewer checks where the project has the recipes for it. Several can be started at once: they take turns.
  - `implementation/merge.py` squash-merges a finished branch, pushes it, and removes the branch and its worktree.
  - `implementation/repeat_test.py` runs a Rust test many times, alone and beside others, to tell whether it fails at random.
  - `implementation-status/implementation_status.py` runs the checks, records each step, and draws the table.
  - `shared/` holds what they have in common.

## Use it in a project

1. Copy the standards and the skills into the project, as "Copy or update" below says.
2. Copy `docs/standards/rust/rustfmt.toml` to the workspace root. Updates then keep the two the same. Its settings need nightly rustfmt (`cargo +nightly fmt`). The code itself builds on stable Rust.
3. Point Clippy at `clippy.toml`, in `.cargo/config.toml`:

   ```toml
   [env]
   CLIPPY_CONF_DIR = { value = "docs/standards/rust", relative = true, force = true }
   ```

4. Start the project's `AGENTS.md` with this line. Claude Code loads the file that an `@` names, and other agents read it because the line asks them to:

   ```md
   Before anything else, read @docs/standards/develop.md and follow it.
   ```

   Claude Code needs a `CLAUDE.md` too, with the line `@AGENTS.md`.
   Name the Rust standard's folder in `AGENTS.md`, and the Python one's if the project has Python code, so that agents and the skills find them, and add only what is particular to the project.
5. Import the shared recipes in the project's `justfile`, as [standards/just/](standards/just/README.md) says. They run Clippy with the standard's lints.

## Copy or update

[standards/update.py](standards/update.py) copies everything, staged and ready to commit: `standards/` into `docs/standards/`, itself included, and `skills/` into `.claude/skills/`.
A project that keeps skills in `.agents/skills/` too, for other agents, gets a link there to each skill.
A `rustfmt.toml` at the project's root that is a copy of the standard's, or a link to it, becomes a copy that each update refreshes. One with the project's own settings stays as it is.
It needs git and Python 3.11 or later. The first time, from the project's root:

```sh
curl -fsSL https://raw.githubusercontent.com/Henauxg/dev-standards/main/standards/update.py | python3 -
```

In PowerShell: `irm https://raw.githubusercontent.com/Henauxg/dev-standards/main/standards/update.py | python -`.

Afterwards, the project has the script (`python` in place of `python3` on Windows):

```sh
python3 docs/standards/update.py          # main, or a tag, a branch or a full commit hash
python3 docs/standards/update.py --check  # says when main has a newer version
```

- `/implementation-status` runs the check too, so each run of `/implementation` says when an update waits.
- An update replaces the copy whole, and removes what this repository dropped. Make a change in this repository first: the script stops when the project changed its copy.
- It reminds you of the line for `AGENTS.md` (step 4 above) until the project has it.
- It names Python code of the project that no recipe checks, until the `justfile` imports [python.just](standards/just/README.md#python-code). `--check` does so too.
- Both also say when the project's own recipes run Clippy without the standard's lints.
- `docs/standards/dev-standards.json` keeps the version and the files copied.

## Work on this repository

`just check` checks the scripts with `ruff` and `ty`, which it installs in `.python-tools`, and runs their tests, in throwaway git repositories. CI runs it on Windows and Linux. `just fmt` formats the scripts. `just test turn` runs those with "turn" in their name.
`python3 tests/run.py` runs the same tests without just. It skips those whose tool is missing, and lists them.
A branch is squash-merged: `python3 skills/implementation/merge_loop.py <branch>` (`python` on Windows).

## License

- The `just` recipes are under the [MIT license](standards/just/LICENSE.txt).
- The Rust standard is under [CC BY 4.0](standards/rust/LICENSE). It is adapted from the [Google Rust Style Guide](https://google.github.io/styleguide/rustguide.html), by Google, licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
- [standards/python/](standards/python/LICENSE.txt) is under the MIT license.
- `standards/develop.md`, the skills and `standards/update.py` are under the MIT license, in the `LICENSE.txt` of each folder of `skills/`.

Each license file sits inside the folder it covers, so a copy of the folder keeps it.
