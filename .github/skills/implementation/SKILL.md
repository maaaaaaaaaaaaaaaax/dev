---
name: implementation
description: Use when implementing or changing code or tests in this repository.
---

# Implementation

- Do one plan step at a time. Do not add work the plan or issue does not ask for.
- Write or change the test first where it makes sense (see the `tdd` skill).
- Only `src/git.ts` starts processes. Adapters in `src/adapters/` only build command lines and parse output.
- A new or changed adapter also needs the safety test in `test/adapters.test.ts` and its column in `docs/adapters.md`.
- Never shorten `GIT_WRITE_VERBS` or make a gate continue without the user.
- Imports of local files end in `.js`. No new dependencies without asking.
- Run `pnpm check` before finishing. Update README or tutorial when behavior changes.
- Finish with: files changed, checks run, open items.
