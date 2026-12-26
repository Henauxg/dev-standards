# The recipes for Python code. The README.md beside this file says how to use them.
# SPDX-License-Identifier: MIT

# The files or folders to check.
python_code := "."

# More arguments for ty, such as `--extra-search-path scripts/shared` for a folder that the code adds to its path.
ty_args := ""

python_standard := source_directory() / "../python"

# What starts ruff and ty. A Nix shell names the folder of its own in `PYTHON_TOOLS`.
python_run := if env("PYTHON_TOOLS", "") != "" { env("PYTHON_TOOLS") + "/" } else { "uv run -q --locked --project '" + python_standard + "' " }

ruff_settings := python_standard / "ruff.toml"
ty_settings := python_standard / "ty.toml"

# ty takes the code for one system at a time.

# Checks the format, the rules and the types of the Python code.
check-python:
    {{ python_run }}ruff format -q --check --config '{{ ruff_settings }}' {{ python_code }}
    {{ python_run }}ruff check -q --config '{{ ruff_settings }}' {{ python_code }}
    {{ python_run }}ty check --config-file '{{ ty_settings }}' --python-platform linux {{ ty_args }} {{ python_code }}
    {{ python_run }}ty check --config-file '{{ ty_settings }}' --python-platform darwin {{ ty_args }} {{ python_code }}
    {{ python_run }}ty check --config-file '{{ ty_settings }}' --python-platform win32 {{ ty_args }} {{ python_code }}

# Formats the Python code, and sorts its imports.
fmt-python:
    {{ python_run }}ruff check -q --select I --fix --config '{{ ruff_settings }}' {{ python_code }}
    {{ python_run }}ruff format -q --config '{{ ruff_settings }}' {{ python_code }}
