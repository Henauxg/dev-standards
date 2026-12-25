Before anything else, read @standards/develop.md and follow it.

# Dev standards

Read [README.md](README.md) for what the repository holds.

## Rules

- This repository holds the originals: the skills are in `skills/`, not in `.claude/skills/`, and the standards in `standards/`. Change them here.
- Every project gets a copy, so a change must hold for all of them, on Windows, Linux and macOS.
- The scripts need git and Python 3.11, and no package. They follow [standards/python/](standards/python/README.md).
- Before committing, run `just fmt`, then `just check`.
