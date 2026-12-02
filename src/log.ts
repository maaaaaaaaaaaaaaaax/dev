import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

/** An expected failure: printed without a stack trace, exits with `exitCode`. */
export class DevError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}

export function say(message: string): void {
  console.log(`[dev] ${message}`);
}

export function warn(message: string): void {
  console.error(`[dev] WARN: ${message}`);
}

/** Asks a question on the terminal; undefined when input ends. */
export function ask(question: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(answer);
    });
    rl.on("SIGINT", () => rl.close());
    rl.on("close", () => answered || resolve(undefined));
  });
}

// ---------- runs.log ----------
// One tab-separated row per AI call. The first 16 columns match the old dev.zsh log,
// backend and unit are appended so old rows stay readable.

export type LogRow = {
  issue: string;
  tier: string;
  stage: string;
  model: string;
  secs: number;
  rc: number;
  cost: string;
  tokens: string;
  autoTier: string;
  forced: boolean;
  check: string;
  retries: number;
  recipes: string;
  run: string;
  repo: string;
  backend: string;
  unit: string;
};

const COLUMNS = [
  "time",
  "issue",
  "tier",
  "stage",
  "model",
  "secs",
  "rc",
  "cost",
  "tokens",
  "autoTier",
  "forced",
  "check",
  "retries",
  "recipes",
  "run",
  "repo",
  "backend",
  "unit",
] as const;

export function appendRunLog(home: string, row: LogRow, now = new Date()): void {
  mkdirSync(home, { recursive: true });
  const values: Record<(typeof COLUMNS)[number], string> = {
    ...row,
    model: row.model || "default",
    time: localTimestamp(now),
    secs: String(row.secs),
    rc: String(row.rc),
    forced: row.forced ? "1" : "0",
    retries: String(row.retries),
  };
  const line = COLUMNS.map((c) => values[c] || "-").join("\t");
  appendFileSync(join(home, "runs.log"), line + "\n");
}

export type LogEntry = Record<(typeof COLUMNS)[number], string>;

export function readRunLog(home: string): LogEntry[] {
  const file = join(home, "runs.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const fields = line.split("\t");
      return Object.fromEntries(COLUMNS.map((c, i) => [c, fields[i] ?? "-"])) as LogEntry;
    });
}

/** Lines for `dev stats`: sums per backend + tier, per stage, and whole-run results. */
export function formatStats(entries: LogEntry[]): string[] {
  const calls = entries.filter((e) => e.stage !== "_run");
  const out = ["per backend and tier (calls, seconds, cost):"];
  for (const [key, group] of groupBy(calls, (e) => `${backendOf(e)} ${e.tier}`)) {
    out.push(
      `  ${key.padEnd(14)} calls=${group.length} secs=${sum(group, "secs")} ${costText(group)}`,
    );
  }
  out.push("per stage:");
  for (const [key, group] of groupBy(calls, (e) => e.stage)) {
    out.push(
      `  ${key.padEnd(14)} runs=${group.length} secs=${sum(group, "secs")} ${costText(group)}`,
    );
  }
  out.push("whole runs by tier and check result:");
  const runs = entries.filter((e) => e.stage === "_run");
  for (const [key, group] of groupBy(runs, (e) => `${e.tier} ${e.check}`)) {
    out.push(`  ${key} = ${group.length}`);
  }
  return out;
}

// Rows without backend/unit were written by the old dev.zsh, which only drove Copilot.
function backendOf(e: LogEntry): string {
  return e.backend === "-" ? "copilot" : e.backend;
}

function unitOf(e: LogEntry): string {
  return e.unit === "-" ? "credits" : e.unit;
}

function costText(group: LogEntry[]): string {
  const totals = new Map<string, number>();
  for (const e of group) {
    if (e.cost === "-") continue;
    totals.set(unitOf(e), (totals.get(unitOf(e)) ?? 0) + Number(e.cost));
  }
  return [...totals].map(([unit, total]) => `${unit}=${total.toFixed(2)}`).join(" ");
}

function sum(group: LogEntry[], column: "secs"): number {
  return group.reduce((total, e) => total + (Number(e[column]) || 0), 0);
}

function groupBy<T>(items: T[], key: (item: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

function localTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}
