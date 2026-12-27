import 'standards/just/typescript.just'

set allow-duplicate-variables
set windows-shell := ["powershell.exe", "-NoLogo", "-Command"]

# Lists the recipes.
[private]
default:
    @just --list

# Runs every check.
check: needs-cargo check-python-lock check-ts test

# Formats the code.
fmt: fmt-ts

# Without cargo, the tests that need it would be skipped.
[private]
needs-cargo:
    @cargo --version

# The tests need every permission, because they start the scripts and programs such as git.

# Runs the tests, or those with this text in their name.
test name="": python-tools
    deno run -A tests/run.ts '{{ name }}'

# The tests of `python.just` have no network, so uv must already have ruff and ty.
[private]
python-tools $UV_PROJECT_ENVIRONMENT=(justfile_directory() / ".python-tools" / os()):
    uv sync -q --frozen --project standards/python

# uv installs what a lock file names, even when `pyproject.toml` asks for something else.
[private]
check-python-lock:
    uv lock -q --check --project standards/python
    uv lock -q --check --project standards/databases

# Takes the newest ruff, ty and sqlfluff that are at least a week old.
update-python-tools:
    uv lock --upgrade --project standards/python
    uv lock --upgrade --project standards/databases
