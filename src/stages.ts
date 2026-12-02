import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { aiStage, quote, resumeCommand, shellLine } from "./ai.js";
import { prepareCache } from "./cache.js";
import {
  capture,
  changeBase,
  git,
  gitOk,
  packageRunner,
  runInteractive,
  runToFile,
  touchedPackages,
} from "./git.js";
import { DevError, say, warn } from "./log.js";
import { kindWords, type Run } from "./run.js";

// The stages that are not a single AI call. All return an exit code: 0 ok, 2 quit, else failed.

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

export type GateResult = "continue" | "rerun" | "quit";

/** Pause after a stage so you can look at the result. "plan" always asks unless --auto-plan. */
export async function gate(run: Run, label: string): Promise<GateResult> {
  if (run.opts.auto && label !== "plan") return "continue";
  if (run.opts.autoPlan && label === "plan") return "continue";
  if (!process.stdin.isTTY) {
    say("no tty: auto-continue");
    return "continue";
  }
  const session = run.sessions.at(-1);
  const jump = session ? " [j]ump into session" : "";
  for (;;) {
    const answer = await ask(
      `[dev] after '${label}' (artifacts: ${run.dir}) [c]ontinue [r]erun [n]ote+rerun${jump} [o]pen dir [d]iff stat [q]uit > `,
    );
    if (answer === undefined || answer === "q") return "quit";
    if (answer === "c" || answer === "") return "continue";
    if (answer === "r") return "rerun";
    if (answer === "n") {
      run.opts.note = (await ask("note: ")) ?? run.opts.note;
      return "rerun";
    }
    if (answer === "j" && session) await runInteractive(resumeCommand(run, session.id));
    if (answer === "o") capture({ bin: openCommand(), args: [run.dir], cwd: run.dir });
    if (answer === "d") console.log(git(run.project.repo, "diff", "--stat"));
  }
}

function openCommand(): string {
  return process.platform === "darwin" ? "open" : "xdg-open";
}

// ---------- start ----------

export async function startStage(run: Run): Promise<number> {
  const { repo, baseRef } = run.project;
  const branch = await branchName(run);
  if (
    !run.opts.dry &&
    run.project.hasOrigin &&
    !gitOk(repo, "fetch", "-q", "origin", run.project.baseBranch)
  ) {
    warn("fetch failed");
  }
  const current = git(repo, "branch", "--show-current");
  if (current === branch) {
    say(`already on ${branch}`);
  } else if (git(repo, "status", "--porcelain", "--untracked-files=no")) {
    throw new DevError(
      `uncommitted changes on '${current}'; commit or stash them yourself, or continue on this branch with --branch ${current}`,
    );
  } else if (gitOk(repo, "show-ref", "--verify", "-q", `refs/heads/${branch}`)) {
    if (run.opts.dry) say(`dry-run: git switch ${branch}`);
    else if (!gitOk(repo, "switch", "-q", "--", branch))
      throw new DevError(`git switch ${branch} failed`);
  } else if (run.opts.dry) {
    say(`dry-run: git switch --no-track -c ${branch} ${baseRef}`);
  } else {
    // --no-track: otherwise origin/<base> becomes the upstream and a plain push lands on the base
    if (!gitOk(repo, "switch", "-q", "--no-track", "-c", branch, baseRef)) {
      throw new DevError(`could not create ${branch} from ${baseRef}`);
    }
    say(
      `created branch ${branch} from ${baseRef} (no upstream; first push: git push -u origin ${branch})`,
    );
  }
  writeContext(run);
  prepareCache(run);
  return 0;
}

async function branchName(run: Run): Promise<string> {
  const valid = (name: string) =>
    name !== "" &&
    !name.startsWith("-") &&
    gitOk(run.project.repo, "check-ref-format", `refs/heads/${name}`);
  if (run.opts.branch !== undefined) {
    if (!valid(run.opts.branch)) throw new DevError(`invalid branch name: ${run.opts.branch}`);
    return run.opts.branch;
  }
  if (!process.stdin.isTTY)
    throw new DevError("branch name required; run interactively or pass --branch <name>");
  for (;;) {
    const name = await ask("[dev] branch name > ");
    if (name === undefined) throw new DevError("branch name input cancelled");
    if (valid(name)) return (run.opts.branch = name);
    warn("invalid branch name; enter a valid Git branch name");
  }
}

function writeContext(run: Run): void {
  const { issue } = run;
  const slug = run.project.slug ? ` (${run.project.slug})` : "";
  const labels = issue.labels.join(",") || "none";
  const text = `# Task: ${issue.title || issue.id}\nIssue: ${issue.id}${slug}, labels: ${labels}\n\n${issue.body}\n`;
  writeFileSync(join(run.dir, "context.md"), text);
  if (issue.kind === "issue" && issue.body.length < 200) {
    warn(
      `issue body is only ${issue.body.length} chars; plan will rest on assumptions. Add --note "..." or --ctx <dir> with the real requirements.`,
    );
  }
}

// ---------- check ----------

/** lint and test (and build with --build) of every changed package; the AI gets fix attempts. */
export async function checkStage(run: Run): Promise<number> {
  const log = join(run.dir, "check.log");
  run.check = "skipped";
  for (let tries = 0; ; tries++) {
    const packages = touchedPackages(run.project);
    if (packages.length === 0) {
      say("check: no package changes, skipping");
      return 0;
    }
    writeFileSync(log, "");
    const failed = runChecks(run, packages, log);
    run.retries = tries;
    if (!failed) {
      run.check = "green";
      say("check: all green");
      return 0;
    }
    if (tries >= run.config.checkRetries) {
      run.check = "red";
      warn(`check still failing after ${tries} fix attempts; see ${log}`);
      return 1;
    }
    say(`check failed; fix attempt ${tries + 1}/${run.config.checkRetries}`);
    const tail = readFileSync(log, "utf8").split("\n").slice(-81).join("\n");
    if ((await aiStage(run, "fixfail", `fix${tries + 1}`, { fail_tail: tail })) !== 0) return 1;
  }
}

/** Runs the scripts; returns true when one failed. */
function runChecks(run: Run, packages: string[], log: string): boolean {
  const scripts = run.opts.build ? ["lint", "test", "build"] : ["lint", "test"];
  let failed = false;
  for (const pkg of packages) {
    const dir = join(run.project.repo, pkg);
    const defined = scriptNames(join(dir, "package.json"));
    const [bin = "npm", ...runArgs] = packageRunner(dir, run.project.repo);
    for (const script of scripts.filter((s) => defined.includes(s))) {
      say(`check: ${pkg} -> ${[bin, ...runArgs].join(" ")} ${script}`);
      writeFileSync(log, `### ${pkg} ${script}\n`, { flag: "a" });
      if (run.opts.dry) continue;
      if (runToFile({ bin, args: [...runArgs, script], cwd: dir }, log) !== 0) {
        failed = true;
        writeFileSync(log, `### FAILED ${pkg} ${script}\n`, { flag: "a" });
      }
    }
  }
  return failed;
}

function scriptNames(pkgJson: string): string[] {
  if (!existsSync(pkgJson)) return [];
  try {
    return Object.keys(JSON.parse(readFileSync(pkgJson, "utf8")).scripts ?? {});
  } catch {
    warn(`${pkgJson} is not valid JSON; skipping its checks`);
    return [];
  }
}

// ---------- implement ----------

export async function implementStage(run: Run): Promise<number> {
  const planFile = run.opts.plan ?? join(run.dir, "plan.md");
  const ownPlan = join(run.dir, "plan.md");
  if (!run.opts.dry && ["m", "l"].includes(run.tier) && !run.opts.plan && !hasText(ownPlan)) {
    warn(`no plan at ${ownPlan}; run the plan stage first (--from plan) or pass --plan <file>`);
    return 1;
  }
  run.vars.plan_src = run.opts.plan
    ? `Approved local plan file: ${run.opts.plan}. Do not change its meaning.`
    : `Plan file: ${ownPlan} (user-approved).`;
  const steps = run.opts.step
    ? [run.opts.step]
    : run.tier === "l" && existsSync(planFile)
      ? openSteps(readFileSync(planFile, "utf8"))
      : [];
  if (steps.length === 0) {
    run.vars.step_rule = run.opts.plan
      ? "Implement the next unfinished step only."
      : "Implement the whole plan in order.";
    return (await aiStage(run, "implement")) === 0 ? 0 : 1;
  }
  for (const step of steps) {
    run.vars.step_rule = `Implement exactly one step: ${step}. Stop after it.`;
    for (;;) {
      if ((await aiStage(run, "implement", `impl-${step}`)) !== 0) return 1;
      // with --auto nobody looks at the gate, so a red check must stop the next steps
      if ((await checkStage(run)) !== 0 && run.opts.auto) return 1;
      const choice = await gate(run, `implement step ${step}`);
      if (choice === "quit") return 2;
      if (choice === "continue") break;
    }
  }
  return 0;
}

/** Ids of unchecked plan steps: lines like "- [ ] S1: title". */
export function openSteps(plan: string): string[] {
  return [...plan.matchAll(/^- \[ \] ([A-Za-z0-9_.-]+)/gm)].map((m) =>
    (m[1] ?? "").replace(/:$/, ""),
  );
}

function hasText(file: string): boolean {
  return existsSync(file) && readFileSync(file, "utf8").length > 0;
}

// ---------- handoff and pr ----------

/** Conventional commit message from labels, title and the first changed package. */
export function commitMessage(run: Run, firstPackage: string | undefined): string {
  const words = kindWords(run.issue);
  let type = "feat";
  if (words.some((w) => ["bug", "fix", "bugfix", "defect"].includes(w))) type = "fix";
  if (words.some((w) => ["tech", "chore", "refactor"].includes(w))) type = "chore";
  const scope = firstPackage && firstPackage !== "." ? firstPackage.split("/").at(-1) : "";
  const subject =
    run.issue.title.toLowerCase().replace(/^\[[^\]]*\] /, "") || `work on ${run.issue.id}`;
  let msg = `${type}${scope ? `(${scope})` : ""}: ${subject}`;
  if (run.issue.kind === "issue") msg += ` (#${run.issue.id})`;
  return msg.replace(/[\n\r\t]/g, " ");
}

export function handoffStage(run: Run): number {
  const { repo, baseRef } = run.project;
  const msg = commitMessage(run, touchedPackages(run.project)[0]);
  const branch = git(repo, "branch", "--show-current");
  const lines = [
    "# Handoff (NOT executed)",
    `Branch: ${branch}`,
    `Suggested commit message: ${msg}`,
    "",
    "Review, then run yourself:",
    `  cd ${quote(repo)} && git add -p && git commit -m '${msg.replaceAll("'", "'\\''")}'`,
    `  git push -u origin ${quote(branch)}`,
    "",
    ...sessionLines(run),
    `Diff stat vs ${baseRef} (merge-base):`,
    ...git(repo, "diff", "--stat", changeBase(run.project)).split("\n").filter(Boolean),
    ...git(repo, "status", "--short", "--untracked-files=all")
      .split("\n")
      .filter((l) => l && !l.includes(" .tmp/"))
      .slice(0, 30),
  ];
  const text = lines.join("\n") + "\n";
  writeFileSync(join(run.dir, "handoff.md"), text);
  process.stdout.write(text);
  return 0;
}

/** One resume line per agent session of this run, with the stages it ran. */
function sessionLines(run: Run): string[] {
  const stages = new Map<string, string[]>();
  for (const s of run.sessions) stages.set(s.id, [...(stages.get(s.id) ?? []), s.stage]);
  if (stages.size === 0) return [];
  const lines = ["Agent sessions (open one to look around or continue):"];
  for (const [id, names] of stages) {
    lines.push(`  ${names.join(", ")}: ${shellLine(resumeCommand(run, id))}`);
  }
  return [...lines, ""];
}

export function prSkeleton(run: Run): string {
  const { repo } = run.project;
  const summary = join(run.dir, "summary.md");
  const files = git(repo, "diff", "--name-only", changeBase(run.project))
    .split("\n")
    .filter(Boolean);
  const lines = run.issue.kind === "issue" ? [`Closes #${run.issue.id}`, ""] : [];
  lines.push("### What's included in this change?");
  lines.push(
    hasText(summary) ? readFileSync(summary, "utf8").trimEnd() : run.issue.title || run.issue.id,
  );
  lines.push("", "Files:", ...files.slice(0, 20).map((f) => `- ${f}`), "", "### How to test");
  const log = join(run.dir, "check.log");
  if (existsSync(log))
    lines.push(`Automated (${run.check || "not run"}): ${checkSummary(readFileSync(log, "utf8"))}`);
  return lines.join("\n") + "\n";
}

/** "pkg lint, pkg test (failed)" from check.log headers. */
export function checkSummary(log: string): string {
  const failed = new Set([...log.matchAll(/^### FAILED (.+)$/gm)].map((m) => m[1]));
  const ran = [...log.matchAll(/^### (?!FAILED )(.+)$/gm)].map((m) => m[1] ?? "");
  return ran.map((r) => (failed.has(r) ? `${r} (failed)` : r)).join(", ");
}

export async function prStage(run: Run): Promise<number> {
  const file = join(run.dir, "pr.md");
  writeFileSync(file, prSkeleton(run));
  say(`PR skeleton: ${file}`);
  const rc = ["m", "l"].includes(run.tier) ? await aiStage(run, "pr") : 0;
  say(`PR text: ${file} (not posted)`);
  return rc;
}
