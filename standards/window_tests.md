# Tests that open windows

These rules apply to projects whose tests or trials open windows. Such windows can take the user's keyboard while the user works in another window.

## Hide the windows

On Windows, `just run-hidden-window <command>` runs a command without showing its windows, so that the user can keep working while the tests run. It cannot hide windows on Linux and macOS yet.

```sh
just run-hidden-window node ui_tests/run.mjs
```

Both [rust.just and python.just](just/README.md) contain this recipe. It requires Python 3.11 or later. It prints the command's output and returns its exit code. When the command ends, or when you stop `just`, it also ends all the hidden programs that the command started. After Ctrl+C, the command has 5 seconds to clean up.

| System | What the recipe does | With `SHOW_WINDOW=1` |
| --- | --- | --- |
| Windows | Runs the command on a separate desktop, created with `CreateDesktop` | Runs the command on the user's desktop |
| Linux, macOS | Fails without running the command, because it cannot hide windows there yet | Runs the command on the user's desktop |

## Hide them in the project's recipes

If a recipe of the project opens windows, hide them in that recipe, so that nobody has to remember it. Pass the command as separate strings:

```just
# Tests the interface in real windows.
test-window: (run-hidden-window "node" "ui_tests/run.mjs")
```

A test runner can also start the script itself: `python docs/standards/run_hidden_window.py <command>`. Do not use this command in a recipe. If `just` is killed, the shell of the recipe keeps running, so the hidden programs keep running too.

## Show the windows

To see the windows, set the environment variable `SHOW_WINDOW` to `1`. In PowerShell: `$env:SHOW_WINDOW = "1"`. The windows can then take the keyboard. Programs that the command leaves behind keep running, and the command itself keeps running if `just` is killed.

In CI, nobody uses the desktop. Set `SHOW_WINDOW=1` there on Linux and macOS, because the recipe fails without it.

## Limits of a separate desktop

A separate desktop hides only the windows of the programs that the command starts. Write the tests with these limits in mind:

- **The clipboard is shared with the user.** Do not copy or paste in a test.
- **A program that is already running opens its windows on the user's desktop.** For example, a link opens in the user's browser. Give the tested app its own data folder, because an app or a WebView2 that shares one with a running app can use the processes of that app.
- **A console may open on the user's desktop.** Windows Terminal might show it there if an app without a console starts a command-line program. This is not tested. To avoid it, start such a program with `CREATE_NO_WINDOW`.
- **A shared server ends with the command that started it.** Start `adb` or `sccache` before the hidden command if other sessions use it.
- **Nobody sees a dialog that waits for an answer.** Set a time limit in the tests.
- **`npm`, `npx` and other `.cmd` or `.bat` programs run in `cmd.exe`**, which changes some characters, such as `&`, `|` and `%`. The recipe fails if an argument contains one of them. Run `node <script>` instead.
- **Programs on the user's desktop do not find the hidden windows.** Take screenshots in the hidden command or in the app itself, for example through the DevTools protocol.
- **Simulated keyboard and mouse input may not arrive**, for example from `SendInput`. Send the input to the app itself, for example through the DevTools protocol.
