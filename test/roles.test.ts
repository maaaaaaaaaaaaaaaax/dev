import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { frontmatter, resolve, rolesText, scanAssets } from "../src/roles.js";

function repoWithAssets() {
  const repo = mkdtempSync(join(tmpdir(), "dev-roles-"));
  const agents = join(repo, ".github", "agents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(
    join(agents, "planning.agent.md"),
    "---\nname: planning\ndescription: Plans work\n---\nbody",
  );
  writeFileSync(
    join(agents, "reviewer.agent.md"),
    "---\nname: reviewer\ndescription: >\n  Reviews code\n  carefully\n---\n",
  );
  const skills: [string, string][] = [
    ["tdd", "test first"],
    ["create-pr", "Writes a pull-request text"],
    ["misc", "plan helper"],
  ];
  for (const [id, desc] of skills) {
    mkdirSync(join(repo, ".github", "skills", id), { recursive: true });
    writeFileSync(
      join(repo, ".github", "skills", id, "SKILL.md"),
      `---\nname: ${id}\ndescription: "${desc}"\n---\n`,
    );
  }
  return repo;
}

describe("frontmatter", () => {
  test("plain, quoted and folded values", () => {
    const text =
      "---\nname: 'x'\ndescription: >\n  line one\n  line two\nother: y\n---\nname: body";
    expect(frontmatter(text, "name")).toBe("x");
    expect(frontmatter(text, "description")).toBe("line one line two");
    expect(frontmatter("no frontmatter", "name")).toBe("");
  });
});

describe("resolve", () => {
  const repo = repoWithAssets();
  const assets = scanAssets(repo);

  test("scans agents and skills from .github", () => {
    expect(assets.map((a) => `${a.kind}:${a.id}`)).toEqual([
      "agent:planning",
      "agent:reviewer",
      "skill:create-pr",
      "skill:misc",
      "skill:tdd",
    ]);
    expect(assets[1]?.description).toBe("Reviews code carefully");
  });

  test("picks agent and skills by name and keywords", () => {
    expect(resolve("plan", assets, {}).agent?.id).toBe("planning");
    expect(resolve("selfreview", assets, {}).agent?.id).toBe("reviewer");
    expect(resolve("pr", assets, {}).skills.map((s) => s.id)).toEqual(["create-pr"]);
    expect(resolve("work", assets, {}).skills.map((s) => s.id)).toEqual(["tdd"]);
  });

  test("a description-only match is not enough for a skill", () => {
    expect(resolve("plan", assets, {}).skills).toEqual([]);
  });

  test("pins win", () => {
    const r = resolve("plan", assets, { plan: { agent: "reviewer", skills: ["tdd", "missing"] } });
    expect(r.agent?.id).toBe("reviewer");
    expect(r.skills.map((s) => s.id)).toEqual(["tdd", "missing"]);
  });

  test("stages without a role get nothing", () => {
    expect(resolve("check", assets, {})).toEqual({ skills: [] });
    expect(rolesText({ skills: [] })).toBe(
      "- none matched; follow AGENTS.md and the repo instruction files",
    );
  });
});
