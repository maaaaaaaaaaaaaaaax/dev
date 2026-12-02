import { GIT_WRITE_VERBS, type AgentAdapter, type Usage } from "./adapter.js";

// GitHub Copilot CLI. Copilot matches deny rules on the first subcommand only,
// so there is one rule per git verb. It finds the subcommand behind "git -C <dir>" too.

const denyGitWrites = GIT_WRITE_VERBS.map((verb) => `--deny-tool=shell(git ${verb})`);

export const copilot: AgentAdapter = {
  name: "copilot",
  binary: "copilot",

  newSessionId: (base) => base,

  stageCommand(req) {
    const args = ["-C", req.repo];
    for (const dir of req.extraDirs) args.push("--add-dir", dir);
    args.push(...denyGitWrites);
    if (req.agent) args.push("--agent", req.agent.id);
    if (req.model) args.push("--model", req.model);
    if (req.effort) args.push("--reasoning-effort", req.effort);
    args.push(req.session.isNew ? "--name" : "--resume", req.session.id);
    if (req.interactive) {
      args.push("-i", req.prompt);
    } else {
      args.push("--allow-all-tools", "--no-ask-user", "--share", req.transcriptFile);
      args.push("-p", req.prompt);
    }
    return { bin: "copilot", args, cwd: req.repo };
  },

  captureCommand(req) {
    const args = ["-p", req.prompt, "-C", req.repo, "-s", "--allow-all-tools", "--no-ask-user"];
    args.push("--deny-tool=write", ...denyGitWrites);
    if (req.model) args.push("--model", req.model);
    args.push("--reasoning-effort", "low", "--usage-output-file", req.usageFile);
    return { bin: "copilot", args, cwd: req.repo };
  },

  captureText: (stdout) => stdout,

  resumeCommand: (sessionId, repo) => ({
    bin: "copilot",
    args: ["-C", repo, ...denyGitWrites, "--resume", sessionId],
    cwd: repo,
  }),

  parseUsage(output, usageJson): Usage {
    if (usageJson) {
      const credits = findCredits(safeJson(usageJson));
      return { cost: credits, unit: "credits", sessionTotal: false };
    }
    // stage runs print a stats footer with the running total of the session
    const lines = output.split("\n");
    const creditLine = lines.findLast((l) => l.startsWith("AI Credits"));
    const tokenLine = lines.findLast((l) => l.startsWith("Tokens"));
    const credits = Number(creditLine?.trim().split(/\s+/)[2]);
    return {
      cost: Number.isFinite(credits) ? credits : undefined,
      unit: "credits",
      tokens: tokenLine?.replace(/^Tokens\s*/, "") || undefined,
      sessionTotal: true,
    };
  },
};

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** First number under a key containing "credit", searched depth-first. */
function findCredits(value: unknown): number | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findCredits(item);
      if (found !== undefined) return found;
    }
  } else if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value);
    for (const [key, v] of entries) {
      if (key.toLowerCase().includes("credit") && typeof v === "number") return v;
    }
    for (const [, v] of entries) {
      const found = findCredits(v);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}
