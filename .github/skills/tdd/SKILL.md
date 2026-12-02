---
name: tdd
description: Use when adding or changing tests, or when fixing a small bug test-first.
---

# TDD

- Tests live in `test/<module>.test.ts` and use vitest. Run one file with `pnpm vitest run test/<module>.test.ts`.
- Write the failing test first, see it fail for the right reason, then make it pass.
- Test behavior through exported functions. Use `test.each` for several cases of the same rule.
- Never make a check pass by deleting or skipping a test, loosening an assertion or adding `eslint-disable`.
- Update a snapshot only when the changed output is intended, and say so in the summary.
