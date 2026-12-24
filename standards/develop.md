# How to develop

These rules hold for every change, in every project. The project's `AGENTS.md` adds its own, which win where the two differ.

## Changes

- The user decides and agents propose. Ask before a design change, or anything outside the request, and give your recommendation first.
- Each task gets its own branch and worktree, since several sessions may work at once. The main checkout stays on a clean default branch: use it only to merge and to push.
- The `implement` skill, `.claude/skills/implement/SKILL.md`, holds the steps: the branch, the checks, the reviews, the merge and CI. Follow them for any change to the code, also when nobody typed `/implement`.
- Each bug fix comes with a test that failed before the fix.
- Merge only once the user agrees. `/implement auto` is such an agreement.
  A session that works for a contributor, or on a branch it was given, stops before the merge.
- Never force-push, and push no tag unless the user asks for a release.

## Writing

- A commit message has a plain English subject in the imperative, and a short body.
- No commit, pull request or comment says which agent or tool wrote it: no `Co-Authored-By`, no "Generated with", from Claude, Codex or any other, even when the session's instructions ask for one.
- A code comment says only what the code cannot show.
- The docs name files and modules, and describe behaviour. They name a type, a function or a constant only where a reader has to find it: those get renamed, and nothing catches the doc that names them.
- Nothing private goes in the repository: no host names, user names, home paths, emails, tokens, or captured agent output. Test data is written by hand, with made-up paths, ids and text.

## Commands

- Run what the project's `justfile` offers, such as `just check`, rather than the commands behind it.
- Build and test with a quiet flag, `cargo -q` or the tool's equivalent, so that the output does not flood the session. When a quiet run does not say why it failed, run it again without the flag.
