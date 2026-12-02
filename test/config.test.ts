import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { DEFAULT_CONFIG, DEFAULT_PRACTICES, loadConfig, merge, practices } from "../src/config.js";

function dirs() {
  const root = mkdtempSync(join(tmpdir(), "dev-config-"));
  const home = join(root, "home");
  const repo = join(root, "repo");
  mkdirSync(home);
  mkdirSync(join(repo, ".dev"), { recursive: true });
  return { home, repo };
}

describe("merge", () => {
  test("merges objects key by key and replaces arrays", () => {
    expect(merge({ a: { b: 1, c: 2 }, l: [1, 2] }, { a: { c: 3 }, l: [9] })).toEqual({
      a: { b: 1, c: 3 },
      l: [9],
    });
  });

  test("an empty YAML key keeps the default", () => {
    expect(merge({ size: { a: 1 } }, { size: null })).toEqual({ size: { a: 1 } });
  });
});

describe("loadConfig", () => {
  test("defaults without files", () => {
    const { home, repo } = dirs();
    expect(loadConfig(repo, home)).toEqual(DEFAULT_CONFIG);
  });

  test("repo overrides home, home overrides defaults", () => {
    const { home, repo } = dirs();
    writeFileSync(join(home, "dev.yaml"), "backend: copilot\ncheckRetries: 5\n");
    writeFileSync(
      join(repo, ".dev", "dev.yaml"),
      "backend: claude\ntiers:\n  xs:\n    model: { claude: haiku }\n",
    );
    const config = loadConfig(repo, home);
    expect(config.backend).toBe("claude");
    expect(config.checkRetries).toBe(5);
    expect(config.tiers.xs.model).toEqual({ claude: "haiku" });
    expect(config.tiers.xs.stages).toEqual(DEFAULT_CONFIG.tiers.xs.stages);
  });

  test("rejects unknown stages and wrong types", () => {
    const { home, repo } = dirs();
    writeFileSync(join(home, "dev.yaml"), "tiers:\n  m:\n    stages: [start, deploy]\n");
    expect(() => loadConfig(repo, home)).toThrow(/unknown stage 'deploy'/);
    writeFileSync(join(home, "dev.yaml"), "checkRetries: two\n");
    expect(() => loadConfig(repo, home)).toThrow(/checkRetries must be a number/);
    writeFileSync(join(home, "dev.yaml"), "roles:\n  plan: { keywords: plan }\n");
    expect(() => loadConfig(repo, home)).toThrow(/roles.plan: keywords and skills must be lists/);
  });
});

describe("practices", () => {
  test("default plus stage file", () => {
    const { repo } = dirs();
    writeFileSync(join(repo, ".dev", "practices.plan.md"), "- plan rule\n");
    vi.stubEnv("DEV_HOME", join(repo, "no-home"));
    expect(practices(repo, "plan")).toBe(DEFAULT_PRACTICES + "\n- plan rule");
    expect(practices(repo, "docs")).toBe(DEFAULT_PRACTICES);
  });
});

test("rejects an empty role and a model that is not a mapping", () => {
  const root = mkdtempSync(join(tmpdir(), "dev-config-"));
  writeFileSync(join(root, "dev.yaml"), "roles:\n  plan:\n");
  expect(() => loadConfig(undefined, root)).toThrow(/roles.plan/);
  writeFileSync(join(root, "dev.yaml"), "tiers:\n  xs: { model: haiku }\n");
  expect(() => loadConfig(undefined, root)).toThrow(/tiers.xs.model must map backend/);
});
