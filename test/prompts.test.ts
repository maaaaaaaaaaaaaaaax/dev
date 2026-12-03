import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { fill, renderPrompt, templateNames } from "../src/prompts.js";

test("fill replaces placeholders inside values too", () => {
  expect(fill("{{a}} and {{b}}", { a: "x{{b}}", b: "y" })).toBe("xy and y");
  expect(fill("{{unknown}}", {})).toBe("{{unknown}}");
  expect(fill("a {{x}} b", { x: "cost $& and $' end" })).toBe("a cost $& and $' end b");
});

test("renderPrompt puts the common block in front of the stage text", () => {
  vi.stubEnv("DEV_HOME", join(tmpdir(), "dev-no-home"));
  const prompt = renderPrompt(
    "plan",
    { what: "task: x", repo: "/r", tier: "m", stage: "plan", dir: "/r/.tmp/d" },
    undefined,
  );
  expect(prompt.startsWith("Task: task: x in /r (tier m, stage plan).")).toBe(true);
  expect(prompt).toContain(
    "Stage plan: research the code and write an implementation plan to /r/.tmp/d/plan.md.",
  );
});

test("a repo override replaces the built-in template", () => {
  const repo = mkdtempSync(join(tmpdir(), "dev-prompts-"));
  mkdirSync(join(repo, ".dev", "prompts"), { recursive: true });
  writeFileSync(join(repo, ".dev", "prompts", "docs.md"), "custom {{stage}}\n");
  expect(renderPrompt("docs", { stage: "docs" }, repo)).toBe("custom docs");
});

test("selfreview is told to judge the diff against the issue and the plan", () => {
  vi.stubEnv("DEV_HOME", join(tmpdir(), "dev-no-home"));
  const prompt = renderPrompt("selfreview", { dir: "/r/.tmp/d", base: "origin/main" }, undefined);
  expect(prompt).toContain("against the issue in /r/.tmp/d/context.md and the plan");
});

test("the prompts carry the done-when list from the plan to the review and the PR", () => {
  vi.stubEnv("DEV_HOME", join(tmpdir(), "dev-no-home"));
  const vars = { dir: "/r/.tmp/d", base: "origin/main" };
  const plan = renderPrompt("plan", vars, undefined);
  expect(plan).toContain('"## Done when"');
  expect(plan).toContain('"- D1: <something you can check>"');
  const review = renderPrompt("selfreview", vars, undefined);
  expect(review).toContain('"## Done when" section to /r/.tmp/d/review.md');
  expect(review).toContain('"- [x] D1: <the line> - <evidence: test name or file:line>"');
  expect(review).toContain('"- [ ] D1: <the line> - not done: <reason>"');
  expect(renderPrompt("pr", vars, undefined)).toContain(
    'If /r/.tmp/d/review.md has a "## Done when" list, copy it unchanged',
  );
});

const VARS = {
  what: "issue 1 - x",
  repo: "/r",
  tier: "m",
  stage: "s",
  dir: "/r/.tmp/d",
  cache: "- digest",
  roles: "- none",
  practices: "- rule",
  note: "none",
  digest_rule: "",
  plan_src: "",
  step_rule: "",
  base: "origin/main",
  fail_tail: "boom",
  pr: "7",
  timebox: "",
};

test("every built-in stage has a prompt file", () => {
  expect(templateNames()).toEqual([
    "common",
    "docs",
    "fixfail",
    "implement",
    "plan",
    "pr",
    "refine",
    "release",
    "review",
    "selfreview",
    "work",
  ]);
});

test.each(templateNames().filter((name) => name !== "common"))(
  "the %s prompt renders without a leftover placeholder",
  (name) => {
    vi.stubEnv("DEV_HOME", join(tmpdir(), "dev-no-home"));
    const prompt = renderPrompt(name, VARS, undefined);
    expect(prompt.startsWith("Task: issue 1 - x in /r (tier m, stage s).")).toBe(true);
    expect(prompt).not.toMatch(/\{\{.*?\}\}/);
  },
);
