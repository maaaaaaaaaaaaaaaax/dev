import { randomUUID } from "node:crypto";
import { GIT_WRITE_VERBS, type AgentAdapter, type Usage } from "./adapter.js";

// Claude Code CLI. Sessions need a UUID. Options like --add-dir take several values,
// so the prompt always comes last after "--". Claude matches deny rules on the command text,
// so "git -C <dir> <verb>" needs its own rule per verb.

const denyGitWrites = GIT_WRITE_VERBS.flatMap((verb) => [
  `Bash(git ${verb}:*)`,
  `Bash(git -C * ${verb}*)`,
]);
const denyArg = `--disallowedTools=${denyGitWrites.join(",")}`;
const fileEditTools = ["Edit", "Write", "NotebookEdit"];

type StreamEvent = {
  type?: string;
  message?: { content?: { type: string; text?: string; name?: string; input?: unknown }[] };
  result?: string;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number };
};

export const claude: AgentAdapter = {
  name: "claude",
  binary: "claude",

  newSessionId: () => randomUUID(),

  stageCommand(req) {
    const args = req.interactive ? [] : ["-p", "--output-format", "stream-json", "--verbose"];
    if (!req.interactive) args.push("--permission-mode", "bypassPermissions");
    args.push(denyArg);
    for (const dir of req.extraDirs) args.push(`--add-dir=${dir}`);
    if (req.model) args.push("--model", req.model);
    if (req.effort) args.push("--effort", req.effort);
    args.push(req.session.isNew ? "--session-id" : "--resume", req.session.id);
    args.push("--", withAgent(req.prompt, req.agent));
    return { bin: "claude", args, cwd: req.repo };
  },

  captureCommand(req) {
    const args = ["-p", "--output-format", "json", "--no-session-persistence"];
    args.push("--permission-mode", "bypassPermissions");
    args.push(`--disallowedTools=${[...fileEditTools, ...denyGitWrites].join(",")}`);
    if (req.model) args.push("--model", req.model);
    args.push("--effort", "low", "--", req.prompt);
    return { bin: "claude", args, cwd: req.repo };
  },

  captureText: (stdout) => parse(stdout.trim())?.result ?? "",

  resumeCommand: (sessionId, repo) => ({
    bin: "claude",
    args: [denyArg, "--resume", sessionId],
    cwd: repo,
  }),

  renderLine(line) {
    const event = parse(line);
    if (!event) return line;
    if (event.type !== "assistant") return undefined;
    const parts = (event.message?.content ?? []).map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "tool_use") return `> ${block.name} ${short(block.input)}`;
      return undefined;
    });
    const text = parts.filter(Boolean).join("\n");
    return text || undefined;
  },

  parseUsage(output): Usage {
    const result = output
      .split("\n")
      .map(parse)
      .findLast((e) => e?.type === "result");
    const usage = result?.usage;
    return {
      cost: result?.total_cost_usd,
      unit: "usd",
      tokens: usage ? `in=${usage.input_tokens ?? 0} out=${usage.output_tokens ?? 0}` : undefined,
      sessionTotal: false,
    };
  },
};

/** Claude does not load .github agents, so the agent definition goes in front of the prompt. */
function withAgent(prompt: string, agent?: { id: string; body?: string }): string {
  if (!agent?.body) return prompt;
  return `Act as the agent "${agent.id}" defined below, then do the task after the line.\n\n${agent.body.trim()}\n\n---\n\n${prompt}`;
}

function short(value: unknown): string {
  return JSON.stringify(value).slice(0, 100);
}

function parse(line: string): StreamEvent | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    return JSON.parse(line) as StreamEvent;
  } catch {
    return undefined;
  }
}
