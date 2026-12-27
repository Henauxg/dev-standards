# The recipes for TypeScript code. The README.md beside this file says how to use them.
# SPDX-License-Identifier: MIT

# Without a settings file, Deno formats and checks far more than the scripts.
[private]
needs-deno-settings:
    @{{ if path_exists(justfile_directory() / "deno.json") == "true" { "" } else if path_exists(justfile_directory() / "deno.jsonc") == "true" { "" } else { error("add a deno.json that says which files to check: docs/standards/typescript/README.md shows one") } }}

# Checks the format, the rules and the types of the TypeScript code.
check-ts: needs-deno-settings
    deno fmt --quiet --check
    deno lint --quiet
    deno check --quiet --frozen

# Formats the TypeScript code.
fmt-ts: needs-deno-settings
    deno fmt --quiet
