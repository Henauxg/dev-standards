Before anything else, read @standards/develop.md and follow it.

# Dev standards

[README.md](README.md) describes what this repository contains.

## Rules

- This repository contains the original files. Edit the skills in `skills/` (there is no `.claude/skills/` here) and the standards in `standards/`.
- Every project copies these files, so each change must work for all projects, on Windows, Linux and macOS.
- Write the scripts of this repository and their tests in Python. This is an exception to `develop.md`, which asks for TypeScript. The scripts may only require git and Python 3.11, without any package. They follow [standards/python/](standards/python/README.md).
- Before committing, run `just fmt`.
