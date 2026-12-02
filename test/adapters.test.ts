import { describe, expect, test } from "vitest";
import { GIT_WRITE_VERBS, type StageRequest } from "../src/adapters/adapter.js";
import { claude } from "../src/adapters/claude.js";
import { copilot } from "../src/adapters/copilot.js";

const request: StageRequest = {
  prompt: "do the task",
  repo: "/repo",
  extraDirs: ["/repo/.tmp/issue-1", "/home/.config/dev/cache/repo"],
  agent: { id: "planning", body: "You plan." },
  model: "m1",
  effort: "high",
  session: { id: "s-1", isNew: true },
  interactive: false,
  transcriptFile: "/repo/.tmp/issue-1/plan.session.md",
};
const capture = { prompt: "digest", repo: "/repo", usageFile: "/tmp/u.json" };

describe("safety: every git write verb is denied", () => {
  test.each(GIT_WRITE_VERBS)("git %s", (verb) => {
    for (const interactive of [false, true]) {
      expect(copilot.stageCommand({ ...request, interactive }).args).toContain(
        `--deny-tool=shell(git ${verb})`,
      );
      const claudeArgs = claude.stageCommand({ ...request, interactive }).args.join(" ");
      expect(claudeArgs).toContain(`Bash(git ${verb}:*)`);
    }
    expect(copilot.captureCommand(capture).args).toContain(`--deny-tool=shell(git ${verb})`);
    expect(copilot.resumeCommand("s-1", "/repo").args).toContain(`--deny-tool=shell(git ${verb})`);
    expect(claude.resumeCommand("u-1", "/repo").args.join(" ")).toContain(`Bash(git ${verb}:*)`);
    expect(claude.captureCommand(capture).args.join(" ")).toContain(`Bash(git ${verb}:*)`);
  });

  // copilot finds the subcommand behind -C, so its plain rule above covers this form
  test.each(GIT_WRITE_VERBS)("git -C <dir> %s (claude needs its own rule)", (verb) => {
    const rule = `Bash(git -C * ${verb}*)`;
    for (const interactive of [false, true]) {
      expect(claude.stageCommand({ ...request, interactive }).args.join(" ")).toContain(rule);
    }
    expect(claude.captureCommand(capture).args.join(" ")).toContain(rule);
    expect(claude.resumeCommand("u-1", "/repo").args.join(" ")).toContain(rule);
  });

  test("capture calls cannot edit files", () => {
    expect(copilot.captureCommand(capture).args).toContain("--deny-tool=write");
    expect(claude.captureCommand(capture).args.join(" ")).toMatch(/Edit,Write,NotebookEdit/);
  });
});

describe("copilot", () => {
  test("headless stage command", () => {
    expect(copilot.stageCommand(request)).toMatchSnapshot();
  });

  test("resumed interactive stage", () => {
    const args = copilot.stageCommand({
      ...request,
      interactive: true,
      session: { id: "s-1", isNew: false },
    }).args;
    expect(args.slice(-4)).toEqual(["--resume", "s-1", "-i", "do the task"]);
    expect(args).not.toContain("--allow-all-tools");
  });

  test("usage: session total from the stats footer, call cost from the usage file", () => {
    const out = "done\nAI Credits 3.25 (session)\nTokens 12k in, 3k out\n";
    expect(copilot.parseUsage(out)).toEqual({
      cost: 3.25,
      unit: "credits",
      tokens: "12k in, 3k out",
      sessionTotal: true,
    });
    expect(copilot.parseUsage("", '{"usage":{"aiCredits":0.5}}')).toEqual({
      cost: 0.5,
      unit: "credits",
      sessionTotal: false,
    });
    expect(copilot.parseUsage("no stats").cost).toBeUndefined();
  });
});

describe("claude", () => {
  test("headless stage command, agent inlined, prompt last", () => {
    const cmd = claude.stageCommand(request);
    expect({ ...cmd, args: cmd.args.slice(0, -1) }).toMatchSnapshot();
    expect(cmd.args.at(-2)).toBe("--");
    expect(cmd.args.at(-1)).toMatch(
      /^Act as the agent "planning"[\s\S]*You plan\.[\s\S]*do the task$/,
    );
  });

  test("interactive stage asks for permissions and resumes the session", () => {
    const args = claude.stageCommand({
      ...request,
      interactive: true,
      agent: undefined,
      session: { id: "u-1", isNew: false },
    }).args;
    expect(args).not.toContain("-p");
    expect(args).not.toContain("bypassPermissions");
    expect(args.slice(-4)).toEqual(["--resume", "u-1", "--", "do the task"]);
  });

  test("new sessions get a UUID", () => {
    expect(claude.newSessionId("ignored")).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("renders stream events and reads usage from the result event", () => {
    const text = JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: "hello" }] },
    });
    const tool = JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] },
    });
    const result = JSON.stringify({
      type: "result",
      result: "ok",
      total_cost_usd: 0.12,
      usage: { input_tokens: 10, output_tokens: 5 },
    });
    expect(claude.renderLine?.(text)).toBe("hello");
    expect(claude.renderLine?.(tool)).toBe('> Bash {"command":"ls"}');
    expect(claude.renderLine?.(JSON.stringify({ type: "system" }))).toBeUndefined();
    expect(claude.renderLine?.("plain error")).toBe("plain error");
    expect(claude.parseUsage([text, result].join("\n"))).toEqual({
      cost: 0.12,
      unit: "usd",
      tokens: "in=10 out=5",
      sessionTotal: false,
    });
    expect(claude.captureText(result)).toBe("ok");
  });
});
