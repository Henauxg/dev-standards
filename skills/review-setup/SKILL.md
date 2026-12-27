---
name: review-setup
description: Compare a project's whole setup with the current dev-standards, on one topic or on all of them - build speed, just recipes, lints, CI, AGENTS.md, Python tools, window tests, and leftovers from older versions of the standards. Measures a setting when its gain is unclear, then shows what is applied, missing, not relevant or declined, and changes nothing until the user chooses. Use when asked whether a project follows the current standards in its setup, to evaluate its setup again, or why its builds are slower than they could be. For code, use the review-standard skill. To copy a new version of the standards, use the update-dev-standards skill.
license: MIT, in LICENSE.txt
---

# Review a project's setup

This skill compares the settings, recipes and instructions of a project with the
standards in `docs/standards/`. It finds advice that the project never applied, even if
that advice is old. `/update-dev-standards` does not do this, because it only looks at what
changed between two versions.

The review does not change the project. The user chooses the points to apply, and
`/implementation` applies them.

## Arguments

`/review-setup [topic]`

- `topic`: one or more topics of step 2, by name or in the user's own words. If it is
  missing, review all of them.

## 1. Prepare the review

Review the latest version of the default branch, because the local checkout can be out of
date and `/implementation` starts from that version. Run `git fetch origin`, then read the
files in a temporary worktree of `origin/main`. Remove the worktree at the end of the
review. If the user names another branch, review that one.

```sh
git worktree add --detach ../<project>-setup origin/main
```

In this worktree, run `python3 docs/standards/update.py --check` (`python` on Windows). It
does not change any file.

- If the project has no `docs/standards/`, say so, give the link to the
  [instructions](https://github.com/Henauxg/dev-standards#use-it-in-a-project), and stop.
- If a newer version exists, ask the user whether to update first. Recommend it, because
  the review cannot find advice that the copy does not contain. If the user agrees, run
  `/update-dev-standards` with this request, because it would otherwise apply the script's
  suggestions before the user chooses: "Copy the new version and adapt what it breaks. Do
  not apply the script's suggestions about the setup. List them in the report." Then
  prepare the review again. If the user prefers to continue without the update, say in the
  report which version you compared with.
- If the script fails, for example without a network connection, continue with the
  project's copy. Say in the report that you could not look for a newer version. The script
  then prints no suggestions either.
- Keep the script's suggestions for step 3. Each one is a missing point, but the script
  detects only a few of them.

Then read `docs/dev-standards-declined.toml`, if it exists. It lists the points that the
project declined, with the reasons.

## 2. Read the standards and the setup

For each topic, read the pages completely, then the project's files. The paths of the
pages start in `docs/standards/`.

| Topic | Pages | In the project |
| --- | --- | --- |
| `build-speed` | `rust/build_speed.md`, `rust/cargo_config.toml` | `.cargo/config.toml`, the profiles in `Cargo.toml`, `.config/hakari.toml`, the recipes that build |
| `just` | `just/README.md`, `just/*.just`, and `android.md` if the project builds an APK | the `justfile` and the files it imports |
| `lints` | `just/README.md` ("Adapt them"), `rust/lints.txt`, `rust/clippy.toml`, `rust/rustfmt.toml`, what `rust/implementation.md` says about fuzz targets and `rust/documentation.md` about `missing_docs` | `[workspace.lints]` and `[lints]`, `clippy.toml`, `rustfmt.toml`, `#![allow(...)]` at the top of the crates |
| `ci` | `just/README.md` ("Rules for every recipe"), `window_tests/README.md`, and `android.md` if the project builds an APK | the CI workflows, compared with what `just check` runs |
| `agents` | `develop.md` | `AGENTS.md`, `CLAUDE.md` |
| `python` | `python/README.md`, `just/README.md` ("Python code") | the settings of `ruff` and `ty`, the recipes, the Nix shell |
| `window-tests` | `window_tests/README.md`, `develop.md` ("The user's desktop") | the recipes and test runners that open windows |
| `migrations` | the history of the copies (see below) | every file |

For `agents`, check that:

- `AGENTS.md` has, near its top, the line that tells agents to read
  `docs/standards/develop.md`, and `CLAUDE.md` contains the line `@AGENTS.md`;
- `AGENTS.md` gives the path of the standard of each language that the project uses;
- the project's own rules do not repeat the shared rules. A rule that differs from a shared
  one takes precedence, so report it only if it looks outdated.

For `migrations`, look for what the project still has from older versions. This lists the
files that an update renamed or deleted:

```sh
git log --diff-filter=DR --name-status --format=%h -- docs/standards .claude/skills
```

`git log -p --format=%h -- docs/standards/just` shows the recipes and variables that were
renamed or removed. This lists the headings that were removed or changed:

```sh
git log -p --format=%h -- 'docs/standards/*.md' | grep -E '^-#+ '
```

Search the project, outside the copies, for the old names of files, skills,
recipes, variables and headings. Also look for settings, scripts and recipes of the
project that do the same as a shared one that was added later.

## 3. Compare

List each piece of advice of these pages that is about the setup, and give it one state:

- **applied**: the project follows it;
- **missing**: the project does not follow it, or follows only a part of it;
- **not relevant**: its condition does not apply. For example, the project has a single
  crate, or does not open windows;
- **declined**: `docs/dev-standards-declined.toml` names it. If its reason is no longer
  true, say so in the report.

Look at the files before you give a state, and note the file and line. A setting can be
present without any effect, for example because another file replaces its value. If a
command can show the value in use quickly, run it.

Do not review the code itself. Use `/review-standard` for that.

If a point depends on the computer instead of the project, such as installing `sccache`,
list it separately. Do not install anything.

## 4. Measure if the gain is unclear

Measure a missing point only if the result can change your recommendation. The page often
already says when a setting helps.

- Work in a temporary worktree, with its own `target`. Remove it afterwards.
- Change one setting at a time. Run the same command before and after the change, and
  start both runs from the same state, such as an empty `target`.
- Do not measure while another build runs on the computer. Turn off the compiler cache
  by setting `RUSTC_WRAPPER` to an empty value, because it hides the difference.
- If the measurements need several full builds of a large project, show the report first.
  Say what you want to measure and about how long it takes, and ask the user.

## 5. Report

Show one table. List the missing points first, starting with the most valuable one:

| # | Topic | Point | State | Now | Expected gain | Work |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | build-speed | Include the shared Cargo settings | missing | `.cargo/config.toml:3` sets only the linker | smaller `target` (not measured) | small |
| 2 | build-speed | Use `workspace_hack` | declined | "One crate would have to compile the whole engine." | | |

- Say whether a gain was measured. If it was, give both values and the command.
- If many points are applied or not relevant, group them in one row for each topic.
- Below the table, give your recommendation for each missing point: apply it or decline
  it, with the reason. Also describe any drawback, such as a full build in each worktree.

If nothing is missing, say so, and still list the pages that you compared.

## 6. Let the user choose

Ask the user which points to apply and which ones to decline. A point without an answer
is neither: leave the project as it is, and the next review shows the point again.

The points to apply are an agreed plan. Follow the `implementation` skill to build it.
Record the declined points in the same branch, in `docs/dev-standards-declined.toml`. If the
user only declines points, this record is the whole plan.

```toml
# Advice of dev-standards that this project does not follow, and the reasons.
workspace-hack = "One crate would have to compile the whole engine."
```

- For a suggestion of `update.py`, use its name: `shared-rules`, `python-recipes`,
  `clippy-lints`, `cargo-settings` or `workspace-hack`. The script then stops printing it.
  Do this only if the reason applies to the whole suggestion. For example, `clippy-lints`
  covers every Clippy command of the project, including those added later.
- For any other point, choose a short name in the same form.
- Write the user's reason. If the user agreed with your recommendation, write the reason
  that you gave there.
- When the project applies a declined point later, delete its line.
