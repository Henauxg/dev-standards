# The recipes for TypeScript code. The README.md beside this file says how to use them.
# SPDX-License-Identifier: MIT

# The names in the file, without its comments, as `deno lint` takes them.
deno_lint_rules := replace_regex(trim(replace_regex(read(source_directory() / "../typescript/lint_rules.txt"), '(?m)#.*$', '')), '\s+', ',')

# Without a settings file, Deno formats and checks far more than the scripts.
[private]
needs-deno-settings:
    @{{ if path_exists(justfile_directory() / "deno.json") == "true" { "" } else if path_exists(justfile_directory() / "deno.jsonc") == "true" { "" } else { error("add a deno.json that says which files to check: docs/standards/typescript/README.md shows one") } }}

# Fails if the settings lack a compiler option of the standard. `deno check` would skip the file,
# because projects exclude the folder that it is in.
[private]
check-deno-options: needs-deno-settings
    deno run --quiet --no-lock --check {{ quote(source_directory() / "../typescript/compiler_options.ts") }}

# Checks the format, the rules and the types of the TypeScript code.
check-ts: check-deno-options
    deno fmt --quiet --check
    deno lint --quiet --rules-include={{ deno_lint_rules }}
    deno check --quiet --frozen

# Formats the TypeScript code.
fmt-ts: needs-deno-settings
    deno fmt --quiet
