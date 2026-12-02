import type { AgentAdapter, Usage } from "./adapters/adapter.js";
import type { Config, Stage, Tier } from "./config.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOk, type Project } from "./git.js";
import { appendRunLog, warn } from "./log.js";

// The state of one `dev` run, passed explicitly to every stage.

export type Issue = {
  /** issue number, "t<hash>" for a free-text task, or "pr-<n>" for a review */
  id: string;
  kind: "issue" | "task";
  title: string;
  labels: string[];
  body: string;
};

export type RunOptions = {
  size: string;
  from?: Stage;
  to?: Stage;
  only?: Stage;
  auto: boolean;
  autoPlan: boolean;
  interactive: boolean;
  backend?: string;
  model?: string;
  effort?: string;
  plan?: string;
  step?: string;
  branch?: string;
  note?: string;
  practicesFile?: string;
  build: boolean;
  dry: boolean;
  ctx: string;
};

export type Run = {
  project: Project;
  config: Config;
  adapter: AgentAdapter;
  home: string;
  /** e.g. dev-123-12021430; also the base of session names */
  id: string;
  /** artifact dir: <repo>/.tmp/issue-<id> */
  dir: string;
  /** review and cache are not pipeline tiers: dev review / dev cache */
  tier: Tier | "review" | "cache";
  autoTier?: Tier;
  forced: boolean;
  issue: Issue;
  opts: RunOptions;
  model: string;
  effort: string;
  /** template variables shared by all prompts of the run */
  vars: Record<string, string>;
  /** calls per file name (plan, fix1, ...): a repeated name gets -2, -3 so nothing is overwritten */
  calls: Map<string, number>;
  /** every AI stage call, in order, with the session it used */
  sessions: { stage: string; id: string }[];
  /** last reported running total per session, for tools that report session totals */
  sessionCosts: Map<string, number>;
  check: "green" | "red" | "skipped" | "";
  retries: number;
};

/** Lower-case words of the labels and the start of the title ("[Bug] ...", "Fix: ..."). */
export function kindWords(issue: Issue): string[] {
  const text = `${issue.labels.join(" ")} ${issue.title.slice(0, 16)}`.toLowerCase();
  return text.split(/[^a-z0-9]+/).filter(Boolean);
}

/** One runs.log row for an AI call (or the "_run" summary row). */
export function logCall(run: Run, stage: string, secs: number, rc: number, usage?: Usage): void {
  let cost = usage?.cost;
  if (usage?.sessionTotal && cost !== undefined) {
    const session = run.sessions.at(-1)?.id ?? "";
    const previous = run.sessionCosts.get(session) ?? 0;
    run.sessionCosts.set(session, cost);
    cost = cost >= previous ? cost - previous : cost;
  }
  appendRunLog(run.home, {
    issue: run.issue.id,
    tier: run.tier,
    stage,
    model: run.model,
    secs,
    rc,
    cost: cost === undefined ? "" : cost.toFixed(2),
    tokens: usage?.tokens ?? "",
    autoTier: run.autoTier ?? "",
    forced: run.forced,
    check: run.check,
    retries: run.retries,
    recipes: "",
    run: run.id,
    repo: run.project.repo,
    backend: run.adapter.name,
    unit: usage?.unit ?? "",
  });
}

/** The parent of a stacked branch, kept in the run dir so later runs (--from ...) diff against it. */
export function saveBase(run: Run, ref: string): void {
  run.project.baseRef = ref;
  writeFileSync(join(run.dir, "base"), ref + "\n");
}

/** Uses the saved parent branch of an earlier start, if it still exists. */
export function loadBase(run: Run): void {
  const file = join(run.dir, "base");
  if (!existsSync(file)) return;
  const ref = readFileSync(file, "utf8").trim();
  if (gitOk(run.project.repo, "rev-parse", "--verify", "-q", ref)) run.project.baseRef = ref;
  else warn(`saved base ${ref} no longer exists; using ${run.project.baseRef}`);
}
