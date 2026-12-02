import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { appendRunLog, formatStats, readRunLog, type LogRow } from "../src/log.js";

const row: LogRow = {
  issue: "12",
  tier: "s",
  stage: "work",
  model: "sonnet",
  secs: 30,
  rc: 0,
  cost: "0.40",
  tokens: "",
  autoTier: "s",
  forced: false,
  check: "",
  retries: 0,
  recipes: "",
  run: "dev-12-1201",
  repo: "/r",
  backend: "claude",
  unit: "usd",
};

test("rows keep the old 16 columns and append backend and unit", () => {
  const home = mkdtempSync(join(tmpdir(), "dev-log-"));
  appendRunLog(home, row, new Date(2026, 11, 2, 9, 5, 7));
  const fields = readFileSync(join(home, "runs.log"), "utf8").trim().split("\t");
  expect(fields).toHaveLength(18);
  expect(fields[0]).toBe("2026-12-02T09:05:07");
  expect(fields.slice(15)).toEqual(["/r", "claude", "usd"]);
  expect(fields[8]).toBe("-");
});

test("stats group by backend and unit; old rows count as copilot credits", () => {
  const home = mkdtempSync(join(tmpdir(), "dev-log-"));
  appendRunLog(home, row);
  appendRunLog(home, { ...row, cost: "0.60" });
  appendRunLog(home, { ...row, backend: "", unit: "", cost: "2" });
  appendRunLog(home, { ...row, stage: "_run", check: "green" });
  const stats = formatStats(readRunLog(home));
  expect(stats).toContain("  claude s       calls=2 secs=60 usd=1.00");
  expect(stats).toContain("  copilot s      calls=1 secs=30 credits=2.00");
  expect(stats).toContain("  s green = 1");
});
