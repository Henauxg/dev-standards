# To do

## Replace `cargo-hakari` with Cargo's own setting

`cargo-hakari` generates a helper crate that makes every Cargo command in a workspace build the libraries with the same features. [build_speed.md](standards/rust/build_speed.md#unify-the-features-in-a-workspace) describes it. Without it, `cargo test -p <crate>` and `cargo test --workspace` can compile the same library twice.

Cargo has a setting for this, `resolver.feature-unification = "workspace"`, but only nightly Cargo accepts it. The [tracking issue](https://github.com/rust-lang/cargo/issues/14774) shows its progress.

When stable Cargo accepts the setting, first change this repository:

- Put the setting in [cargo_config.toml](standards/rust/cargo_config.toml).
- Delete `workspace_hack.ts` with its tests, its recipes in `rust.just`, `hackReminder` and its entry `workspace-hack` in `update.ts`, and `cargo-hakari` in `.github/workflows/check.yml`.
- Delete what the pages say about it. `git grep -e 'workspace.hack' -e hakari` finds them all.

Then do this in each project that uses `cargo-hakari`:

1. Update the project's copy of dev-standards.
2. Delete the helper crate `workspace_hack` and `.config/hakari.toml`. In every other crate, delete the `workspace_hack` dependency, the line `use workspace_hack as _;`, and the comment and the `#[cfg(...)]` directly above it. Delete the line `workspace-hack` from `docs/dev-standards-declined.toml`, if it is there.
3. If the project also builds a phone app, a web page or a static Linux program, set the environment variable `CARGO_RESOLVER_FEATURE_UNIFICATION=selected` for that build. Otherwise, it gets the features of the desktop programs. Check this with `cargo tree`: the features of its libraries must be the same before and after the change.

## Share the compiled libraries between projects

`build.build-dir` can put the intermediate files of several projects and worktrees in one folder. Cargo then compiles and stores a library only once if the version, the features, the profile settings, the compiler and the library's own dependencies are the same.

We do not use it yet, because Cargo locks the folder during a build. A build in one project then waits for the build of another one. Try it again when Cargo allows several builds in the same folder at once.

## Consider using only the submodule

A project can have this repository [as a submodule](README.md#use-a-submodule) or as a committed copy. If every project used the submodule, `update.ts` and the pages would have only one case to support, and no project's repository would contain the files of the standards.

First check that the drawbacks are acceptable in every project:

- A new clone, a CI job and a cloud session have no standards and no skills until somebody runs `git submodule update --init dev-standards` and `just install-dev-standards`.
- Each clone needs access to this repository, and Deno.

Then migrate each project, as the README describes. This also gives Codex the skills in `.agents/skills/`. In a project with a copy, the script adds links there only if the project already uses that folder. By default, git on Windows writes these links as text files. Codex then does not find the skills.

When no project has a copy anymore, remove the support for it:

- In `update.ts`, delete the code that stages the copies, the code that adds the links in `.agents/skills/`, and the code for the first run from the web. Delete their tests too.
- In the README, make the submodule the only setup. Delete what "Copy or update" says about committed copies, and keep what also applies to the submodule, such as `--check` and the suggestions. Correct the other pages and skills that mention a copy. `git grep -n -i -e 'cop[iy]' -e 'as a submodule'` finds them.

Do not start with this step, because a project with a copy could then no longer update itself.
