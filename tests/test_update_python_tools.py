import contextlib
import http.client
import io
import json
import shutil
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from repos import ROOT

sys.path.insert(0, str(ROOT / "scripts"))
import update_python_tools as tools

sys.path.insert(0, str(ROOT / "standards/python"))
import tools as installer

SHA = tools.Sha256("0123456789abcdef" * 4)
OTHER = tools.Sha256(SHA[::-1])
COMMIT = "c" * 40


def wheel(sha256: str, **more: object) -> dict[str, object]:
    return {
        "packagetype": "bdist_wheel",
        "upload_time": "2026-01-02T03:04:05",
        "digests": {"sha256": sha256},
        **more,
    }


class UpdatePythonToolsTest(unittest.TestCase):
    def archive(self, *entries: tuple[tarfile.TarInfo, bytes]) -> Path:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        path = Path(temp.name) / "archive.tar.gz"
        with tarfile.open(path, "w:gz") as tar:
            for about, data in entries:
                about.size = len(data)
                tar.addfile(about, io.BytesIO(data))
        return path

    def answers(self) -> dict[str, bytes]:
        """What each address gives, for a ruff and a ty of version 1.2."""
        raw = f"https://raw.githubusercontent.com/NixOS/nixpkgs/{COMMIT}/pkgs/by-name"
        late = wheel(OTHER, upload_time="2026-03-04T05:06:07")
        about = json.dumps({"urls": [wheel(SHA), late, {"packagetype": "sdist"}]}).encode()
        text = tarfile.TarInfo("outer/text")
        return {
            "https://api.github.com/repos/NixOS/nixpkgs/commits/nixos-unstable": json.dumps(
                {"sha": COMMIT}
            ).encode(),
            f"{raw}/ru/ruff/package.nix": b'{\n  version = "1.2";\n}\n',
            f"{raw}/ty/ty/package.nix": b'{\n  version = "1.2";\n}\n',
            "https://pypi.org/pypi/ruff/1.2/json": about,
            "https://pypi.org/pypi/ty/1.2/json": about,
            tools.archive_address(tools.Commit(COMMIT)): self.archive((text, b"hi")).read_bytes(),
        }

    def run_with(self, answers: dict[str, bytes]) -> tuple[int, str]:
        """The exit status and what it printed, with the network and both files replaced."""

        def opened(address: str, **_: object) -> io.BytesIO:
            if address not in answers:
                raise http.client.IncompleteRead(b"")
            return io.BytesIO(answers[address])

        said = io.StringIO()
        with (
            mock.patch.object(tools.urllib.request, "urlopen", opened),
            mock.patch.object(tools, "REQUIREMENTS", self.requirements),
            mock.patch.object(tools, "NIX", self.nix),
            mock.patch.object(sys, "argv", ["update_python_tools.py"]),
            contextlib.redirect_stdout(said),
            contextlib.redirect_stderr(said),
        ):
            return tools.main(), said.getvalue()

    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.requirements = Path(temp.name) / "requirements.txt"
        self.requirements.write_text("old", encoding="utf-8")
        self.nix = Path(temp.name) / "tools.nix"
        shutil.copy(ROOT / "standards/python/tools.nix", self.nix)

    def test_it_writes_both_files_and_says_how_old_the_newest_file_is(self) -> None:
        status, said = self.run_with(self.answers())

        self.assertEqual(status, 0, said)
        self.assertIn("ruff 1.2, released on 2026-03-04", said)
        self.assertIn(f"--hash=sha256:{SHA}", self.requirements.read_text(encoding="utf-8"))
        self.assertIn(f"/{COMMIT}.tar.gz", self.nix.read_text(encoding="utf-8"))

    def test_a_failure_says_why_and_changes_nothing(self) -> None:
        nix = self.nix.read_text(encoding="utf-8")
        for address, right in self.answers().items():
            for wrong in (None, b"", b"{}", right[: len(right) // 2]):
                with self.subTest(address, wrong=wrong):
                    answers = self.answers()
                    if wrong is None:
                        del answers[address]
                    else:
                        answers[address] = wrong
                    status, said = self.run_with(answers)

                    self.assertEqual(status, 1)
                    self.assertTrue(said.startswith("update python tools: "), said)
                    self.assertEqual(said.count("\n"), 1, said)
                    if wrong is None or "json" in address or "api." in address:
                        self.assertIn(address if wrong != b"{}" else "", said)
                    self.assertEqual(self.requirements.read_text(encoding="utf-8"), "old")
                    self.assertEqual(self.nix.read_text(encoding="utf-8"), nix)

    def test_an_archive_is_read_without_its_outer_folder(self) -> None:
        program = tarfile.TarInfo("outer/bin/run")
        program.mode = 0o755
        link = tarfile.TarInfo("outer/link")
        link.type, link.linkname = tarfile.SYMTYPE, "bin/run"
        text = tarfile.TarInfo("outer/text")

        content = tools.content_of(self.archive((program, b"go"), (link, b""), (text, b"hello")))

        self.assertEqual(
            content,
            tools.Folder(
                {
                    "bin": tools.Folder({"run": tools.File(b"go", executable=True)}),
                    "link": tools.Link("bin/run"),
                    "text": tools.File(b"hello", executable=False),
                }
            ),
        )

    def test_the_hash_is_of_the_format_of_nix(self) -> None:
        content = tools.Folder({"b": tools.File(b"x", executable=True), "a": tools.Link("b")})

        self.assertEqual(
            b" ".join(tools.nar_parts(content)),
            b"( type directory entry ( name a node ( type symlink target b ) )"
            b" entry ( name b node ( type regular executable  contents x ) ) )",
        )
        # The hash of an empty folder in every Nix store.
        self.assertEqual(
            tools.nix_hash(tools.Folder()), "sha256-pQpattmS9VmO3ZIQUFn66az8GSmB4IvYhTTCFn6SUmo="
        )

    def test_the_installer_reads_the_versions_that_the_update_writes(self) -> None:
        releases = (
            tools.Release("ruff", "1.2.3", "2026-01-02", (SHA, OTHER)),
            tools.Release("ty", "4.5", "2026-01-02", (SHA,)),
        )

        written = tools.requirements(releases)

        self.assertEqual(installer.pinned(written), [("ruff", "1.2.3"), ("ty", "4.5")])
        self.assertEqual(written.count("--hash=sha256:"), 3)
        # pip joins the lines that end with a backslash, so the last one of a tool has none.
        ends = [line for line in written.splitlines() if not line.endswith("\\")]
        self.assertEqual(ends[1:], [f"    --hash=sha256:{OTHER}", f"    --hash=sha256:{SHA}"])

    def test_only_what_pip_installs_as_it_is_counts(self) -> None:
        self.assertEqual(tools.wheel_from(wheel(SHA)), tools.Wheel("2026-01-02", SHA))
        self.assertIsNone(tools.wheel_from({"packagetype": "sdist"}))
        for wrong in (wheel("short"), wheel(SHA, yanked=True, filename="a.whl"), "text"):
            with self.subTest(wrong), self.assertRaises(tools.UpdateError):
                tools.wheel_from(wrong)

    def test_the_nix_file_gets_the_commit_and_its_hash(self) -> None:
        nix = (ROOT / "standards/python/tools.nix").read_text(encoding="utf-8")

        changed = tools.with_commit(nix, tools.Commit("abc"), tools.NixHash("sha256-new"))

        self.assertIn('nixpkgs/archive/abc.tar.gz";', changed)
        self.assertIn('sha256 = "sha256-new";', changed)
        with self.assertRaises(tools.UpdateError):
            tools.with_commit("", tools.Commit("abc"), tools.NixHash("sha256-new"))
