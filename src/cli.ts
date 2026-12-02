#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { adapters, pickAdapter } from "./adapters/index.js";
import { cacheCommand, type CacheTarget } from "./cache.js";
import { devHome, initHome, loadConfig, lookup, practices, type Stage } from "./config.js";
import { capture, commandExists, openProject } from "./git.js";
import { DevError, formatStats, readRunLog, say } from "./log.js";
import { cacheRun, runPipeline, runReview } from "./pipeline.js";
import { TEMPLATES } from "./prompts.js";
import { inventory, scanAssets } from "./roles.js";
import type { RunOptions } from "./run.js";

const USAGE = `dev - semi-automatic dev pipeline for the git repo you are in (local-only, never pushes)

  dev <issue|"task text"> [options]   run the pipeline
  dev review <pr> [--timebox <min>]   review a PR (read-only)
  dev status <issue>                  show state + artifacts
  dev init                            seed ~/.config/dev (never overwrites)
  dev practices [stage]               print effective standing rules
  dev inventory                       agents/skills found and the role each fills
  dev cache build|refresh|status|show|clear [repo|ctx|<pkg>|--all]
  dev stats                           time/cost per backend, tier and stage
  dev doctor                          check tools, repo, config

Options:
  --backend ${adapters.map((a) => a.name).join("|")}   agent CLI to drive (default: config, else first found)
  --size auto|xs|s|m|l   tier (default auto)    --from/--to/--only <stage>   --auto  --auto-plan
  --interactive          run AI stages interactively   --model <m>   --effort <level>
  --plan <file> --step <id>   use a local plan file   --branch <name> (skip branch prompt)   --note "<text>"
  --practices <file>     extra rules for this run   --build   --dry-run   --ctx <dir>
  --repo <path>          use this repo instead of the current directory

Repo overrides live in <repo>/.dev/ (practices, prompts, dev.yaml).

Stages: start refine plan implement work check selfreview docs handoff pr release`;

const OPTIONS = {
  backend: { type: "string" },
  size: { type: "string", default: "auto" },
  from: { type: "string" },
  to: { type: "string" },
  only: { type: "string" },
  auto: { type: "boolean", default: false },
  "auto-plan": { type: "boolean", default: false },
  interactive: { type: "boolean", default: false },
  model: { type: "string" },
  effort: { type: "string" },
  plan: { type: "string" },
  step: { type: "string" },
  branch: { type: "string" },
  note: { type: "string" },
  practices: { type: "string" },
  ctx: { type: "string", default: ".tmp" },
  build: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  repo: { type: "string" },
  timebox: { type: "string" },
  help: { type: "boolean", short: "h", default: false },
} as const;

async function main(argv: string[]): Promise<number> {
  const { values: v, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true,
  });
  const [command = "help", arg1, arg2] = positionals;
  if (v.help || command === "help") return print(USAGE);
  const cwd = v.repo ? resolve(v.repo) : process.cwd();
  const opts: RunOptions = {
    size: v.size,
    from: v.from as Stage | undefined,
    to: v.to as Stage | undefined,
    only: v.only as Stage | undefined,
    auto: v.auto,
    autoPlan: v["auto-plan"],
    interactive: v.interactive,
    backend: v.backend,
    model: v.model,
    effort: v.effort,
    plan: v.plan && resolve(v.plan),
    step: v.step,
    branch: v.branch,
    note: v.note,
    practicesFile: v.practices && resolve(v.practices),
    build: v.build,
    dry: v["dry-run"],
    ctx: v.ctx,
  };
  switch (command) {
    case "init":
      initHome();
      return 0;
    case "practices":
      return print(practices(openProject(cwd).repo, arg1));
    case "inventory": {
      const repo = openProject(cwd).repo;
      return print(inventory(scanAssets(repo), loadConfig(repo).roles).join("\n"));
    }
    case "cache":
      cacheCommand(cacheTarget(opts, cwd), () => cacheRun(opts, cwd), arg1, arg2);
      return 0;
    case "stats":
      return print(formatStats(readRunLog(devHome())).join("\n"));
    case "status":
      return status(required(arg1, "dev status <issue>"), cwd);
    case "doctor":
      return doctor(opts, cwd);
    case "review":
      return runReview(required(arg1, "dev review <pr>"), opts, v.timebox, cwd);
    default:
      return runPipeline(command, opts, cwd);
  }
}

function cacheTarget(opts: RunOptions, cwd: string): CacheTarget {
  return { home: devHome(), repo: openProject(cwd).repo, ctx: opts.ctx };
}

function print(text: string): number {
  console.log(text);
  return 0;
}

function required(value: string | undefined, usage: string): string {
  if (!value) throw new DevError(`usage: ${usage}`);
  return value;
}

function status(issue: string, cwd: string): number {
  const repo = openProject(cwd).repo;
  const id = issue.replace(/^#/, "");
  const dir = join(repo, ".tmp", `issue-${id}`);
  if (!existsSync(dir)) throw new DevError(`no artifacts at ${dir}`);
  const state = existsSync(join(dir, "state"))
    ? readFileSync(join(dir, "state"), "utf8").trim()
    : "none";
  say(`dir: ${dir} | last stage: ${state}`);
  for (const file of readdirSync(dir).filter((f) => !/prompt|session|\.out$/.test(f)))
    console.log(`  ${file}`);
  const rows = readRunLog(devHome()).filter(
    (r) => r.issue === id && (r.repo === "-" || r.repo === repo),
  );
  for (const r of rows.slice(-5))
    console.log(
      `  ${r.time} ${r.backend} ${r.tier} ${r.stage} rc=${r.rc} cost=${r.cost} ${r.unit}`,
    );
  return 0;
}

function doctor(opts: RunOptions, cwd: string): number {
  const project = openProject(cwd);
  const tools = [...adapters.map((a) => a.binary), "gh", "git", "pnpm"];
  for (const tool of tools) say(`${commandExists(tool) ? "ok  " : "MISS"} ${tool}`);
  const config = loadConfig(project.repo);
  try {
    say(`ok   backend ${pickAdapter(opts.backend ?? (config.backend || undefined)).name}`);
  } catch (e) {
    say(`MISS backend: ${(e as Error).message}`);
  }
  say(`ok   repo ${project.repo} (remote ${project.slug || "none"}, base ${project.baseRef})`);
  const ghAuth =
    commandExists("gh") &&
    capture({ bin: "gh", args: ["auth", "status"], cwd: project.repo }).code === 0;
  say(ghAuth ? "ok   gh auth" : "WARN gh not authenticated (tier auto = m)");
  const home = devHome();
  const hasConfig = ["practices.md", "dev.yaml"].some((f) => existsSync(join(home, f)));
  say(
    hasConfig
      ? `ok   config ${home}`
      : `info no config files in ${home}; using built-in defaults (optional: dev init)`,
  );
  console.log(inventory(scanAssets(project.repo), config.roles).join("\n"));
  for (const name of Object.keys(TEMPLATES)) {
    const override = lookup(`prompts/${name}.md`, project.repo);
    if (override)
      say(`NOTE ${override} overrides the built-in prompt (may be stale; delete it to reset)`);
  }
  cacheCommand(cacheTarget(opts, cwd), () => cacheRun(opts, cwd), "status");
  return 0;
}

/** Expected failures: our own DevError and bad command-line options from parseArgs. */
function isUserError(e: unknown): e is Error {
  const code = (e as { code?: unknown }).code;
  return e instanceof DevError || (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS"));
}

// exitCode instead of process.exit(), so piped output is flushed before node ends
main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (e: unknown) => {
    if (!isUserError(e)) throw e;
    console.error(`[dev] ERROR: ${e.message}`);
    process.exitCode = e instanceof DevError ? e.exitCode : 1;
  },
);
