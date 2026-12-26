import 'standards/just/python.just'

set allow-duplicate-variables
set windows-shell := ["powershell.exe", "-NoLogo", "-Command"]

# The scripts add these folders to their path.
ty_args := "--extra-search-path skills/shared --extra-search-path skills/review --extra-search-path skills/implementation --extra-search-path skills/implementation-status --extra-search-path tests"

# Lists the recipes.
[private]
default:
    @just --list

# Runs every check.
check: needs-cargo check-python-lock check-python test

# Formats the code.
fmt: fmt-python

# Without cargo, the tests that need it would be skipped.
[private]
needs-cargo:
    @cargo --version

# Runs the tests, or those with this text in their name.
test name="":
    {{ python }} -B tests/run.py '{{ name }}'

# `just check-python` installs what the lock file names, even when `pyproject.toml` asks for something else.
[private]
check-python-lock:
    uv lock -q --check --project standards/python

# Takes the newest ruff and ty that are at least a week old.
update-python-tools:
    uv lock --upgrade --project standards/python
