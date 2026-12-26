import io
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

from repos import ROOT

sys.path.insert(0, str(ROOT / "scripts"))
import update_python_tools as tools

sys.path.insert(0, str(ROOT / "standards/python"))
import tools as installer

SHA = "0123456789abcdef" * 4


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
            tools.Release("ruff", "1.2.3", "2026-01-02", (SHA, SHA[::-1])),
            tools.Release("ty", "4.5", "2026-01-02", (SHA,)),
        )

        written = tools.requirements(releases)

        self.assertEqual(installer.pinned(written), [("ruff", "1.2.3"), ("ty", "4.5")])
        self.assertEqual(written.count("--hash=sha256:"), 3)
        # pip joins the lines that end with a backslash, so the last one of a tool has none.
        ends = [line for line in written.splitlines() if not line.endswith("\\")]
        self.assertEqual(ends[1:], [f"    --hash=sha256:{SHA[::-1]}", f"    --hash=sha256:{SHA}"])

    def test_only_what_pip_installs_as_it_is_counts(self) -> None:
        self.assertEqual(tools.wheel_from(wheel(SHA)), ("2026-01-02", SHA))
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
