# JavaScript and TypeScript standard

These rules apply to the scripts, command-line programs and tests that a project writes in JavaScript or TypeScript. They do not cover the code that runs in a web page or in the web view of an app.

| Rule | Checked by |
| --- | --- |
| [1. Use Deno instead of Node](#1-use-deno-instead-of-node) | review |
| [2. Write new code in TypeScript](#2-write-new-code-in-typescript) | `deno check` for the types; review for the language |
| [3. Format, lint and check with Deno](#3-format-lint-and-check-with-deno) | `just check-js`; review for the reasons |
| [4. Give only the permissions that a program needs](#4-give-only-the-permissions-that-a-program-needs) | review |
| [5. Avoid packages, and pin those you use](#5-avoid-packages-and-pin-those-you-use) | `just check-js` for the lock file; review |
| [6. Start other programs without a shell](#6-start-other-programs-without-a-shell) | review |
| [7. Test with `deno test`](#7-test-with-deno-test) | review |

## 1. Use Deno instead of Node

Run the code with [Deno](https://docs.deno.com/runtime/) 2.9 or later. It runs TypeScript without a build step, limits what a program can access, and includes the formatter, the linter, the type checker and the test runner. A script then needs no `package.json`, `node_modules` or build tool.

- Code written for Node usually runs unchanged. Import Node's modules with the `node:` prefix, such as `node:fs/promises`. They are part of Deno, so you do not have to replace them with Deno's own functions.
- Deno ignores some of the options of these modules without an error, such as `maxRetries` of `rm`. Read the code for options that it depends on.
- If the code uses an npm package, import it through Deno, as described in [rule 5](#5-avoid-packages-and-pin-those-you-use).
- Keep Node only for a tool or a package that does not work with Deno. Try it with Deno first. In the project's documentation, write what needs Node and why, and use Node only for that part.
- When you move a project from Node, run the same tests before and after, and compare the number of tests that run.

## 2. Write new code in TypeScript

Deno checks the types of a `.ts` file, but by default it does not check those of a `.js` or `.mjs` file.

- Write a new program in TypeScript.
- Existing JavaScript can stay. If you add a file to a program in JavaScript, use JavaScript there too. Convert a program as a whole, in a change that does nothing else.
- Use `unknown` instead of `any` for a value of unknown type, such as the result of `JSON.parse`, and check it before you use it.

## 3. Format, lint and check with Deno

Import the recipes of [javascript.just](../just/README.md#javascript-and-typescript-code). `just check-js` runs `deno fmt --check`, `deno lint` and `deno check`, and `just fmt-js` formats the code.

The project needs a `deno.json` or a `deno.jsonc` at its root, which lists the files to check. Without the `include` lists, Deno also formats Markdown, JSON, HTML and CSS files, and checks the code of web pages:

```jsonc
{
  "fmt": { "include": ["scripts/**/*.ts", "tests/**/*.ts"], "lineWidth": 100 },
  "lint": { "include": ["scripts/**/*.ts", "tests/**/*.ts"] }
}
```

- Keep the recommended lint rules, which are the default. If a rule does not fit the project, exclude it in this file, with a comment that gives the reason. This needs a `deno.jsonc`.
- To ignore a rule in one place, name it and give the reason: `// deno-lint-ignore no-explicit-any -- <reason>`.
- `deno fmt --check` fails if a file has Windows line endings. Add `* text=auto eol=lf` to `.gitattributes`, so that git does not create them.
- If you format existing code for the first time, do it in a commit of its own.

## 4. Give only the permissions that a program needs

By default, a program in Deno cannot read files, use the network or start other programs. Give it permissions in the recipe that runs it, so that nobody has to type them:

```just
# Writes the report.
report:
    deno run --no-prompt --allow-read --allow-write=target --allow-net=127.0.0.1 scripts/report.ts
```

- Do not use `-A` or `--allow-all`. If a program cannot work without it, give the reason in a comment.
- Limit `--allow-write` to the folders that the program writes in, and `--allow-net` to the hosts that it uses. Give tests `--allow-net=127.0.0.1`. They can then neither reach another computer nor listen on `0.0.0.0`.
- Add `--no-prompt`. Without it, Deno waits for an answer in a terminal if a permission is missing.
- `--allow-run` lets a program do everything that the user can do, because Deno does not limit the programs that it starts. Give it only to code that needs it. A list of programs, such as `--allow-run=git`, is safer. With a list, Deno refuses to start any program while an environment variable such as `LD_LIBRARY_PATH` is set.
- Write the permissions in the command, not under `permissions` in `deno.json`. Deno 2.9 prints a warning that this setting is experimental.

## 5. Avoid packages, and pin those you use

- First use what Deno includes: the web APIs such as `fetch`, the functions of `Deno`, and Node's modules.
- Otherwise, prefer the [standard library](https://jsr.io/@std) of Deno, then another package of JSR or npm. Ask the user before you add a package from outside the standard library.
- Add a package with `deno add`, such as `deno add jsr:@std/csv` or `deno add npm:<name>`. This writes it under `imports` in `deno.json`. Do not import code from an `https:` address.
- Commit `deno.lock`, which contains the version and the hash of each package. `just check-js` fails if it is missing or out of date.
- Deno does not run the install scripts of npm packages. If a package needs its script, allow that package only, with `--allow-scripts=npm:<name>`.
- Deno does not install a version that is less than a day old. Do not turn this off with `minimumDependencyAge`.

## 6. Start other programs without a shell

Pass the arguments as a list, to `Deno.Command` or to the functions of `node:child_process`. Do not set `shell: true`: the shell can split or change the arguments, and Deno and Node do not quote them in the same way on Windows.

On Windows, Node needs a shell to start a `.bat` or `.cmd` file. Deno starts it directly, and quotes its arguments.

## 7. Test with `deno test`

- Write new tests with `Deno.test`. Existing tests can keep `node:test`, which `deno test` also runs, with its `describe`, its hooks, `skip` and `timeout`.
- Name the files `<name>_test.ts` or `<name>.test.ts`, so that Deno finds them.
- `deno test` runs the files one after another in a single process. Use `--parallel` if they do not depend on each other. `DENO_JOBS` sets how many files run at once.
- `--filter` matches only the names of the outer tests. Deno does not look at the tests inside a `describe` or at the steps of a test, and the command succeeds even if it runs no test. Check the number of tests that ran.
