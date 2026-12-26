# Build speed

These settings make builds faster and `target` smaller. They matter most when
several sessions build at the same time, each in a worktree of its own.

| setting | where | main gain |
| --- | --- | --- |
| [Link with `rust-lld`](#link-with-rust-lld-on-windows) | every project, on Windows | faster rebuilds after a small change |
| [Reduce the debug info](#reduce-the-debug-info) | every project | a smaller `target` |
| [Unify the features](#unify-the-features-in-a-workspace) | a workspace of several crates | faster builds of one crate after a build of the whole workspace |

After a change to one of the first two settings, Cargo compiles everything again, once
in each worktree. Make the change when no other session is building, because several
full builds at once slow each other down.

## Settings

### Link with rust-lld on Windows

Add this to `.cargo/config.toml`. `rust-lld` comes with Rust, and it is faster than
the linker of Visual Studio.

```toml
[target.x86_64-pc-windows-msvc]
linker = "rust-lld"
```

### Reduce the debug info

Add this to the `Cargo.toml` at the workspace root. If it already has a `[profile.dev]`
table, add only the `debug` line to it.

```toml
[profile.dev]
debug = "line-tables-only"
```

A backtrace still shows files and lines, but a debugger no longer shows the values
of variables. To use a debugger, set `debug = true` for as long as you need it.

### Unify the features in a workspace

Cargo compiles a library with the features that the crates in the current command
need. `cargo test -p <crate>` and `cargo test --workspace` can therefore need
different features of the same library. Cargo then compiles this library twice. It
also compiles every library that depends on it twice.

To avoid this, add a helper crate that contains no code. It depends on these
libraries, with all the features that the workspace needs. Every other crate depends
on the helper crate. [`cargo-hakari`](https://docs.rs/cargo-hakari) generates the
dependency list of the helper crate.

1. Install the tool with `cargo install cargo-hakari --locked`, on each computer and
   in CI, because `just check` needs it.
2. If the project also builds for a phone, save the output of this command. It lists
   the libraries of the phone app with their features.

   ```sh
   cargo tree -p <app> --target aarch64-linux-android -e normal,build --prefix none -f "{p} {f}"
   ```

3. Create the helper crate `workspace_hack`, with an empty `src/lib.rs`. Add these
   lines at the end of its `Cargo.toml`:

   ```toml
   # No code uses these dependencies.
   [lints.cargo]
   unused_dependencies = "allow"

   ### BEGIN HAKARI SECTION
   ### END HAKARI SECTION
   ```

4. Create `.config/hakari.toml`. List each platform that you develop on. Otherwise,
   the tool leaves out the libraries that only one platform uses, such as
   `windows-sys`, and most of the gain is lost.

   ```toml
   hakari-package = "workspace_hack"
   dep-format-version = "4"
   resolver = "3"
   platforms = ["x86_64-pc-windows-msvc"]
   ```

5. Add `workspace_hack` to the dependencies of every other crate of the workspace:

   ```toml
   [dependencies]
   workspace_hack = { path = "../workspace_hack" }
   ```

   If the project also builds for Android, put the line in this table instead of
   `[dependencies]`. Otherwise, the phone app gets the features of the desktop
   programs.

   ```toml
   [target.'cfg(not(target_os = "android"))'.dependencies]
   ```

6. Add this line to the `lib.rs` of each of these crates, or to its `main.rs` if it
   has no `lib.rs`. Otherwise, `just clippy` reports an unused dependency.

   ```rust
   use workspace_hack as _;
   ```

   If the project also builds for Android, add `#[cfg(not(target_os = "android"))]`
   above the line.
7. Add these recipes to the `justfile`. If it already defines `check` or
   `check-merge`, add `check-workspace-hack` to them instead of defining them again.

   ```just
   # Runs every check.
   check: check-workspace-hack check-rust

   # Checks a finished branch again once it holds the newer default branch.
   check-merge: check-workspace-hack fmt-check clippy

   # Checks that the crate workspace_hack is up to date.
   check-workspace-hack:
       cargo hakari generate --diff
       cargo hakari manage-deps --dry-run

   # Updates the crate workspace_hack after a change to the dependencies.
   update-workspace-hack:
       cargo hakari generate
   ```

8. Run `just update-workspace-hack`.
9. If the project also builds for a phone, run the command of step 2 again. The output
   must be the same as before.

After a change to the dependencies or their features, run `just update-workspace-hack`.
When you add a crate to the workspace, repeat steps 5 and 6 for it.

## What the settings save

These numbers come from a workspace of 12 crates and about 500 libraries, on one
Windows computer that was busy with other builds. Each row was measured once.

| | without the settings | with the settings |
| --- | --- | --- |
| build everything in a new worktree | 19 min | 9 min |
| then build two programs of the workspace | 77 s | 2 s |
| then build the tests of one crate | 163 s | 6 s |
| size of `target/debug` after the first build | 12.7 GB | 7.3 GB |

The helper crate can make a program slightly larger, because the program gets features
that only other programs need. In this workspace, one release program grew by 10% with
all three settings, and another one by less than 0.1%.

## Tools that we do not use

- **`sccache`** saves little time between the worktrees of a project. In one test, the
  build of a second worktree took 315 s instead of 381 s. By default, `sccache` does
  not cache programs, procedural macro crates or crates that compile incrementally. In
  the same test, which ran on Windows, it also did not find 103 of the 463 libraries in
  its cache. It uses more disk space than Cargo alone, because it stores a copy of the
  libraries in its cache and each `target` still has its own.
- **A shared `build.build-dir`** would save time and disk space, because all projects
  would use the same compiled libraries. However, Cargo locks the folder during a
  build. The builds of different projects would then wait for each other.
