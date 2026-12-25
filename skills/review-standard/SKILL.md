---
name: review-standard
description: Review Rust and Python code against their coding standards (the project's copies, or those beside this skill), for a pull request, a branch, the working tree or a path. With the `fix` argument, fix what does not comply, in passes, until the code complies. Use when asked to review Rust or Python changes against the standard, check compliance, or make code compliant.
license: MIT, in LICENSE.txt
---

# Review code against the coding standard

This skill checks that Rust and Python code follows its coding standard, and with
`fix` makes the code follow it. Whether the code works is out of scope: `/review`
checks it.

## Where the standard is

The Rust standard is a folder that holds `README.md`, `organization.md`,
`api_design.md`, `implementation.md`, `documentation.md`, `clippy.toml` and
`rustfmt.toml`. Use the project's copy when it has one: its `AGENTS.md` or
`CLAUDE.md` names it, or search the repository for `api_design.md`. Otherwise
use the `standards/rust/` folder that comes with this skill, at
`../../standards/rust/` from the skill's own folder. Below, `<standard>` is the folder's path.

The Python standard is the `python/` folder beside the Rust one: `README.md`,
`ruff.toml`, `ty.toml` and `requirements.txt`. Read and apply only the standards of
the languages under review. "Python code" below says what differs for Python.

## Arguments

`/review-standard [fix] [target]`

- `fix`: fix what does not comply, in passes (below). Without it, only report.
- `target`, what to review:
  - nothing: the current branch's changes, both committed since it left the
    default branch and uncommitted, untracked files included;
  - a pull request number or URL: its changes against its base;
  - a branch or a commit range: `main..feature`;
  - a path (a file, a directory, a crate): all of its code, not only changes.

## What is judged

- Rust code: `.rs` files, and the `[lints]` of the `Cargo.toml` of a touched
  crate.
- Python code: `.py` files, apart from a project's copies of dev-standards, which
  the Python standard's `ruff.toml` excludes by name.
- For changes, only the changed lines and the items they touch. The code
  around them is context. A violation elsewhere in the same file is not
  reported. For a path, everything in it is judged.
- A deviation the code already justifies is respected: an
  `#[expect(lint, reason = "...")]`, a `# ruff: ignore[rule] reason`, or a comment
  giving the decision. Check
  that the reason holds.

## 1. Read the standard

Read every Markdown file in `<standard>`: `README.md`, `organization.md`,
`api_design.md`, `implementation.md` and `documentation.md`. Every finding
cites the rule by its file and heading.

For each crate touched, decide whether it is library code or application code
(`README.md`, "Library code and application code"). Library code has callers
outside this repository, such as the users of a published crate. When
unsure, ask the user. The API design rules are binding for library code, and
recommendations for application code. Report them as such.

## 2. Collect what to review

`scope.py`, in the `review` skill's folder beside this one, lists the files under
review, the command that shows their changes, and the crates they are in. Run it
with `python3` (`python` where that is the name) and the target, without one for
the current branch. Only the `.rs`, `.py` and `Cargo.toml` files count here.

For a fuzz crate (`<crate>/fuzz/`), which sits outside the workspace, check that
its `[lints.clippy]` table matches the workspace's `[workspace.lints.clippy]`.

## 3. Run the tools

A project that applies the standard has its lints in `Cargo.toml`, its
`rustfmt.toml` at the workspace root, and `CLIPPY_CONF_DIR` set. Its own checks
then cover this step: run them, or take their result when they passed on this
very code. Check that they do run Clippy and the formatter on the touched crates,
and run below only what they leave out.

Use quiet flags, so the output stays short. For each touched crate:

1. **Formatting:**

   ```sh
   cargo +nightly fmt -p <crate> -- --check --config-path <standard>/rustfmt.toml
   ```

   When the project's docs give another way to run nightly rustfmt, such as
   `cargo fmt` in a dev shell, use it. If nightly rustfmt is missing, install
   it with `rustup component add --toolchain nightly rustfmt`. If that fails,
   say that formatting was not checked.

2. **Lints:**

   ```sh
   CLIPPY_CONF_DIR=<standard> cargo clippy -q -p <crate> --all-targets -- \
     -D clippy::unwrap_used -D clippy::expect_used -D clippy::panic -D clippy::todo \
     -D clippy::unimplemented -D clippy::unreachable -W clippy::indexing_slicing \
     -D clippy::mod_module_files
   ```

   Add `-D missing_docs` for a library crate. `CLIPPY_CONF_DIR` points Clippy
   at the standard's `clippy.toml`, which exempts tests from the panic lints.

For changes, keep only the diagnostics on changed lines.

## 4. Read the code against the other rules

Tools check little of the standard. Go through the rules that step 1 read, one
by one, each `###` heading being one rule, and read the code against each.

## Python code

The steps are the same, with these differences:

- **The standard** is one page. Each numbered rule is one rule, cited as
  `python/README.md, "3. Data has a shape"`. It makes no difference between
  library and application code.
- **The tools** run with `just check-python`, where the project has it. Otherwise
  run `python3 <python standard>/tools.py` from the project's root: it installs them
  in `.python-tools`, in `bin/` or, on Windows, `Scripts/`. Then run
  `ruff format --check` and `ruff check`, each with `--config <python standard>/ruff.toml`,
  and `ty check --config-file <python standard>/ty.toml`, once with each of
  `--python-platform linux`, `darwin` and `win32`.
- **By eye**, look first at what the tools miss: dicts and tuples that should be a
  dataclass, texts that should be an `Enum`, long `try` blocks, state that changes,
  commands without a time limit, and ignores whose reason does not hold.
- **After a fix**, format with `just fmt-python`, or `ruff format` with the same
  settings, and run the project's Python tests.
- **What needs a decision** is a change to the format of a file that the code saves,
  or to what a script prints or takes as arguments.

## 5. Report

One entry per finding, grouped by file:

```
crates/core/src/rules.rs:42  api_design.md, "Do not panic"
  `table.get(key).unwrap()` panics when the key is missing.
  Fix: return `Option<&Rule>`, and let the caller decide.
```

Mark a finding that is a recommendation (an API design rule on application
code). End with the number of findings per file of the standard, and list the
findings that need a decision (below) on their own.

When nothing is found, say so, and say what was checked: the tools run, and
the files read.

## Fix mode: passes

With `fix`, repeat:

1. **Review** the current state of the target (steps 3 and 4).
2. **Stop** if the pass finds nothing: the code complies.
3. **Fix** every finding that does not need a decision, with the smallest
   change that applies the rule. Change nothing the standard does not ask
   for. A fix may reach beyond the target only where it must, such as the
   callers of a changed signature inside this repository. Run the formatter
   last:

   ```sh
   cargo +nightly fmt -p <crate> -- --config-path <standard>/rustfmt.toml
   ```

4. **Verify** that the code still works: `cargo check -q` and `cargo test -q`
   on each touched crate. If something broke, fix it before the next pass.
5. **Go on** to the next pass, which also judges the fixes themselves.

Stop after five passes, or when a finding comes back after a fix, and report
what is left and why. Do not commit: the caller decides.

## Findings that need a decision

Report these, and do not fix them:

- a panic that may be the allowed exception, where no other way exists:
  propose the `#[expect(..., reason = "...")]` form or the alternative;
- a change to a library crate's public API, which breaks callers outside the
  repository;
- a rule broken on purpose without a stated reason, where a reason may exist;
- two rules in conflict, or a case the standard does not settle: propose a
  rule when one would help.

At the end, ask the user about each of them, with a recommendation.

## Final report in fix mode

- the passes run, and in each the fixes made (file and line, rule);
- what is left, and why;
- the commands run and their results: formatting, Clippy, `cargo check`,
  `cargo test`, and for Python `ruff`, `ty` and the tests.
