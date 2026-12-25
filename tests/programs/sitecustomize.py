"""Has the scripts start `<name>.py`, in this file's folder, in place of the program of that name.

Python runs this file when it starts. A program on the path would do on Linux alone: Windows starts
no script by its bare name.
"""

import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path

start = subprocess.Popen.__init__


def start_stand_in(
    self: subprocess.Popen[bytes], command: Sequence[str], *args: object, **options: object
) -> None:
    script = Path(__file__).parent / f"{command[0]}.py"
    if script.exists():
        command = [sys.executable, str(script), *command[1:]]
    start(self, command, *args, **options)  # ty: ignore[no-matching-overload] passed on as they came


subprocess.Popen.__init__ = start_stand_in  # ty: ignore[invalid-assignment] it takes any arguments
