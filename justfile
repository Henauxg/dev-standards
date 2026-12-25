# `just` lists the recipes.

set windows-shell := ["powershell.exe", "-NoLogo", "-Command"]

python := if os() == "windows" { "python" } else { "python3" }

[private]
default:
    @just --list

# Runs every check.
check: needs-cargo test

# Without cargo, the tests that need it would be skipped.
[private]
needs-cargo:
    @cargo --version

# Runs the tests, or those with this text in their name.
test name="":
    {{ python }} -B tests/run.py '{{ name }}'
