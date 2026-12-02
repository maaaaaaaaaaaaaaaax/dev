import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RoleConfig } from "./config.js";

// Finds the repo's agents (.github/agents/<id>.agent.md) and skills (.github/skills/<id>/SKILL.md)
// and picks the best match for each stage by name and description.

export type Asset = {
  kind: "agent" | "skill";
  id: string;
  name: string;
  path: string;
  description: string;
};

export type Resolution = { agent?: { id: string; path?: string }; skills: Asset[] };

const DEFAULT_KEYWORDS: Record<string, string> = {
  start: "start-issue kickoff",
  refine: "refin",
  plan: "plan",
  implement: "implement",
  review: "review",
  docs: "changelog adr-",
  pr: "pr-creation pull-request create-pr",
  release: "release",
  work: "tdd",
};

export const INVENTORY_STAGES = [
  "start",
  "refine",
  "plan",
  "implement",
  "selfreview",
  "docs",
  "pr",
  "release",
];

/** The role a stage looks for; stages without a role get no agent or skills. */
export function stageRole(stage: string): string | undefined {
  const role = stage === "selfreview" ? "review" : stage;
  return role in DEFAULT_KEYWORDS ? role : undefined;
}

/** A value from a markdown file's YAML frontmatter, including folded (>, |) values. */
export function frontmatter(text: string, key: string): string {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return "";
  const end = lines.indexOf("---", 1);
  const body = lines.slice(1, end === -1 ? undefined : end);
  const at = body.findIndex((line) => line.startsWith(`${key}:`));
  if (at === -1) return "";
  const value = (body[at] ?? "").slice(key.length + 1).trim();
  if (value === ">" || value === "|") {
    const folded: string[] = [];
    for (const line of body.slice(at + 1)) {
      if (!/^\s+/.test(line)) break;
      folded.push(line.trim());
    }
    return folded.join(" ");
  }
  return value.replace(/^["']|["']$/g, "");
}

export function scanAssets(repo: string): Asset[] {
  const read = (kind: Asset["kind"], id: string, path: string): Asset => {
    const text = readFileSync(path, "utf8");
    return {
      kind,
      id,
      path,
      name: frontmatter(text, "name"),
      description: frontmatter(text, "description"),
    };
  };
  const agentsDir = join(repo, ".github", "agents");
  const skillsDir = join(repo, ".github", "skills");
  const agents = listDir(agentsDir)
    .filter((f) => f.endsWith(".agent.md"))
    .map((f) => read("agent", f.slice(0, -".agent.md".length), join(agentsDir, f)));
  const skills = listDir(skillsDir)
    .filter((d) => existsSync(join(skillsDir, d, "SKILL.md")))
    .map((d) => read("skill", d, join(skillsDir, d, "SKILL.md")));
  return [...agents, ...skills];
}

function listDir(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

/**
 * Scores every asset for the stage's role: exact id/name match +10, keyword in id/name +3,
 * keyword in description +1. Best agent and the top two skills (score >= 3) win; pins override.
 */
export function resolve(
  stage: string,
  assets: Asset[],
  roles: Record<string, RoleConfig>,
): Resolution {
  const role = stageRole(stage);
  if (!role) return { skills: [] };
  const pin = roles[role] ?? {};
  const keywords = pin.keywords ?? (DEFAULT_KEYWORDS[role] ?? "").split(" ").filter(Boolean);
  const scored = assets
    .map((asset) => ({ asset, score: score(asset, stage, role, keywords) }))
    .filter(({ asset, score }) => score > 0 && (asset.kind === "agent" || score >= 3));

  let agent: Resolution["agent"];
  let best = 0;
  for (const { asset, score } of scored) {
    if (asset.kind === "agent" && score > best) [agent, best] = [asset, score];
  }
  let skills = scored
    .filter(({ asset }) => asset.kind === "skill")
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(({ asset }) => asset);

  if (pin.agent)
    agent = assets.find((a) => a.kind === "agent" && a.id === pin.agent) ?? { id: pin.agent };
  if (pin.skills) {
    skills = pin.skills.map(
      (id) =>
        assets.find((a) => a.kind === "skill" && a.id === id) ?? {
          kind: "skill",
          id,
          name: "",
          path: "",
          description: "",
        },
    );
  }
  return { agent, skills };
}

function score(asset: Asset, stage: string, role: string, keywords: string[]): number {
  const id = asset.id.toLowerCase();
  const name = asset.name.toLowerCase();
  const description = asset.description.toLowerCase();
  let total = [id, name].some((n) => n === stage || n === role) ? 10 : 0;
  for (const kw of keywords) {
    if (`${id} ${name}`.includes(kw)) total += 3;
    if (description.includes(kw)) total += 1;
  }
  return total;
}

export function skillsText(skills: Asset[]): string {
  return skills.map((s) => `${s.id}(${s.path})`).join(" ");
}

/** The roles block of a prompt. */
export function rolesText(r: Resolution): string {
  const lines: string[] = [];
  if (r.agent) lines.push(`- agent: ${r.agent.id}`);
  if (r.skills.length) lines.push(`- skills (load and follow SKILL.md): ${skillsText(r.skills)}`);
  return lines.length
    ? lines.join("\n")
    : "- none matched; follow AGENTS.md and the repo instruction files";
}

/** `dev inventory`: all assets, then the resolution per stage. */
export function inventory(assets: Asset[], roles: Record<string, RoleConfig>): string[] {
  const out = ["[dev] agents and skills:"];
  for (const a of assets) {
    out.push(`  ${a.kind.padEnd(6)} ${a.id.padEnd(24)} ${a.description.slice(0, 70)}`);
  }
  out.push("[dev] role -> resolution:");
  for (const stage of INVENTORY_STAGES) {
    const r = resolve(stage, assets, roles);
    out.push(
      `  ${stage.padEnd(11)} agent=${(r.agent?.id ?? "-").padEnd(18)} skills=${skillsText(r.skills) || "-"}`,
    );
  }
  return out;
}
