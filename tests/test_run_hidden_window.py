import json
import os
import shutil
import socket
import subprocess
import sys
import unittest
from pathlib import Path

from repos import PROGRAMS, PYTHON, ROOT, RepoTest

SCRIPT = str(ROOT / "standards/run_hidden_window.py")
WORDS = [
    "a b",
    'say "hi"',
    "C:\\folder\\",
    'end\\"',
    "",
    "%PATH%",
    "$HOME",
    "é",
    "--help",
    "a;b&c|d",
]
# More than a slow start takes, and less than STAY stays.
SECONDS = 30
PRINT_WORDS = "import json, sys; print(json.dumps(sys.argv[1:]))"
# Starts the rest of its arguments as a command, and waits for it.
RUN = "import subprocess, sys; subprocess.run(sys.argv[1:])"
# Says on a connection that it runs, and keeps the connection open until it ends.
STAY = """
import socket, sys, time
connection = socket.create_connection(("127.0.0.1", int(sys.argv[1])))
connection.sendall(b"x")
time.sleep(60)
"""
# Starts Python with the rest of its arguments, and ends without waiting for it, once it is told to.
LEAVE = """
import subprocess, sys
subprocess.Popen([sys.executable, *sys.argv[1:]], stdin=subprocess.DEVNULL)
sys.stdin.read(1)
"""
# In a console of its own, runs a command that ignores Ctrl+C, as a program without a console does,
# and presses Ctrl+C once it is told to. Prints the exit code.
PRESS_CTRL_C = """
import ctypes, signal, subprocess, sys
kernel32 = ctypes.WinDLL("kernel32")
# The programs of some shells inherit a setting that ignores Ctrl+C.
kernel32.SetConsoleCtrlHandler(None, 0)
started = subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL)
sys.stdin.read(1)
signal.signal(signal.SIGINT, signal.SIG_IGN)
kernel32.GenerateConsoleCtrlEvent(0, 0)
print(started.wait(15))
"""
CLEAN_UP = """
import sys, time
try:
    exec(sys.argv[2])
except KeyboardInterrupt:
    time.sleep(1)
    sys.exit(9)
"""
IGNORE_CTRL_C = "import signal; signal.signal(signal.SIGINT, signal.SIG_IGN)"

on_windows = unittest.skipUnless(sys.platform == "win32", "only Windows can hide the windows")


class RunHiddenWindowTest(RepoTest):
    def setUp(self) -> None:
        super().setUp()
        self.env.pop("SHOW_WINDOW", None)

    def launch(self, *command: str, fails: bool | None = False) -> str:
        return self.run_in(self.temp, PYTHON, SCRIPT, *command, fails=fails)

    def code_of(self, code: int) -> int:
        command = [PYTHON, SCRIPT, PYTHON, "-c", f"import os; os._exit({code})"]
        return subprocess.run(command, check=False, env=self.env, timeout=60).returncode

    def recipe(self, *command: str) -> list[str]:
        """The command that runs this one through the shared recipe."""
        folder = self.repo("it's a project")
        shutil.copytree(ROOT / "standards", folder / "docs/standards")
        justfile = folder / "justfile"
        justfile.write_text("import 'docs/standards/just/rust.just'\n", encoding="utf-8")
        return ["just", "--justfile", str(justfile), "run-hidden-window", *command]

    def assert_ends(self, launcher: list[str], *, port: socket.socket, kill: bool) -> None:
        """Ends the launcher once the program on the port runs, and checks that it ends too."""
        with subprocess.Popen(launcher, env=self.env, stdin=subprocess.PIPE) as started:
            try:
                connection, _ = port.accept()
                with connection:
                    connection.settimeout(SECONDS)
                    self.assertEqual(connection.recv(1), b"x")
                    if kill:
                        started.kill()
                    else:
                        started.communicate(b"x", timeout=SECONDS)
                    try:
                        said = connection.recv(1)
                    except ConnectionResetError:
                        said = b""
                    self.assertEqual(said, b"")
            finally:
                started.kill()

    def stay(self) -> tuple[socket.socket, list[str]]:
        """A port, and the arguments with which Python connects to it and stays."""
        port = socket.create_server(("127.0.0.1", 0))
        self.addCleanup(port.close)
        port.settimeout(SECONDS)
        return port, ["-c", STAY, str(port.getsockname()[1])]

    @on_windows
    def test_a_window_is_not_on_the_users_desktop(self) -> None:
        window = str(PROGRAMS / "window.py")
        here = self.run_in(self.temp, PYTHON, window)
        there, state = self.launch(PYTHON, window, here).split()
        self.assertNotEqual(there, here)
        self.assertEqual(state, "visible")

    @on_windows
    def test_the_exit_code_comes_back(self) -> None:
        # The last is how Windows reports a crash.
        for code, wanted in ((0, 0), (7, 7), (-0x3FFFFFFB, 0xC0000005)):
            self.assertEqual(self.code_of(code), wanted)

    @on_windows
    def test_each_word_arrives_unchanged(self) -> None:
        said = self.launch(PYTHON, "-c", PRINT_WORDS, *WORDS)
        self.assertEqual(json.loads(said), WORDS)

    @on_windows
    def test_the_command_ends_with_the_launcher(self) -> None:
        port, stay = self.stay()
        self.assert_ends([PYTHON, SCRIPT, PYTHON, *stay], port=port, kill=True)

    @on_windows
    def test_the_command_ends_with_the_program_that_started_the_launcher(self) -> None:
        port, stay = self.stay()
        parent = [PYTHON, "-c", RUN]
        self.assert_ends([*parent, PYTHON, SCRIPT, PYTHON, *stay], port=port, kill=True)

    @on_windows
    @unittest.skipUnless(shutil.which("just"), "just is not installed")
    def test_the_command_ends_with_just(self) -> None:
        port, stay = self.stay()
        self.assert_ends(self.recipe(PYTHON, *stay), port=port, kill=True)

    @on_windows
    def test_what_the_command_leaves_ends_with_it(self) -> None:
        port, stay = self.stay()
        self.assert_ends([PYTHON, SCRIPT, PYTHON, "-c", LEAVE, *stay], port=port, kill=False)

    def test_ctrl_c_ends_a_command_after_it_had_time_to_clean_up(self) -> None:
        if sys.platform != "win32":
            self.skipTest("only Windows can hide the windows")
        port, (flag, stay, number) = self.stay()
        for command, code in (
            ([flag, IGNORE_CTRL_C + stay, number], b"130"),
            ([flag, CLEAN_UP, number, stay], b"9"),
        ):
            with self.subTest(code=code):
                self.assertEqual(self.press_ctrl_c([PYTHON, SCRIPT, PYTHON, *command], port), code)

    def press_ctrl_c(self, command: list[str], port: socket.socket) -> bytes:
        """What the command returns after Ctrl+C, once the program on the port runs."""
        if sys.platform != "win32":
            return b""
        with subprocess.Popen(
            [PYTHON, "-c", PRESS_CTRL_C, *command],
            env=self.env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW,
        ) as started:
            connection, _ = port.accept()
            with connection:
                connection.settimeout(SECONDS)
                self.assertEqual(connection.recv(1), b"x")
                said, _ = started.communicate(b"x", timeout=2 * SECONDS)
        return said.strip()

    @unittest.skipUnless(shutil.which("just"), "just is not installed")
    def test_the_recipe_passes_each_word_unchanged(self) -> None:
        self.env["SHOW_WINDOW"] = "1"
        said = self.run_in(self.temp, *self.recipe(PYTHON, "-c", PRINT_WORDS, *WORDS))
        self.assertEqual(json.loads(said), WORDS)

    @unittest.skipUnless(shutil.which("just"), "just is not installed")
    def test_a_projects_recipe_can_use_the_shared_one(self) -> None:
        self.env["SHOW_WINDOW"] = "1"
        just = self.recipe()[:-1]
        words = " ".join(f"'{word}'" for word in (PYTHON, "-c", PRINT_WORDS, *WORDS))
        with Path(just[-1]).open("a", encoding="utf-8") as justfile:
            print(f"\ntest-window: (run-hidden-window {words})", file=justfile)
        self.assertEqual(json.loads(self.run_in(self.temp, *just, "test-window")), WORDS)

    def test_the_user_can_see_the_windows(self) -> None:
        self.env["SHOW_WINDOW"] = "1"
        said = self.launch(PYTHON, "-c", PRINT_WORDS, *WORDS)
        self.assertEqual(json.loads(said), WORDS)
        self.assertEqual(self.code_of(7), 7)
        if sys.platform == "win32":
            window = str(PROGRAMS / "window.py")
            here = self.run_in(self.temp, PYTHON, window)
            self.assertEqual(self.launch(PYTHON, window, here), here)

    @unittest.skipIf(sys.platform == "win32", "Windows can hide the windows")
    def test_a_system_that_cannot_hide_windows_runs_nothing(self) -> None:
        file = self.temp / "ran"
        said = self.launch(PYTHON, "-c", f"open({str(file)!r}, 'w')", fails=True)
        self.assertIn("SHOW_WINDOW=1", said)
        self.assertFalse(Path(file).exists())

    def test_a_missing_program_is_named(self) -> None:
        said = self.launch("no-such-program", fails=True)
        self.assertEqual(said, "run-hidden-window: cannot find no-such-program")
        self.assertIn("give the command", self.launch(fails=True))

    @on_windows
    def test_a_file_that_is_no_program_is_named(self) -> None:
        file = self.temp / "notes.exe"
        file.write_text("notes", encoding="utf-8")
        self.assertIn(f"cannot run {file}: ", self.launch(str(file), fails=True))

    @on_windows
    def test_a_path_may_leave_out_exe(self) -> None:
        said = self.launch(str(Path(PYTHON).with_suffix("")), "-c", "print(1)")
        self.assertEqual(said, "1")

    @on_windows
    def test_a_batch_file_gets_only_words_that_cmd_leaves_alone(self) -> None:
        tool = self.temp / "tool.cmd"
        tool.write_text("@echo %*\n", encoding="utf-8")
        self.assertEqual(self.launch(str(tool), "a", "b c", "--d=1"), 'a "b c" --d=1')
        for word in ("a&echo b", "a|b", "a>b", "a<b", "%OS%", "^a", 'a"b', "a\nb", "a)"):
            for shown in ("0", "1"):
                with self.subTest(word, shown=shown):
                    self.env["SHOW_WINDOW"] = shown
                    self.assertIn("cmd.exe", self.launch(str(tool), "x", word, fails=True))

    @on_windows
    def test_a_batch_file_may_be_in_any_folder(self) -> None:
        for folder in ("Files (x86)", "R&D", "R & D", "a(1)", "a,b;c=d", "50%", "x^y"):
            tool = self.temp / folder / "tool.cmd"
            tool.parent.mkdir()
            tool.write_text("@echo %*\n", encoding="utf-8")
            for shown in ("0", "1"):
                with self.subTest(folder, shown=shown):
                    self.env["SHOW_WINDOW"] = shown
                    self.assertEqual(self.launch(str(tool), "a", "b c"), 'a "b c"')

    @on_windows
    def test_nothing_stays_when_the_parent_ends_at_once(self) -> None:
        leave = "import subprocess, sys; subprocess.Popen(sys.argv[1:])"
        sleep = [PYTHON, "-c", "import time; time.sleep(60)"]
        # The first ends too, because Windows keeps a process while its parent has a handle to it.
        command = [*[PYTHON, "-c", leave] * 2, PYTHON, SCRIPT, *sleep]
        # The programs share the output, so this waits for all of them.
        subprocess.run(command, check=True, env=self.env, capture_output=True, timeout=SECONDS)

    @on_windows
    @unittest.skipUnless(shutil.which("just"), "just is not installed")
    def test_the_command_ends_with_just_in_a_virtual_environment(self) -> None:
        venv = self.temp / "venv"
        self.run_in(self.temp, PYTHON, "-m", "venv", "--without-pip", str(venv))
        self.env["PATH"] = f"{venv / 'Scripts'}{os.pathsep}{self.env['PATH']}"
        port, stay = self.stay()
        self.assert_ends(self.recipe(PYTHON, *stay), port=port, kill=True)

    @on_windows
    @unittest.skipUnless(shutil.which("just"), "just is not installed")
    def test_the_command_ends_with_just_when_python_is_started_by_another_program(self) -> None:
        # As the `python` of some installers does, this one starts the real one and waits for it.
        shim = self.temp / "shim.py"
        code = "import subprocess, sys; subprocess.run([sys.executable, *sys.argv[1:]])"
        shim.write_text(code, encoding="utf-8")
        just = self.recipe()[:-1]
        window = Path(just[-1]).parent / "docs/standards/just/window.just"
        text = window.read_text(encoding="utf-8")
        text = text.replace('{ "python" }', f"{{ 'python {shim}' }}")
        window.write_text(text, encoding="utf-8")
        port, stay = self.stay()
        command = [*just, "run-hidden-window", PYTHON, *stay]
        self.assert_ends(command, port=port, kill=True)

    def test_a_name_that_is_not_text_is_printed(self) -> None:
        said = self.launch("no-\udcff", fails=True)
        self.assertEqual(said, r"run-hidden-window: cannot find no-\udcff")

    @unittest.skipIf(sys.platform == "win32", "Windows has no signals")
    def test_a_signal_gives_the_exit_code_of_a_shell(self) -> None:
        self.env["SHOW_WINDOW"] = "1"
        code = "import os; os.kill(os.getpid(), 11)"
        done = subprocess.run(
            [PYTHON, SCRIPT, PYTHON, "-c", code], check=False, env=self.env, timeout=SECONDS
        )
        self.assertEqual(done.returncode, 128 + 11)
