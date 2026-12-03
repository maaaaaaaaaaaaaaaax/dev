import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "./adapters/adapter.js";
import { cacheDir, cacheList } from "./cache.js";
import { practices } from "./config.js";
import { gitState, runInteractive, runLive, stateChange, type Command } from "./git.js";
import { say, warn } from "./log.js";
import { renderPrompt } from "./prompts.js";
import { resolve, rolesText, scanAssets } from "./roles.js";
import { logCall, type Run } from "./run.js";

/**
 * Runs one AI stage: renders its prompt, runs the agent CLI in a session and logs the cost.
 * `suffix` names the files of this call (plan, impl-S1, fix1, ...). Returns the exit code.
 */
export async function aiStage(
  run: Run,
  stage: string,
  suffix = stage,
  extraVars: Record<string, string> = {},
): Promise<number> {
  suffix = uniqueName(run, suffix);
  const roles = resolve(stage, scanAssets(run.project.repo), run.config.roles);
  Object.assign(run.vars, extraVars, {
    stage,
    base: run.project.baseRef,
    roles: rolesText(roles),
    practices: practices(run.project.repo, stage, run.opts.practicesFile),
    cache: cacheList(run),
    note: run.opts.note || "none",
  });
  const prompt = renderPrompt(stage, run.vars, run.project.repo);
  const promptFile = join(run.dir, `${suffix}.prompt.md`);
  writeFileSync(promptFile, prompt + "\n");

  const session = sessionFor(run, stage, suffix);
  const agentPath = roles.agent?.path;
  const cmd = run.adapter.stageCommand({
    prompt,
    repo: run.project.repo,
    extraDirs: [run.dir, cacheDir(run.home, run.project.repo)],
    agent: roles.agent && {
      id: roles.agent.id,
      body: agentPath && existsSync(agentPath) ? readFileSync(agentPath, "utf8") : undefined,
    },
    model: run.model || undefined,
    effort: stageEffort(run, stage),
    session,
    interactive: run.opts.interactive,
    transcriptFile: join(run.dir, `${suffix}.session.md`),
  });
  if (run.opts.dry) {
    say(`dry-run: ${shellLine(cmd, prompt)} (prompt: ${promptFile})`);
    return 0;
  }

  mkdirSync(cacheDir(run.home, run.project.repo), { recursive: true });
  const outFile = join(run.dir, `${suffix}.out`);
  const started = Date.now();
  const before = gitState(run.project.repo);
  if (run.opts.interactive) writeFileSync(outFile, "");
  const rc = run.opts.interactive
    ? await runInteractive(cmd)
    : await runLive(cmd, outFile, run.adapter.renderLine);
  // a failed first call may not have created the session; the next call then starts a new one
  if (rc === 0 || !session.isNew) recordSession(run, suffix, session.id);
  const usage = run.adapter.parseUsage(readFileSync(outFile, "utf8"));
  logCall(run, suffix, Math.round((Date.now() - started) / 1000), rc, usage);
  say(`session: ${shellLine(resumeCommand(run, session.id))}`);
  const changed = stateChange(before, gitState(run.project.repo));
  if (changed) {
    warn(
      `the agent changed git state (HEAD, branch or remote refs; a push or fetch moves remote refs): ${changed}; check it before you continue`,
    );
    return 1;
  }
  // 2 means "you quit" inside dev; an agent failure must not look like that
  return rc === 2 ? 1 : rc;
}

/** plan, plan-2, plan-3: reruns and repeated fix attempts keep their own files and sessions. */
function uniqueName(run: Run, name: string): string {
  const count = (run.calls.get(name) ?? 0) + 1;
  run.calls.set(name, count);
  return count > 1 ? `${name}-${count}` : name;
}

/** The effort of a stage: --effort wins, then the stage setting, then the tier setting. */
function stageEffort(run: Run, stage: string): string | undefined {
  const forStage = run.config.stageEffort[stage as keyof typeof run.config.stageEffort];
  return (run.opts.effort ? run.opts.effort : forStage || run.effort) || undefined;
}

/**
 * Tier l starts a fresh session per stage; smaller tiers keep one session for the whole run.
 * selfreview always gets its own session, so it reviews without the author's chat in context.
 */
export function sessionFor(run: Run, stage: string, suffix: string): Session {
  const fresh = run.tier === "l" || stage === "selfreview";
  const shared = fresh ? undefined : run.sessions.find((s) => !s.stage.startsWith("selfreview"));
  if (shared) return { id: shared.id, isNew: false };
  return { id: run.adapter.newSessionId(fresh ? `${run.id}-${suffix}` : run.id), isNew: true };
}

function recordSession(run: Run, stage: string, id: string): void {
  run.sessions.push({ stage, id });
  writeFileSync(join(run.dir, "sessions.json"), JSON.stringify(run.sessions, null, 2) + "\n");
}

export function resumeCommand(run: Run, sessionId: string): Command {
  return run.adapter.resumeCommand(sessionId, run.project.repo);
}

/** A command as you would type it: `cd <dir> && tool args`, the prompt shortened to <prompt>. */
export function shellLine(cmd: Command, prompt?: string): string {
  const args = cmd.args.map((a) => (prompt && a.includes(prompt) ? "<prompt>" : quote(a)));
  return `cd ${quote(cmd.cwd)} && ${[cmd.bin, ...args].join(" ")}`;
}

/** Shell-quotes an argument only when it needs it. */
export function quote(arg: string): string {
  return /^[\w./=:@,+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
}
