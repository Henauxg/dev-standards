# The recipe that hides windows, which `rust.just` and `python.just` import.
# SPDX-License-Identifier: MIT

# This recipe is a Python script, because a shell would split or change the words of the command.
# `windows-shell` therefore does not apply to it. It does not use the `python` variable, because its
# `#!` line needs the interpreter's path on Unix.

# Runs a command without showing its windows, or on the user's desktop with `SHOW_WINDOW=1`.
[positional-arguments]
run-hidden-window +command:
    #!{{ if os() == "windows" { "python" } else { "/usr/bin/env python3" } }}
    import os, runpy
    os.environ["RUN_HIDDEN_WINDOW_JUST_ID"] = "{{ just_pid() }}"
    runpy.run_path(r"""{{ source_directory() / "../run_hidden_window.py" }}""", run_name="__main__")
