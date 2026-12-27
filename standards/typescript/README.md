# TypeScript standard

These seven rules apply to scripts, command-line programs and tests. The code of a web page or of an app's web view can be JavaScript, and is not covered. `just check-ts` checks the format, the lint rules, the types and the lock file, and `/review-standard` checks the rest.

## 1. Use Deno, not Node

Run the code with Deno. Node's modules are part of Deno, with the `node:` prefix, but Deno ignores some of their options without an error, such as `maxRetries` of `rm`.

## 2. Write TypeScript, not JavaScript

By default, Deno does not check the types of `.js` and `.mjs` files.

Use `unknown` instead of `any` for a value of unknown type, such as the result of `JSON.parse`, and check it before you use it.

## 3. Format, lint and check with Deno

Import the [shared recipes](../just/README.md#typescript-code), and add a `deno.json` at the project's root:

```json
{
  "exclude": ["target", ".claude", "docs/standards", "web"],
  "fmt": { "include": ["**/*.ts"], "lineWidth": 100 }
}
```

- Under `exclude`, list build folders, folders that contain other worktrees, the files copied from dev-standards, and the code of web pages, here `web`. `deno check` also reads the files that git ignores, and `deno lint` also reads `.js` files.
- Keep `include`. Without it, Deno also formats Markdown, JSON, HTML and CSS files.
- Keep the recommended lint rules. To ignore one in one place, give the reason: `// deno-lint-ignore no-explicit-any -- <reason>`. To exclude one everywhere, rename `deno.json` to `deno.jsonc`, and give the reason in a comment there.
- Add `* text=auto eol=lf` to `.gitattributes`, because `deno fmt --check` refuses Windows line endings.

## 4. Give only the permissions that a program needs

Write the permissions in the recipe that runs the program:

```just
# Writes the report.
report:
    deno run --no-prompt --allow-read --allow-write=target --allow-net=127.0.0.1 scripts/report.ts
```

- Do not use `-A` or `--allow-all`. If a program cannot work without it, give the reason in a comment.
- Limit `--allow-write` to folders and `--allow-net` to hosts. If a test needs the network, give it only `--allow-net=127.0.0.1`.
- Limit `--allow-run` to a list of programs, such as `--allow-run=git`, because Deno does not limit what they do. On Windows, write `.exe` both in the list and in the code, or in neither.
- If Deno refuses to start a listed program because `LD_LIBRARY_PATH` is set, pass `env: { LD_LIBRARY_PATH: "" }` to `Deno.Command`. Do not remove the list.
- Add `--no-prompt`. Without it, Deno waits for an answer in a terminal if a permission is missing.

## 5. Avoid packages, and pin those you use

- First use what Deno includes, then its [standard library](https://jsr.io/@std). Ask the user before you add any other package.
- Add a package with `deno add`, such as `deno add jsr:@std/csv`, and commit `deno.lock`. Do not import code from an `https:` address.

## 6. Start other programs without a shell

Pass the arguments as a list to `Deno.Command`. Do not use `shell: true` of `node:child_process`, because the shell can split or change the arguments.

## 7. Write tests with `Deno.test`

- Name the files `<name>.test.ts` or `<name>_test.ts`, so that `deno test` finds them.
- `--filter` does not look at the steps of a test, and the command succeeds even if it runs no test. Check the number of tests that ran.
