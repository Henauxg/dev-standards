"""Runs a command without showing its windows: `run_hidden_window.py <program> [arguments]`.

On Windows, the command gets a desktop of its own, where its windows are not on the user's screen
and cannot take the keyboard. All the programs it started end with it, and when this script or the
program that started this script ends. `SHOW_WINDOW=1` runs the command on the user's desktop.
SPDX-License-Identifier: MIT
"""

import os
import shutil
import subprocess
import sys
from pathlib import Path


class Stop(Exception):  # ruff: ignore[exception-class-without-error-suffix] the user reads its text, not its name
    """A reason not to run the command, in words for whoever ran the script."""


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    GENERIC_ALL = 0x10000000
    SYNCHRONIZE = 0x00100000
    HANDLE_FLAG_INHERIT = 0x1
    INHERIT_HANDLES = 1
    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
    STARTF_USESTDHANDLES = 0x100
    STANDARD_HANDLES = (-10, -11, -12)
    WAIT_TIMEOUT = 0x102
    WAIT_FAILED = 0xFFFFFFFF
    # Python raises KeyboardInterrupt only between two waits.
    WAIT_MILLISECONDS = 200

    class StartupInfo(ctypes.Structure):
        _fields_ = (
            ("size", wintypes.DWORD),
            ("reserved", wintypes.LPWSTR),
            ("desktop", wintypes.LPWSTR),
            ("title", wintypes.LPWSTR),
            ("position_and_size", wintypes.DWORD * 7),
            ("flags", wintypes.DWORD),
            ("show", wintypes.WORD),
            ("reserved_size", wintypes.WORD),
            ("reserved_bytes", wintypes.LPVOID),
            ("standard_handles", wintypes.HANDLE * 3),
        )

    class ProcessInformation(ctypes.Structure):
        _fields_ = (
            ("process", wintypes.HANDLE),
            ("thread", wintypes.HANDLE),
            ("process_id", wintypes.DWORD),
            ("thread_id", wintypes.DWORD),
        )

    class JobLimits(ctypes.Structure):
        _fields_ = (
            ("times", wintypes.LARGE_INTEGER * 2),
            ("flags", wintypes.DWORD),
            ("working_set", ctypes.c_size_t * 2),
            ("active_processes", wintypes.DWORD),
            ("affinity", ctypes.c_size_t),
            ("priority", wintypes.DWORD),
            ("scheduling", wintypes.DWORD),
            ("io_counters", ctypes.c_ulonglong * 6),
            ("memory", ctypes.c_size_t * 4),
        )

    def check(result: int | None) -> int:
        """The result of a Windows function that returns zero when it fails."""
        if result is None or result == 0:
            raise ctypes.WinError(ctypes.get_last_error())
        return result

    def end_programs_with_this_one(kernel32: ctypes.WinDLL) -> None:
        """Puts this process in a job, which the programs it starts join. Windows ends them when
        this process ends in any way, because that closes the only handle of the job.
        """
        job = wintypes.HANDLE(check(kernel32.CreateJobObjectW(None, None)))
        limits = JobLimits(flags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
        kind = JOB_OBJECT_EXTENDED_LIMIT_INFORMATION
        size = ctypes.sizeof(limits)
        check(kernel32.SetInformationJobObject(job, kind, ctypes.byref(limits), size))
        this_process = wintypes.HANDLE(kernel32.GetCurrentProcess())
        check(kernel32.AssignProcessToJobObject(job, this_process))

    def start(kernel32: ctypes.WinDLL, command: list[str], desktop: str) -> wintypes.HANDLE:
        """The command's process, which shares the input and output of this one."""
        startup = StartupInfo(desktop=desktop, flags=STARTF_USESTDHANDLES)
        startup.size = ctypes.sizeof(startup)
        for index, name in enumerate(STANDARD_HANDLES):
            handle = kernel32.GetStdHandle(name)
            inherit = HANDLE_FLAG_INHERIT
            kernel32.SetHandleInformation(wintypes.HANDLE(handle), inherit, inherit)
            startup.standard_handles[index] = handle
        line = ctypes.create_unicode_buffer(subprocess.list2cmdline(command))
        started = ProcessInformation()
        settings = (None, None, INHERIT_HANDLES, 0, None, None)
        results = (ctypes.byref(startup), ctypes.byref(started))
        check(kernel32.CreateProcessW(None, line, *settings, *results))
        return wintypes.HANDLE(started.process)

    def run_hidden(command: list[str]) -> int:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        for function in (
            user32.CreateDesktopW,
            kernel32.CreateJobObjectW,
            kernel32.GetCurrentProcess,
            kernel32.GetStdHandle,
            kernel32.OpenProcess,
        ):
            function.restype = wintypes.HANDLE
        kernel32.WaitForMultipleObjects.restype = wintypes.DWORD

        desktop = f"run-hidden-window-{os.getpid()}"
        check(user32.CreateDesktopW(desktop, None, None, 0, GENERIC_ALL, None))
        end_programs_with_this_one(kernel32)
        parent = kernel32.OpenProcess(SYNCHRONIZE, 0, os.getppid())
        process = start(kernel32, command, desktop)

        # Without the parent, nobody would know that the hidden programs still run.
        ends = [process, *([parent] if parent else [])]
        handles = (wintypes.HANDLE * len(ends))(*ends)
        result = WAIT_TIMEOUT
        while result == WAIT_TIMEOUT:
            result = kernel32.WaitForMultipleObjects(len(ends), handles, 0, WAIT_MILLISECONDS)
        if result == WAIT_FAILED:
            raise ctypes.WinError(ctypes.get_last_error())
        code = ctypes.c_int()
        check(kernel32.GetExitCodeProcess(process, ctypes.byref(code)))
        return code.value

else:

    def run_hidden(command: list[str]) -> int:
        raise Stop(
            f"cannot hide the windows of {command[0]} on this system yet. "
            "Ask the user before you show them with SHOW_WINDOW=1"
        )


def run(command: list[str]) -> int:
    if not command:
        raise Stop("give the command to run")
    program = shutil.which(command[0])
    if program is None:
        raise Stop(f"{command[0]} is not installed")
    command = [str(Path(program).absolute()), *command[1:]]
    if os.environ.get("SHOW_WINDOW") == "1":
        # No timeout: only the caller knows how long the command takes.
        return subprocess.run(command, check=False).returncode
    return run_hidden(command)


def main() -> int:
    try:
        return run(sys.argv[1:])
    except (Stop, OSError) as error:
        print(f"run-hidden-window: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
