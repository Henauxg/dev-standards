"""Runs the tests at once, each in a process of its own: `python tests/run.py [part of a name]`."""

import io
import os
import subprocess
import sys
import unittest
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

HERE = Path(__file__).parent
SECONDS = 600


def names(suite: unittest.TestSuite) -> Iterator[str]:
    for one in suite:
        if isinstance(one, unittest.TestSuite):
            yield from names(one)
        else:
            yield one.id()


@dataclass(frozen=True)
class Result:
    passed: bool
    said: str


def run(name: str) -> Result:
    command = [sys.executable, "-X", "utf8", "-B", "-m", "unittest", "-v", name]
    try:
        done = subprocess.run(
            command,
            check=False,
            cwd=HERE,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=SECONDS,
        )
    except subprocess.TimeoutExpired:
        return Result(passed=False, said=f"{name} took more than {SECONDS} seconds")
    return Result(passed=done.returncode == 0, said=done.stdout + done.stderr)


def main() -> int:
    if isinstance(sys.stdout, io.TextIOWrapper):
        sys.stdout.reconfigure(encoding="utf-8")
    sys.dont_write_bytecode = True
    wanted = sys.argv[1] if len(sys.argv) > 1 else ""
    suite = unittest.defaultTestLoader.discover(str(HERE))
    if errors := unittest.defaultTestLoader.errors:
        print("\n".join(map(str, errors)))
        return 1
    found = [name for name in names(suite) if wanted in name]
    if not found:
        print(f"no test has {wanted!r} in its name")
        return 1
    # Most of a test is waiting for git.
    with ThreadPoolExecutor(min(16, 2 * (os.cpu_count() or 1))) as pool:
        results = list(pool.map(run, found))
    failed = [one.said for one in results if not one.passed]
    lines = [line for one in results for line in one.said.splitlines()]
    skipped = [line for line in lines if "... skipped" in line]
    print("\n".join([*skipped, *failed]))
    print(f"{len(found)} tests, {len(failed)} failed, {len(skipped)} skipped")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
