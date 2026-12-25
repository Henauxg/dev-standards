"""A check that notes the branch it runs on, then waits until the test lets that branch go."""

import os
import subprocess
import sys
import time
from pathlib import Path


def main() -> None:
    tools = Path(sys.argv[1])
    command = ["git", "branch", "--show-current"]
    done = subprocess.run(command, check=True, capture_output=True, encoding="utf-8", timeout=60)
    branch = done.stdout.strip().replace("/", "-")
    with (tools / "began").open("a", encoding="utf-8") as log:
        print(branch, file=log)
    end = time.monotonic() + 60
    while not (tools / f"go-{branch}").exists() and time.monotonic() < end:
        time.sleep(0.05)
    # Windows keeps a folder that a process is in.
    os.chdir(Path.home())
    with (tools / "ended").open("a", encoding="utf-8") as log:
        print(branch, file=log)


if __name__ == "__main__":
    main()
