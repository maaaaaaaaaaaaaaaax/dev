import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { fill, renderPrompt } from "../src/prompts.js";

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
