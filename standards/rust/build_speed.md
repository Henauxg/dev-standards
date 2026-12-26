# Build speed

These settings make builds faster and `target` smaller. They matter most when
several sessions build at the same time, each in a worktree of its own.

| setting | where | main gain |
| --- | --- | --- |
| Link with `rust-lld` | every project, on Windows | faster rebuilds after a small change |
| Reduce the debug info | every project | a smaller `target` |
| [Unify the features](#unify-the-features-in-a-workspace) | a workspace of several crates | faster builds of one crate after a build of the whole workspace |

`update.py` says which of them a project still lacks.

## Set them up

1. Add this line at the top of `.cargo/config.toml`. Cargo then reads
   [cargo_config.toml](cargo_config.toml), which sets the linker, the debug info and the
   folder of `clippy.toml`.

   ```toml
   include = ["../docs/standards/rust/cargo_config.toml"]
   ```

2. Remove the settings that the project has in common with the shared file. If the
   project needs another value for one of them, set it in its own `.cargo/config.toml`,
   because a value in its `Cargo.toml` has no effect.
3. If the workspace has several crates, install `cargo-hakari` with
   `cargo install cargo-hakari --locked`, on each computer and in CI. Then run
   `just update-workspace-hack`.

Cargo compiles everything again after this change, once in each worktree. Make the
change when no other session is building, because several full builds at once slow each
other down.

With the reduced debug info, a backtrace still shows files and lines, but a debugger no
longer shows the values of variables. To use a debugger, set `debug = true` in
`.cargo/config.toml` for as long as you need it:

```toml
[profile.dev]
debug = true
```

## Unify the features in a workspace

Cargo compiles a library with the features that the crates in the current command
need. `cargo test -p <crate>` and `cargo test --workspace` can therefore need
different features of the same library. Cargo then compiles this library twice. It
also compiles every library that depends on it twice.

To avoid this, the workspace has a helper crate, `workspace_hack`, that contains no
code. It depends on these libraries, with all the features that the workspace needs.
Every other crate depends on the helper crate.
[`cargo-hakari`](https://docs.rs/cargo-hakari) generates the dependency list of the
helper crate.

- Run `just update-workspace-hack` after a change to the dependencies or their
  features, and after you add a crate. The first run creates the helper crate and
  `.config/hakari.toml`. Each run adds the helper crate to the crates that lack it.
- `just clippy`, which is part of `just check`, fails if the helper crate is out of date.
- Phone apps and web pages do not use the helper crate, because they would get the
  features of the desktop programs.
- `.config/hakari.toml` lists the systems that the project is developed on. Without its
  system in the list, a computer compiles some libraries twice, such as `windows-sys`.

## What to expect

In a large workspace, the three settings together can halve the time of a full build
and the size of `target`. After a full build, a build of one crate takes seconds
instead of minutes, because Cargo reuses the libraries.

The helper crate can make a program slightly larger, because the program gets features
that only other programs need.

## Tools that we do not use

- **`sccache`** saves little time between the worktrees of a project. By default, it
  does not cache programs, procedural macro crates or crates that compile
  incrementally. It uses more disk space than Cargo alone, because it stores a copy of
  the libraries in its cache and each `target` still has its own.
- **A shared `build.build-dir`** would save time and disk space, because all projects
  would use the same compiled libraries. However, Cargo locks the folder during a
  build. The builds of different projects would then wait for each other.
