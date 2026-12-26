# To do

## Replace `cargo-hakari` with Cargo's own setting

`cargo-hakari` generates a helper crate that makes every Cargo command in a workspace build the libraries with the same features. [build_speed.md](standards/rust/build_speed.md#unify-the-features-in-a-workspace) describes it. Without it, `cargo test -p <crate>` and `cargo test --workspace` can compile the same library twice.

Cargo has a setting for this, `resolver.feature-unification = "workspace"`, but only nightly Cargo accepts it. The [tracking issue](https://github.com/rust-lang/cargo/issues/14774) shows its progress.

When stable Cargo accepts the setting, do this in each project that uses `cargo-hakari`:

1. Add the setting to `.cargo/config.toml`.
2. Delete the helper crate `workspace_hack` and `.config/hakari.toml`. In every other crate, delete the `workspace_hack` dependency and the line `use workspace_hack as _;`. If there is a line `#[cfg(not(target_os = "android"))]` directly above it, delete that line too. In the `justfile`, delete the recipes `check-workspace-hack` and `update-workspace-hack`, and remove the first one from `check` and `check-merge`.
3. If the project also builds for a phone, set the environment variable `CARGO_RESOLVER_FEATURE_UNIFICATION=selected` for the phone build. Otherwise, the phone app gets the features of the desktop programs. Check this with `cargo tree`: the features of the phone app's libraries must be the same before and after the change.

In this repository, describe the setting in [build_speed.md](standards/rust/build_speed.md) instead of `cargo-hakari`, and delete the paragraph about `workspace_hack` in [dependencies.md](standards/rust/dependencies.md).

## Share the compiled libraries between projects

`build.build-dir` can put the intermediate files of several projects and worktrees in one folder. Cargo then compiles and stores a library only once if the version, the features, the profile settings, the compiler and the library's own dependencies are the same.

We do not use it yet, because Cargo locks the folder during a build. A build in one project then waits for the build of another one. Try it again when Cargo allows several builds in the same folder at once.
