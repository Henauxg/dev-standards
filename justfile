import 'standards/just/python.just'
import 'standards/just/typescript.just'

set allow-duplicate-variables
set windows-shell := ["powershell.exe", "-NoLogo", "-Command"]

# The scripts add these folders to their path.
ty_args := "--extra-search-path skills/shared --extra-search-path skills/review --extra-search-path skills/implementation --extra-search-path skills/implementation-status --extra-search-path tests"

# Lists the recipes.
[private]
default:
    @just --list

# Runs every check.
check: needs-cargo check-python-lock check-python check-ts test test-ts

# Formats the code.
fmt: fmt-python fmt-ts

# Without cargo, the tests that need it would be skipped.
[private]
needs-cargo:
    @cargo --version

# Runs the tests, or those with this text in their name.
test name="":
    {{ python }} -B tests/run.py '{{ name }}'

# Runs the tests in TypeScript, or those with this text in their name.
test-ts name="":
    deno run -A tests/run.ts '{{ name }}'

# uv installs what a lock file names, even when `pyproject.toml` asks for something else.
[private]
check-python-lock:
    uv lock -q --check --project standards/python
    uv lock -q --check --project standards/databases

# Takes the newest ruff, ty and sqlfluff that are at least a week old.
update-python-tools:
    uv lock --upgrade --project standards/python
    uv lock --upgrade --project standards/databases
