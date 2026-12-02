import type { Command } from "../git.js";

// The contract between dev and an agent CLI. An adapter only builds command lines and reads
// output; dev spawns the process. Every stage is a normal CLI session a human can resume.

/** Git subcommands the AI must never run; each adapter turns them into its own deny rules. */
export const GIT_WRITE_VERBS = [
  "push",
  "commit",
  "add",
  "rm",
  "stash",
  "reset",
  "rebase",
  "merge",
  "tag",
  "checkout",
  "switch",
  "restore",
  "clean",
  "branch",
  "cherry-pick",
  "revert",
  "am",
  "worktree",
  "update-ref",
];

export type Session = { id: string; isNew: boolean };

/** An AI stage: edits files in the repo, runs tools without asking (unless interactive). */
export type StageRequest = {
  prompt: string;
  repo: string;
  /** directories outside the repo the agent may read and write (artifact dir, cache) */
  extraDirs: string[];
  /** the .github agent picked for this stage; body is its file content */
  agent?: { id: string; body?: string };
  model?: string;
  effort?: string;
  session: Session;
  interactive: boolean;
  /** where the tool may write a readable transcript of the session */
  transcriptFile: string;
};

/** A read-only background call (digests); its answer is the command's output. */
export type CaptureRequest = {
  prompt: string;
  repo: string;
  model?: string;
  /** a file the tool may write usage statistics to */
  usageFile: string;
};

export type Usage = {
  cost?: number;
  unit: "credits" | "usd";
  tokens?: string;
  /** true when cost is the running total of the session, not of this call */
  sessionTotal: boolean;
};

export interface AgentAdapter {
  name: string;
  binary: string;
  newSessionId(base: string): string;
  stageCommand(req: StageRequest): Command;
  captureCommand(req: CaptureRequest): Command;
  /** the answer text of a capture call */
  captureText(stdout: string): string;
  /** opens a session interactively for a human; keeps the git deny rules */
  resumeCommand(sessionId: string, repo: string): Command;
  /** turns one line of live stage output into readable text (undefined = hide it) */
  renderLine?(line: string): string | undefined;
  /** usage of a call, from its output and the usage file's content if the tool wrote one */
  parseUsage(output: string, usageJson?: string): Usage;
}
