import 'standards/just/python.just'

set allow-duplicate-variables
set windows-shell := ["powershell.exe", "-NoLogo", "-Command"]

# The scripts add these folders to their path.
ty_args := "--extra-search-path skills/shared --extra-search-path skills/review --extra-search-path skills/implementation --extra-search-path skills/implementation-status --extra-search-path scripts --extra-search-path standards/python --extra-search-path tests"

# Lists the recipes.
[private]
default:
    @just --list

# Runs every check.
check: needs-cargo check-python test

# Formats the code.
fmt: fmt-python

# Without cargo, the tests that need it would be skipped.
[private]
needs-cargo:
    @cargo --version

# Runs the tests, or those with this text in their name.
test name="":
    {{ python }} -B tests/run.py '{{ name }}'

# Takes the newest ruff and ty that Nix has, or those of a commit of nixpkgs.
update-python-tools commit="":
    {{ python }} -B scripts/update_python_tools.py {{ commit }}
