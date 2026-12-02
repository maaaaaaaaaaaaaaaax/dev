---
name: review
description: Use when reviewing a diff, a pull request or finished work in this repository.
---

# Review

- Compare the diff with the issue and the plan. Report work that is missing or not asked for.
- Safety: `GIT_WRITE_VERBS` is not shortened, gates do not continue without the user, processes start only in `src/git.ts`.
- Tests: every behavior change has a test; no test was removed, skipped or loosened; snapshot changes are intended.
- Docs: README, tutorial and `docs/adapters.md` match the new behavior.
- `pnpm check` passes.
- Report findings with `file:line`, most important first. If there are none, say so and name what was not checked.
