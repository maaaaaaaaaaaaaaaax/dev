import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { aiStage } from "./ai.js";
import type { AgentAdapter } from "./adapters/adapter.js";
import { pickAdapter } from "./adapters/index.js";
import { claimCache, prepareCache } from "./cache.js";
import {
  devHome,
  loadConfig,
  STAGES,
  TIERS,
  type Config,
  type Stage,
  type Tier,
} from "./config.js";
import { fetchIssue, openProject, type Project } from "./git.js";
import { DevError, say, warn } from "./log.js";
import { kindWords, loadBase, logCall, type Issue, type Run, type RunOptions } from "./run.js";
import { checkStage, gate, handoffStage, implementStage, prStage, startStage } from "./stages.js";

// ---------- tier and stages ----------

/** Picks the tier from labels, title and body length. */
export function classify(
  issue: Issue,
  size: Config["size"],
  hasPlan: boolean,
): { tier: Tier; reason: string } {
  const words = kindWords(issue);
  const has = (...names: string[]) => words.some((w) => names.includes(w));
  const len = issue.body.length;
  if (hasPlan) return { tier: "l", reason: "local plan given" };
  if (issue.kind === "task") {
    return {
      tier: len <= 300 ? "xs" : "s",
      reason: `free text task, ${len} chars (use --size to change)`,
    };
  }
  if (has("bug", "fix", "bugfix", "defect")) {
    return { tier: len <= size.bugXsMax ? "xs" : "s", reason: `bug label, body ${len} chars` };
  }
  if (has("feature", "epic") || len >= size.lMin) {
    return { tier: "l", reason: `feature label or long body (${len})` };
  }
  if (has("tech", "chore", "task", "refactor")) {
    return { tier: len <= size.techSMax ? "s" : "m", reason: `tech label, body ${len} chars` };
  }
  return { tier: "m", reason: "default" };
}

/** The tier's stages in pipeline order; --only runs one stage, --from adds its start stage. */
export function selectStages(tierStages: Stage[], from?: Stage, only?: Stage): Stage[] {
  const wanted = only ? [only] : from ? [...tierStages, from] : tierStages;
  return STAGES.filter((s) => wanted.includes(s));
}

// ---------- running ----------

async function runStage(run: Run, stage: Stage): Promise<number> {
  switch (stage) {
    case "start":
      return startStage(run);
    case "check":
      return checkStage(run);
    case "handoff":
      return handoffStage(run);
    case "pr":
      return prStage(run);
    case "implement":
      return implementStage(run);
    case "plan": {
      if (run.opts.plan) {
        say(`plan: using local plan ${run.opts.plan}`);
        return 0;
      }
      const rc = await aiStage(run, "plan");
      if (rc === 0 && !run.opts.dry && !existsSync(join(run.dir, "plan.md"))) {
        warn(`plan stage wrote no ${join(run.dir, "plan.md")}`);
        return 1;
      }
      return rc;
    }
    default: {
      run.vars.plan_src = "";
      run.vars.step_rule = "";
      const rc = await aiStage(run, stage);
      return stage === "selfreview" && rc === 0 && !run.opts.dry ? doneWhenCheck(run) : rc;
    }
  }
}

/** Ids of the plan's "## Done when" list: lines like "- D1: text". */
export function doneWhen(plan: string): string[] {
  const section = /^## Done when:?[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/im.exec(plan)?.[1] ?? "";
  return [...section.matchAll(/^- (D\d+): \S/gm)].map((m) => m[1] ?? "");
}

/**
 * Done-when ids the review leaves unmarked. Marked is "- [x] D1: evidence"
 * or "- [ ] D1: ... not done: reason".
 */
export function unmarked(plan: string, review: string): string[] {
  const marked = (id: string) =>
    new RegExp(`^- (\\[[xX]\\] ${id}: \\S|\\[ \\] ${id}: .*not done: \\S)`, "m").test(review);
  return doneWhen(plan).filter((id) => !marked(id));
}

/** After selfreview on m/l: 1 when review.md leaves a "Done when" line of the plan unmarked. */
export function doneWhenCheck(run: Run): number {
  if (!["m", "l"].includes(run.tier)) return 0;
  const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
  const plan = read(run.opts.plan ?? join(run.dir, "plan.md"));
  if (doneWhen(plan).length === 0) {
    say('selfreview: the plan has no "Done when" lines; nothing to tick');
    return 0;
  }
  const open = unmarked(plan, read(join(run.dir, "review.md")));
  if (open.length === 0) return 0;
  warn(
    `${join(run.dir, "review.md")} leaves "Done when" unmarked: ${open.join(", ")}; each line needs "- [x] <id>: <evidence>" or "- [ ] <id>: ... not done: <reason>"`,
  );
  return 1;
}

const GATED: Stage[] = ["refine", "plan", "work", "selfreview", "docs", "release", "implement"];

/** Runs the stages in order with gates between them. 0 = done, 2 = you quit, else failed. */
async function runStages(run: Run, stages: Stage[]): Promise<number> {
  const startAt = run.opts.from ? stages.indexOf(run.opts.from) : 0;
  for (const stage of stages.slice(Math.max(startAt, 0))) {
    say(`== stage: ${stage} ==`);
    for (;;) {
      const rc = await runStage(run, stage).catch((e: unknown) => {
        if (!(e instanceof DevError)) throw e;
        console.error(`[dev] ERROR: ${e.message}`);
        return 1;
      });
      if (rc === 2) return 2;
      if (rc !== 0) {
        warn(`stage ${stage} failed (rc=${rc})`);
        if (run.opts.auto) return rc;
        const choice = await gate(run, `${stage} (FAILED)`);
        if (choice === "rerun") continue;
        if (choice === "quit") return 2;
        break;
      }
      // tier l gates each plan step inside implement
      const gated = GATED.includes(stage) && !(stage === "implement" && run.tier === "l");
      const choice = gated ? await gate(run, stage) : "continue";
      if (choice === "rerun") continue;
      if (choice === "quit") return 2;
      break;
    }
    writeFileSync(join(run.dir, "state"), stage + "\n");
    if (stage === run.opts.to) break;
  }
  return 0;
}

// ---------- setup ----------

type Setup = { project: Project; config: Config; adapter: AgentAdapter; home: string };

function setup(opts: RunOptions, cwd: string): Setup {
  const project = openProject(cwd);
  const config = loadConfig(project.repo);
  const adapter = pickAdapter(opts.backend ?? (config.backend || undefined));
  const home = devHome();
  claimCache(home, project.repo);
  return { project, config, adapter, home };
}

function timestamp(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return [d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]
    .map(pad)
    .join("");
}

export function newRun(
  s: Setup,
  opts: RunOptions,
  issue: Issue,
  dir: string,
  tier: Run["tier"],
): Run {
  mkdirSync(dir, { recursive: true });
  return {
    ...s,
    id: `dev-${issue.id}-${timestamp()}`,
    dir,
    tier,
    forced: false,
    issue,
    opts,
    model: "",
    effort: "",
    vars: { repo: s.project.repo, tier, dir, issue: issue.id, timebox: "", pr: "", fail_tail: "" },
    calls: new Map(),
    sessions: [],
    sessionCosts: new Map(),
    check: "",
    retries: 0,
  };
}

/** A run for commands that only need the cache (dev cache ...). */
export function cacheRun(opts: RunOptions, cwd: string): Run {
  const s = setup(opts, cwd);
  const issue: Issue = { id: "cache", kind: "task", title: "", labels: [], body: "" };
  return newRun(s, opts, issue, join(s.project.repo, ".tmp"), "cache");
}

function readIssue(target: string, project: Project): Issue {
  const number = target.replace(/^#/, "");
  if (/^\d+$/.test(number)) {
    const data = fetchIssue(project, number);
    return { id: number, kind: "issue", title: "", labels: [], body: "", ...data };
  }
  const id =
    "t" +
    createHash("sha1")
      .update(target + "\n")
      .digest("hex")
      .slice(0, 6);
  return { id, kind: "task", title: target.slice(0, 80), labels: [], body: target };
}

/** `dev <issue|"task">`: the whole pipeline. */
export async function runPipeline(target: string, opts: RunOptions, cwd: string): Promise<number> {
  for (const stage of [opts.only, opts.from, opts.to]) {
    if (stage && !STAGES.includes(stage)) {
      throw new DevError(`unknown stage '${stage}' (stages: ${STAGES.join(" ")})`);
    }
  }
  const s = setup(opts, cwd);
  const issue = readIssue(target, s.project);
  const auto = classify(issue, s.config.size, Boolean(opts.plan));
  const run = newRun(s, opts, issue, join(s.project.repo, ".tmp", `issue-${issue.id}`), auto.tier);
  run.autoTier = auto.tier;
  loadBase(run);
  if (opts.size === "auto") {
    say(`tier=${auto.tier} (${auto.reason}, labels: ${issue.labels.join(",") || "none"})`);
  } else {
    if (!TIERS.includes(opts.size as Tier)) throw new DevError(`bad size ${opts.size}`);
    run.tier = opts.size as Tier;
    run.forced = true;
    say(`tier=${run.tier} (forced; auto would pick ${auto.tier})`);
  }
  const tier = s.config.tiers[run.tier as Tier];
  run.model = opts.model ?? tier.model[s.adapter.name] ?? "";
  run.effort = opts.effort ?? tier.effort;
  run.vars.tier = run.tier;
  run.vars.what =
    issue.kind === "task"
      ? `task: ${target}`
      : `issue ${issue.id}${issue.title ? ` - ${issue.title}` : ""}`;
  run.vars.digest_rule = ["m", "l"].includes(run.tier)
    ? `At the end update ${run.dir}/digest.md (max 40 lines: decisions, files touched, open items) so later stages need no re-reading.`
    : "";
  const stages = selectStages(tier.stages, opts.from, opts.only);
  if (opts.only) opts.from = opts.to = opts.only;
  const range = `${opts.from ? ` (from ${opts.from})` : ""}${opts.to ? ` (to ${opts.to})` : ""}`;
  say(`run ${run.id} | backend ${s.adapter.name} | stages: ${stages.join(" ")}${range}`);

  const rc = await runStages(run, stages);
  if (!opts.dry) logCall(run, "_run", 0, rc);
  if (rc === 0) say(`done. artifacts: ${run.dir} (nothing committed or pushed)`);
  else if (rc === 2) say(`stopped by you. artifacts: ${run.dir} (resume with --from <stage>)`);
  else warn(`run failed (rc=${rc}). artifacts: ${run.dir}`);
  return rc;
}

/** `dev review <pr>`: a read-only review into .tmp/pr-<n>/review.md. */
export async function runReview(
  pr: string,
  opts: RunOptions,
  timebox: string | undefined,
  cwd: string,
): Promise<number> {
  const s = setup(opts, cwd);
  const issue: Issue = { id: `pr-${pr}`, kind: "issue", title: "", labels: [], body: "" };
  const run = newRun(s, opts, issue, join(s.project.repo, ".tmp", `pr-${pr}`), "review");
  run.id = `dev-pr${pr}-${timestamp()}`;
  run.model = opts.model ?? "";
  Object.assign(run.vars, {
    what: `review PR ${pr}`,
    pr,
    digest_rule: "",
    plan_src: "",
    step_rule: "",
    timebox: timebox ? `Timebox: about ${timebox} minutes; focus on blockers first.` : "",
  });
  prepareCache(run);
  return aiStage(run, "review");
}
