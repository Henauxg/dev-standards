# To do

## Replace `cargo-hakari` with Cargo's own setting

`cargo-hakari` generates a helper crate that makes every Cargo command in a workspace build the libraries with the same features. [build_speed.md](standards/rust/build_speed.md#unify-the-features-in-a-workspace) describes it. Without it, `cargo test -p <crate>` and `cargo test --workspace` can compile the same library twice.

Cargo has a setting for this, `resolver.feature-unification = "workspace"`, but only nightly Cargo accepts it. The [tracking issue](https://github.com/rust-lang/cargo/issues/14774) shows its progress.

When stable Cargo accepts the setting, do this in each project that uses `cargo-hakari`:

1. Add the setting to `.cargo/config.toml`.
2. Delete the helper crate, `.config/hakari.toml`, and the line for the helper crate in each `Cargo.toml`.
3. If the project also builds for a phone, compare the features of the phone app's libraries before and after the change with `cargo tree`. The setting must not add features that only the desktop programs need.

## Share the compiled libraries between projects

`build.build-dir` can put the intermediate files of several projects and worktrees in one folder. Cargo then compiles and stores a library only once if its version, features and profile settings are the same.

We do not use it yet, because Cargo locks the folder during a build. A build in one project then waits for the build of another one. Try it again when Cargo allows several builds in the same folder at once.
