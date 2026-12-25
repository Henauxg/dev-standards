# Python coding standard

This is the standard for Python code: strict, and short enough to keep in mind. `just check-python` runs the tools, and `/review-standard` checks the rest. "Checked by" says which.

| Rule | Checked by |
| --- | --- |
| [1. Two tools, every rule on](#1-two-tools-every-rule-on) | the tools, and review for the reasons and for ignores of more than a line |
| [2. Everything has a type](#2-everything-has-a-type) | the tools, and review for what `json` and `argparse` give |
| [3. Data has a shape](#3-data-has-a-shape) | review |
| [4. Invalid states cannot be written](#4-invalid-states-cannot-be-written) | review, and `ty` for a missing case |
| [5. Errors are never hidden](#5-errors-are-never-hidden) | the tools, and review for the length of a `try`, `contextlib.suppress`, and an error that becomes `None` |
| [6. No `assert` outside tests](#6-no-assert-outside-tests) | the tools |
| [7. No shared state that changes](#7-no-shared-state-that-changes) | review, and `ruff` for `global` and defaults |
| [8. Yes or no goes by name](#8-yes-or-no-goes-by-name) | the tools for `True` and `False`, and review for other values |
| [9. Files and commands](#9-files-and-commands) | the tools, and review for the time limits, a command given as one text, and a path that is a `str` |
| [10. Scripts need no package](#10-scripts-need-no-package) | review |

## 1. Two tools, every rule on

`ruff` formats the code and checks its patterns. `ty` checks its types. Every finished rule is an error, minus those that [ruff.toml](ruff.toml) and [ty.toml](ty.toml) turn off with a reason.

Fix the code before you silence a rule. An ignore covers one line, never a range or a file, names its rule and gives the reason. `ty` has the same form, with `ty: ignore`:

```python
import scope  # ruff: ignore[module-import-not-at-top-of-file] the path is set above
```

## 2. Everything has a type

- Every parameter and every result has a type. A `list` or a `dict` says of what.
- No `Any`. A value that may be anything is an `object`, which `ty` lets nobody use before a check.
- No `cast`, which the type checker believes without a check.
- What `argparse` gives has no type: pass each value on to a function that says its type.

A docstring says only what the name and the types do not.

## 3. Data has a shape

A group of values is a frozen dataclass, never a `dict` with known keys or a tuple whose places have a meaning. A `dict` is for keys that the program learns as it runs. Two values may go in a tuple when the function's name says both, and so may the rows of a table that a loop takes apart at once.

What it holds cannot change either: a `tuple`, a `frozenset` or a `Mapping`, not a `list`, a `set` or a `dict`.

JSON, a program's output and a saved file become such a type where they are read, and a `dict` again only where they are written:

```python
@dataclass(frozen=True)
class Package:
    name: str
    folder: Path


def package_from(about: object) -> Package:
    match about:
        case {"name": str(name), "manifest_path": str(manifest)}:
            return Package(name, Path(manifest).parent)
        case _:
            raise Stop(f"a package that cannot be read: {about}")
```

## 4. Invalid states cannot be written

- A value among a few is an `Enum`, not a `str`.
- Cases that hold different data are a union of dataclasses, not one class with fields that may be `None`. Values that are there together or not at all are a dataclass of their own, in one field that may be `None`.
- Take them apart with `match`, not a chain of `if`: `ty` then names a case that a later change forgets. It ends with `case _: assert_never(value)`, which also stops a program that runs unchecked.
- An id is a `NewType`, such as a commit's hash, so that no other text can take its place.

## 5. Errors are never hidden

- Catch the error you expect, by its name. `except Exception` is only for the top of a program that must go on, such as a server.
- A `try` holds only the lines that can raise that error.
- Raise a new error with `from`, which keeps the first one.
- A function that turns an error into `None` says so, and its caller tells `None` from an empty answer.
- What a `finally` runs must not raise an error that hides the first one.

## 6. No `assert` outside tests

`python -O` removes every `assert`. Raise an error.

## 7. No shared state that changes

- What a module holds is a constant: a `tuple`, a `frozenset`, or a `Mapping` as its type. A function gets what it needs as parameters, and returns what it made.
- Importing a module does nothing but define things. A script's work starts in `main()`. Only a script that is run by its path may first add the folders of its modules to `sys.path`.
- A default value cannot be changed: `None` or a tuple, never `[]`.

## 8. Yes or no goes by name

A `bool` parameter comes after `*`, so that the call says what it means: `merge(branch, unfinished=True)`. A dataclass's `bool` is passed by name too.

## 9. Files and commands

- Paths are `Path`, not `str`. A path as git writes it may stay a text until the program opens the file.
- Reading or writing text names the encoding: `encoding="utf-8"`. Without it, Windows takes another one.
- A command is a list of arguments, and never goes through a shell. It says `check=` and has a `timeout`. A comment says why where it has none.

## 10. Scripts need no package

A script uses Python's standard library alone, so that it runs with nothing to install. Its tests use `unittest`. An application may have packages, such as `pytest`, each with a pinned version.

`ruff` and `ty` are for development: [requirements.txt](requirements.txt) names their versions, and `just check-python` installs them.
