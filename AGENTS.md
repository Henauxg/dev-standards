Before anything else, read @standards/develop.md and follow it.

# Dev standards

[README.md](README.md) describes what this repository contains.

## Rules

- This repository contains the original files. Edit the skills in `skills/` (there is no `.claude/skills/` here) and the standards in `standards/`.
- Every project copies these files, so each change must work for all projects, on Windows, Linux and macOS.
- The scripts of this repository and their tests follow [standards/typescript/](standards/typescript/README.md). The scripts may only require git and Deno 2.9. The one package that they use, `@std/toml`, is pinned in `standards/deno.lock`.
- Before committing, run `just fmt`.
