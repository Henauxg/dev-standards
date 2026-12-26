# Build speed

These settings make builds faster and `target` smaller. They matter most when
several sessions build at the same time, each in a worktree of its own.

| setting | where | main gain |
| --- | --- | --- |
| [Link with `rust-lld`](#link-with-rust-lld-on-windows) | every project, on Windows | a rebuild after a small change |
| [Reduce the debug info](#reduce-the-debug-info) | every project | disk space |
| [Unify the features](#unify-the-features-in-a-workspace) | a workspace of several crates | a build of one crate after a build of all |

Cargo compiles everything again after a change to one of the first two settings.
Change them when no other session is building the project.

## Settings

### Link with rust-lld on Windows

Add this to `.cargo/config.toml`. `rust-lld` comes with Rust, and it is faster than
the linker of Visual Studio.

```toml
[target.x86_64-pc-windows-msvc]
linker = "rust-lld"
```

### Reduce the debug info

Add this to the `Cargo.toml` of the workspace:

```toml
[profile.dev]
debug = "line-tables-only"
```

A backtrace still shows files and lines, but a debugger no longer shows the values
of variables. To use a debugger, set `debug = true` for as long as you need it.

### Unify the features in a workspace

Cargo compiles a library with the features that the selected crates need. This
means that `cargo test -p <crate>` and `cargo test --workspace` can need different
features of the same library. Cargo then compiles the library twice, and also each
library that depends on it.

To avoid this, add a crate without code that depends on these libraries with all the
features that the workspace needs, and make every other crate depend on it.
[`cargo-hakari`](https://docs.rs/cargo-hakari) writes its list of dependencies.

1. Install the tool with `cargo install cargo-hakari --locked`.
2. Create the crate `shared_features`, with an empty `src/lib.rs` and these lines at
   the end of its `Cargo.toml`:

   ```toml
   # No code uses these dependencies.
   [lints.cargo]
   unused_dependencies = "allow"

   ### BEGIN HAKARI SECTION
   ### END HAKARI SECTION
   ```

3. Create `.config/hakari.toml`. List each platform that you develop on. Otherwise,
   the tool leaves out the libraries that only one platform uses, such as
   `windows-sys`, and most of the gain is lost.

   ```toml
   hakari-package = "shared_features"
   dep-format-version = "4"
   resolver = "3"
   platforms = ["x86_64-pc-windows-msvc"]
   ```

4. Add the crate to the dependencies of every other crate of the workspace. If the
   project also builds for a phone, leave the phone out, as in this example for
   Android. Otherwise, the phone app gets the features of the desktop programs.

   ```toml
   [target.'cfg(not(target_os = "android"))'.dependencies]
   shared_features = { version = "0.1", path = "../shared_features" }
   ```

5. Name the crate once in each crate, in `lib.rs` or `main.rs`. Otherwise,
   `just clippy` reports it as an unused dependency.

   ```rust
   #[cfg(not(target_os = "android"))]
   use shared_features as _;
   ```

6. Add these recipes to the `justfile`, and add `check-shared-features` to `check` and
   `check-merge`:

   ```just
   # Checks that the crate shared_features is up to date.
   check-shared-features:
       cargo hakari generate --diff
       cargo hakari manage-deps --dry-run

   # Updates the crate shared_features after a change to the dependencies.
   update-shared-features:
       cargo hakari generate
   ```

7. Run `just update-shared-features`.
8. If the project builds for a phone, check that the features of the phone app's
   libraries are the same as before. Compare the output of this command:

   ```sh
   cargo tree -p <app> --target aarch64-linux-android -e normal,build --prefix none -f "{p} {f}"
   ```

## What the settings save

These times come from one Windows computer that was busy with other builds, and from
a workspace of 12 crates and about 500 libraries. Each row was measured once.

| | without the settings | with the settings |
| --- | --- | --- |
| build everything in a new worktree | 19 min | 9 min |
| then build two of its programs | 77 s | 2 s |
| then build the tests of one crate | 163 s | 6 s |
| size of `target/debug` after the first build | 12.7 GB | 7.3 GB |

The helper crate can make a program slightly larger, because the program gets features
that only other programs need. In this workspace, one release program grew by 10% and
another one by less than 0.1%.

## Tools that we do not use

- **`sccache`** saves little time between the worktrees of a project. It does not cache
  programs, macro crates or crates that compile incrementally. On Windows, it also
  misses many libraries that use macros, because two builds of the same macro crate
  are not identical. It needs more disk space, because each `target` keeps its own copy
  of the libraries.
- **A shared `build.build-dir`** saves time and disk space, but Cargo locks the folder
  during a build, so the builds of different projects wait for each other.
