import { afterEach, describe, expect, test, vi } from "vitest";
import { sessionFor, shellLine } from "../src/ai.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { classify, selectStages } from "../src/pipeline.js";
import type { Issue, Run } from "../src/run.js";
import { checkSummary, commitMessage, gate, openSteps } from "../src/stages.js";

const issue = (over: Partial<Issue>): Issue => ({
  id: "7",
  kind: "issue",
  title: "",
  labels: [],
  body: "",
  ...over,
});
const size = DEFAULT_CONFIG.size;

describe("classify", () => {
  test.each([
    [{ kind: "task", body: "x".repeat(300) }, "xs"],
    [{ kind: "task", body: "x".repeat(301) }, "s"],
    [{ labels: ["bug"], body: "x".repeat(800) }, "xs"],
    [{ title: "Fix: crash", body: "x".repeat(801) }, "s"],
    [{ labels: ["feature"] }, "l"],
    [{ body: "x".repeat(3500) }, "l"],
    [{ labels: ["chore"], body: "x".repeat(1500) }, "s"],
    [{ labels: ["refactor"], body: "x".repeat(1501) }, "m"],
    [{}, "m"],
  ] as [Partial<Issue>, string][])("%o -> %s", (over, tier) => {
    expect(classify(issue(over), size, false).tier).toBe(tier);
  });

  test("a local plan means tier l", () => {
    expect(classify(issue({ labels: ["bug"] }), size, true).tier).toBe("l");
  });
});

describe("selectStages", () => {
  const m = DEFAULT_CONFIG.tiers.m.stages;
  test("keeps pipeline order, --from adds its stage, --only runs one", () => {
    expect(selectStages(m)).toEqual(m);
    expect(selectStages(m, "refine")).toEqual(["start", "refine", ...m.slice(1)]);
    expect(selectStages(m, undefined, "docs")).toEqual(["docs"]);
  });
});

test("openSteps reads unchecked plan steps", () => {
  const plan = "## Steps\n- [ ] S1: parse\n- [x] S2: done\n- [ ] S3 tests\n";
  expect(openSteps(plan)).toEqual(["S1", "S3"]);
});

describe("gate without a TTY", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const run = (opts: Partial<Run["opts"]> = {}) => {
    const result = { issue: issue({}) } as Run;
    result.opts = {
      size: "m",
      auto: false,
      autoPlan: false,
      interactive: false,
      build: false,
      dry: false,
      ctx: "",
      ...opts,
    };
    result.sessions = [];
    result.dir = "/tmp";
    return result;
  };

  test.each([
    ["work", "--auto"],
    ["plan", "--auto-plan"],
  ])("quits at %s and names %s", async (label, flag) => {
    vi.stubGlobal("process", { stdin: { isTTY: false } });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await expect(gate(run(), label)).resolves.toBe("quit");
    expect(log).toHaveBeenCalledWith(expect.stringContaining(flag));
  });

  test.each([
    ["work", { auto: true }],
    ["plan", { autoPlan: true }],
  ] as const)("allows %s to be bypassed explicitly", async (label, opts) => {
    vi.stubGlobal("process", { stdin: { isTTY: false } });
    await expect(gate(run(opts), label)).resolves.toBe("continue");
  });
});

test("commitMessage", () => {
  const run = (over: Partial<Issue>) => ({ issue: issue(over) }) as Run;
  expect(
    commitMessage(run({ title: "[Bug] Crash on save", labels: ["bug"] }), "packages/editor"),
  ).toBe("fix(editor): crash on save (#7)");
  expect(commitMessage(run({ kind: "task", id: "tabc", title: "Add docs" }), ".")).toBe(
    "feat: add docs",
  );
});

test("checkSummary marks failed scripts", () => {
  const log = "### packages/a lint\nok\n### packages/a test\n### FAILED packages/a test\n";
  expect(checkSummary(log)).toBe("packages/a lint, packages/a test (failed)");
});

test("shellLine quotes arguments and hides the prompt", () => {
  const cmd = { bin: "claude", args: ["--resume", "abc", "--", "long prompt"], cwd: "/my repo" };
  expect(shellLine(cmd, "long prompt")).toBe("cd '/my repo' && claude --resume abc -- <prompt>");
});

describe("sessionFor", () => {
  const shared = { stage: "plan", id: "dev-7-1" };
  const review = { stage: "selfreview", id: "dev-7-1-selfreview" };
  const run = (tier: Run["tier"], sessions: Run["sessions"]) =>
    ({ tier, id: "dev-7-1", sessions, adapter: { newSessionId: (base: string) => base } }) as Run;

  test.each(["xs", "s", "m"] as const)("%s: selfreview starts a new session", (tier) => {
    expect(sessionFor(run(tier, [shared]), "implement", "implement")).toEqual({
      id: "dev-7-1",
      isNew: false,
    });
    expect(sessionFor(run(tier, [shared]), "selfreview", "selfreview")).toEqual({
      id: "dev-7-1-selfreview",
      isNew: true,
    });
  });

  test("a selfreview rerun starts another session", () => {
    expect(sessionFor(run("m", [shared, review]), "selfreview", "selfreview-2")).toEqual({
      id: "dev-7-1-selfreview-2",
      isNew: true,
    });
  });

  test("later stages go back to the shared session, never into the review session", () => {
    expect(sessionFor(run("m", [shared, review]), "docs", "docs")).toEqual({
      id: "dev-7-1",
      isNew: false,
    });
    expect(sessionFor(run("m", [review]), "docs", "docs")).toEqual({ id: "dev-7-1", isNew: true });
  });

  test("l: every stage starts a new session", () => {
    expect(sessionFor(run("l", [shared]), "docs", "docs")).toEqual({
      id: "dev-7-1-docs",
      isNew: true,
    });
  });
});
