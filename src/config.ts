import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { DevError, say } from "./log.js";

export const STAGES = [
  "start",
  "refine",
  "plan",
  "implement",
  "work",
  "check",
  "selfreview",
  "docs",
  "handoff",
  "pr",
  "release",
] as const;
export type Stage = (typeof STAGES)[number];

export const TIERS = ["xs", "s", "m", "l"] as const;
export type Tier = (typeof TIERS)[number];

export type TierConfig = {
  stages: Stage[];
  effort: string;
  /** model per backend, e.g. { claude: "sonnet" }; empty or missing = the tool's default */
  model: Record<string, string>;
};

export type RoleConfig = { agent?: string; skills?: string[]; keywords?: string[] };

export type Config = {
  /** copilot or claude; empty = first CLI found */
  backend: string;
  tiers: Record<Tier, TierConfig>;
  stageEffort: Partial<Record<Stage, string>>;
  size: { bugXsMax: number; techSMax: number; lMin: number };
  /** fix attempts after failing lint/test */
  checkRetries: number;
  /** pin an agent/skills or change keywords per role (role of selfreview is "review") */
  roles: Record<string, RoleConfig>;
};

export const DEFAULT_CONFIG: Config = {
  backend: "",
  tiers: {
    xs: { stages: ["start", "work", "check", "handoff", "pr"], effort: "low", model: {} },
    s: { stages: ["start", "work", "check", "handoff", "pr"], effort: "low", model: {} },
    m: {
      stages: ["start", "plan", "implement", "check", "selfreview", "docs", "handoff", "pr"],
      effort: "medium",
      model: {},
    },
    l: {
      stages: [
        "start",
        "refine",
        "plan",
        "implement",
        "check",
        "selfreview",
        "docs",
        "handoff",
        "pr",
      ],
      effort: "medium",
      model: {},
    },
  },
  stageEffort: { plan: "high", selfreview: "high" },
  size: { bugXsMax: 800, techSMax: 1500, lMin: 3500 },
  checkRetries: 2,
  roles: {},
};

export const DEFAULT_PRACTICES = `- No inline code comments unless a line truly needs clarification. Clean, simple, readable code.
- Smallest change that fully solves the task. No unrelated refactors.
- Test first when behavior is testable. Run the narrowest check that can fail.
- Document decisions persistently in repo docs when behavior or architecture changes.
- Never mention scratch/plan item names from .tmp (e.g. W02, R4) in repo docs or code.
- ASCII only in text output. Concise answers. No praise, no filler.
- Scratch files only in the artifact dir inside .tmp/. Never stage, commit or push.
- On merge conflicts prefer the changes from the base branch.
- PR text: short and simple, follow .github/pull_request_template.md if the repo has one.
- Report results in simple language. Explain findings plainly.
- Draft issues and PR text locally; never post them without explicit instruction.`;

const CONFIG_TEMPLATE = `# dev config. Lookup: <repo>/.dev/dev.yaml > ~/.config/dev/dev.yaml > built-in defaults.
# Only set what you want to change; everything else keeps its default.

# backend: claude            # copilot or claude; default: first CLI found

# Models: none set by default = the agent CLI's own default (claude: ~/.claude/settings.json).
# tiers:
#   xs: { model: { copilot: claude-haiku-4.5, claude: haiku } }
#   m:  { effort: medium, stages: [start, plan, implement, check, selfreview, docs, handoff, pr] }

# stageEffort: { plan: high, selfreview: high }
# size: { bugXsMax: 800, techSMax: 1500, lMin: 3500 }   # body length thresholds
# checkRetries: 2

# Pin an agent/skills to a role (agent = file name before .agent.md, skill = folder name):
# roles:
#   plan: { agent: planning, skills: [planning], keywords: [plan] }
`;

export function devHome(): string {
  return process.env.DEV_HOME ?? join(homedir(), ".config", "dev");
}

/** Path of a config file: <repo>/.dev/<rel> first, then ~/.config/dev/<rel>. */
export function lookup(rel: string, repo: string | undefined, home = devHome()) {
  for (const base of [repo && join(repo, ".dev"), home]) {
    if (base && existsSync(join(base, rel))) return join(base, rel);
  }
  return undefined;
}

export function loadConfig(repo: string | undefined, home = devHome()): Config {
  let config: Config = structuredClone(DEFAULT_CONFIG);
  for (const file of [join(home, "dev.yaml"), repo && join(repo, ".dev", "dev.yaml")]) {
    if (!file || !existsSync(file)) continue;
    const data: unknown = parse(readFileSync(file, "utf8"));
    if (data === null || data === undefined) continue;
    if (!isObject(data)) throw new DevError(`${file}: expected a YAML mapping`);
    config = merge(config, data) as Config;
    validate(config, file);
  }
  return config;
}

/** Deep merge: objects merge key by key, everything else (arrays included) replaces. */
export function merge(base: unknown, override: unknown): unknown {
  if (override === null || override === undefined) return base;
  if (!isObject(base) || !isObject(override)) return override;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) out[key] = merge(base[key], value);
  return out;
}

function validate(config: Config, file: string): void {
  for (const tier of Object.keys(config.tiers)) {
    if (!(TIERS as readonly string[]).includes(tier)) {
      throw new DevError(`${file}: unknown tier '${tier}' (tiers: ${TIERS.join(" ")})`);
    }
    const { stages, model } = config.tiers[tier as Tier];
    if (!isStringList(stages)) throw new DevError(`${file}: tiers.${tier}.stages must be a list`);
    if (!isObject(model) || !Object.values(model).every((m) => typeof m === "string")) {
      throw new DevError(
        `${file}: tiers.${tier}.model must map backend to model, e.g. { claude: haiku }`,
      );
    }
    for (const stage of stages) {
      if (!(STAGES as readonly string[]).includes(stage)) {
        throw new DevError(`${file}: unknown stage '${stage}' in tier ${tier}`);
      }
    }
  }
  for (const [role, pin] of Object.entries(config.roles)) {
    const lists = isObject(pin) ? [pin.keywords, pin.skills].filter((v) => v !== undefined) : [];
    if (!isObject(pin) || lists.some((v) => !isStringList(v))) {
      throw new DevError(`${file}: roles.${role}: keywords and skills must be lists, e.g. [plan]`);
    }
  }
  const numbers = { ...config.size, checkRetries: config.checkRetries };
  for (const [key, value] of Object.entries(numbers)) {
    if (typeof value !== "number") throw new DevError(`${file}: ${key} must be a number`);
  }
}

function isStringList(value: unknown): boolean {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Standing rules for the AI: practices.md (or default) + practices.<stage>.md + --practices file. */
export function practices(repo: string | undefined, stage?: string, extraFile?: string): string {
  const read = (file: string) => readFileSync(file, "utf8").replace(/\n+$/, "");
  const base = lookup("practices.md", repo);
  const parts = [base ? read(base) : DEFAULT_PRACTICES];
  const forStage = stage && lookup(`practices.${stage}.md`, repo);
  if (forStage) parts.push(read(forStage));
  if (extraFile && existsSync(extraFile)) parts.push(read(extraFile));
  return parts.join("\n");
}

/** `dev init`: writes editable defaults, never overwrites. */
export function initHome(home = devHome()): void {
  mkdirSync(join(home, "prompts"), { recursive: true });
  mkdirSync(join(home, "cache"), { recursive: true });
  const files = { "practices.md": DEFAULT_PRACTICES + "\n", "dev.yaml": CONFIG_TEMPLATE };
  for (const [name, content] of Object.entries(files)) {
    if (existsSync(join(home, name))) continue;
    writeFileSync(join(home, name), content);
    say(`created ${name}`);
  }
  say(`config in ${home} (existing files untouched)`);
  say(`prompts are built in; to override one, put prompts/<stage>.md in ${home} or <repo>/.dev/`);
}
