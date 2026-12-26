# Just recipes

All projects use [just](https://just.systems) to run their commands, with the same recipe names, so that people and agents can use the same commands in every project. `rust.just` contains the shared recipes for Rust, and `python.just` those for Python.

## Use them

Install just 1.39 or later, and add this at the top of the project's `justfile`:

```just
import 'docs/standards/just/rust.just'

# Lists the recipes.
default:
    @just --list
```

Define `default` in the project's own `justfile`, because `just` without arguments runs the first recipe of that file.

`just check` runs these recipes, starting with the fastest:

| Recipe | What it does | Requirements |
| --- | --- | --- |
| `fmt-check` | Checks the formatting | nightly rustfmt: `rustup toolchain install nightly --profile minimal --component rustfmt` |
| `clippy` | Runs Clippy with the [standard's lints](../rust/lints.txt) and reports unused dependencies. Warnings are errors. | Rust 1.100 or later (fails with an older version) |
| `docs` | Builds the docs. Warnings are errors. | |
| `test` | Runs the tests | |

Two more recipes are used by `merge_loop.py`, the script that the `implementation` skill uses to merge. If the default branch changes after all the checks passed on a branch, the script merges it into the branch and runs only these recipes:

| Recipe | What it does |
| --- | --- |
| `check-merge` | Checks the formatting and runs Clippy, which also compiles the tests |
| `test-crate <crate>` | Runs the tests of one crate. The script runs it for each crate that the branch changes. |

CI runs the remaining tests after the push. If this is not enough for a project, replace these two recipes with ones that check more.

`just fmt` formats the code, and `just update-standard` updates the project's copy of this repository. `just run-hidden-window` [hides the windows of tests](#hide-the-windows-of-tests).

## Python code

If a Rust project also has Python code, import `python.just` as well, and add its recipes to the shared ones:

```just
import 'docs/standards/just/python.just'

# Runs every check.
check: check-rust check-python

# Formats the code.
fmt: fmt-rust fmt-python

# Checks a finished branch again once it holds the newer default branch.
check-merge: fmt-check clippy check-python
```

| Recipe | What it does |
| --- | --- |
| `check-python` | Checks the formatting and the lint rules with `ruff`, and the types with `ty` for Linux, macOS and Windows |
| `fmt-python` | Formats the code and sorts its imports |

The first run installs the [pinned versions](../python/requirements.txt) of both tools in `.python-tools`, which git ignores. The project's code does not need this folder.

- **Select the code to check:** `python_code := "scripts tools"`. By default, the recipes check the whole project except the files copied from this repository.
- **Tell ty where to find modules**, if the code adds their folder to `sys.path` at runtime: `ty_args := "--extra-search-path scripts/shared"`.
- **Use custom ruff settings:** create a file that starts with `extend = "docs/standards/python/ruff.toml"`, and set `ruff_settings := "ruff.toml"`. An editor that detects this file also reports problems in the files copied from this repository. The recipe excludes them.

`python.just` does not contain any `set` line. If the project does not import `rust.just`, add `set allow-duplicate-variables` and a `windows-shell` setting to its `justfile`.

## Hide the windows of tests

On Windows, `just run-hidden-window <command>` runs a command without showing its windows, so that the user can keep working while the tests run. It cannot hide windows on Linux and macOS yet.

```sh
just run-hidden-window node ui_tests/run.mjs
```

Both `rust.just` and `python.just` contain this recipe. It requires Python 3.11 or later. It prints the command's output and returns its exit code. When the command ends, or when you stop `just`, it also ends all the hidden programs that the command started. After Ctrl+C, the command has 5 seconds to clean up.

If a recipe of the project opens windows, hide them in that recipe, so that nobody has to remember it. Pass the command as separate strings:

```just
# Tests the interface in real windows.
test-window: (run-hidden-window "node" "ui_tests/run.mjs")
```

A test runner can also start the script itself: `python docs/standards/run_hidden_window.py <command>`. Do not use this command in a recipe. If `just` is killed, the shell of the recipe keeps running, so the hidden programs keep running too.

To see the windows, set the environment variable `SHOW_WINDOW` to `1`. In PowerShell: `$env:SHOW_WINDOW = "1"`. The windows can then take the keyboard. Programs that the command leaves behind keep running, and the command itself keeps running if `just` is killed.

| System | What the recipe does | With `SHOW_WINDOW=1` |
| --- | --- | --- |
| Windows | Runs the command on a separate desktop, created with `CreateDesktop` | Runs the command on the user's desktop |
| Linux, macOS | Fails without running the command, because it cannot hide windows there yet | Runs the command on the user's desktop |

In CI, nobody uses the desktop. Set `SHOW_WINDOW=1` there on Linux and macOS, because the recipe fails without it.

A separate desktop hides only the windows of the programs that the command starts. Write the tests with these limits in mind:

- **The clipboard is shared with the user.** Do not copy or paste in a test.
- **A program that is already running opens its windows on the user's desktop.** For example, a link opens in the user's browser. Give the tested app its own data folder, because an app or a WebView2 that shares one with a running app can use the processes of that app.
- **A console may open on the user's desktop.** Windows Terminal might show it there if an app without a console starts a command-line program. This is not tested. To avoid it, start such a program with `CREATE_NO_WINDOW`.
- **A shared server ends with the command that started it.** Start `adb` or `sccache` before the hidden command if other sessions use it.
- **Nobody sees a dialog that waits for an answer.** Set a time limit in the tests.
- **`npm`, `npx` and other `.cmd` or `.bat` programs run in `cmd.exe`**, which changes some characters, such as `&`, `|` and `%`. The recipe fails if an argument contains one of them. Run `node <script>` instead.
- **Programs on the user's desktop do not find the hidden windows.** Take screenshots in the hidden command or in the app itself, for example through the DevTools protocol.
- **Simulated keyboard and mouse input may not arrive**, for example from `SendInput`. Send the input to the app itself, for example through the DevTools protocol.

## Adapt them

A recipe or variable in the project's `justfile` replaces the shared one with the same name.

- **Add a check:** define a `check` recipe that starts with the shared ones. The project then also gets any check that is added to `rust.just` later.

  ```just
  # Runs every check.
  check: check-rust check-js
  ```

  If the new check is fast, add it to `check-merge` too.

- **Select the crates and features** that `clippy`, `docs` and `test` build. The default is `--workspace --all-features`. `test-crate` always enables all the features of its crate, so a project that needs other features must define its own `test-crate`.

  ```just
  cargo_scope := "--workspace"
  ```

- **Define a custom `clippy` recipe:** add `{{ clippy_lints }}` after `-- -D warnings`. The recipe then also gets the lints that the standard adds later.
- **Add or disable a lint:** add the project's own lints to `[workspace.lints.clippy]` in `Cargo.toml`. This table cannot disable one of the standard's lints in `just clippy`. To do that, write `#![allow(...)]` with a reason at the top of the crate. You can still list the standard's lints in the table: editors use it, and so does any `cargo clippy` command without `{{ clippy_lints }}`, for example in CI.
- **Format without rustup:** if cargo already uses nightly rustfmt, for example in a Nix shell, set `cargo_fmt := "cargo fmt"`.
- **Keep a dependency that Cargo reports as unused**, for example one that only enables a feature of another crate. Reference it in the code and give the reason:

  ```rust
  // Turns on the system's TLS certificates for the HTTP client.
  use tls_roots as _;
  ```

  Cargo does not check `[dev-dependencies]`.
- **Use an older version of Rust**, which cannot report unused dependencies: define a custom `clippy` recipe.
- **Replace a recipe** if a variable is not enough, for example to test several sets of features. Keep the recipe's name and purpose.

`rust.just` sets `windows-shell`. Remove this setting from the project's `justfile`, because just reports an error if it is set twice.

## Rules for every recipe

1. **Use the same name for the same task in every project:** `check`, `fmt`, `test`, `clippy`, `docs`, and `run` for the app.
2. **`just check` runs every CI check that can run on one machine.** CI may also build and test on other systems, so it can fail even if `just check` passes.
3. **A check does not modify tracked files.** Only `fmt` rewrites code.
4. **A check fails if a tool is missing.** If a check cannot run on the current system, it prints one line to say so.
5. **`check-fast` is optional.** Add it if `check` takes several minutes, and list what it skips in its comment.
6. **Keep the output short when a recipe succeeds**, so that failures are easy to find. Use `-q` if the tool supports it.
7. **Describe each recipe in the comment line directly above it**, which `just --list` displays. Put longer notes above that line, separated by a blank line.
8. **Make each recipe work on Windows and Linux**, or mark it `[unix]`, `[linux]` or `[windows]`. If a recipe needs more than a few lines of shell, move them to a script.
