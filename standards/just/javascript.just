# The recipes for JavaScript and TypeScript code. The README.md beside this file says how to use them.
# SPDX-License-Identifier: MIT

# Without a settings file, Deno formats and checks far more than the scripts.
[private]
needs-deno-settings:
    @{{ if path_exists(justfile_directory() / "deno.json") == "true" { "" } else if path_exists(justfile_directory() / "deno.jsonc") == "true" { "" } else { error("add a deno.json that lists the files to check: docs/standards/javascript/README.md shows one") } }}

# Checks the format, the rules and the types of the JavaScript and TypeScript code.
check-js: needs-deno-settings
    deno fmt --quiet --check
    deno lint --quiet
    deno check --quiet --frozen

# Formats the JavaScript and TypeScript code.
fmt-js: needs-deno-settings
    deno fmt --quiet
