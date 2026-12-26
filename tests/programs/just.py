"""A `just` that notes what it is asked for, then does what the test wants of that recipe."""

import json
import subprocess
import sys
import time
from pathlib import Path


def main() -> None:
    tools = Path(__file__).parent
    wanted = json.loads((tools / "wanted.json").read_text(encoding="utf-8"))
    asked = " ".join(sys.argv[1:])
    if asked == "--summary":
        print(" ".join(wanted["recipes"]))
        return
    with (tools / "asked").open("a", encoding="utf-8") as log:
        print(asked, file=log)
    turns = wanted["turns"].get(asked, [])
    turn = turns.pop(0) if turns else ""
    (tools / "wanted.json").write_text(json.dumps(wanted), encoding="utf-8")
    exec(turn, {"subprocess": subprocess, "time": time})  # ruff: ignore[exec-builtin] the test wrote it


if __name__ == "__main__":
    main()
