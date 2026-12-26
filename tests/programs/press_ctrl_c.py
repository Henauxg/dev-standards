"""Runs a command, and presses Ctrl+C once its input says so. Prints the command's exit code.

Start it in a console of its own, because Ctrl+C reaches every program in the console.
"""

import ctypes
import signal
import subprocess
import sys

CTRL_C_EVENT = 0
SECONDS = 15


def main() -> None:
    if sys.platform != "win32":
        return
    kernel32 = ctypes.WinDLL("kernel32")
    # The programs of some shells inherit a setting that ignores Ctrl+C.
    kernel32.SetConsoleCtrlHandler(None, 0)
    with subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL) as started:
        sys.stdin.read(1)
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        kernel32.GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0)
        try:
            print(started.wait(SECONDS))
        finally:
            started.kill()


if __name__ == "__main__":
    main()
