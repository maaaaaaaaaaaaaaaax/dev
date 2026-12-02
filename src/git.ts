import { spawn, spawnSync } from "node:child_process";
import { closeSync, createWriteStream, existsSync, openSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DevError, warn } from "./log.js";

// ---------- processes ----------
// The only module that starts processes.

export type Command = { bin: string; args: string[]; cwd: string };

export function commandExists(bin: string): boolean {
  return (process.env.PATH ?? "").split(delimiter).some((dir) => existsSync(join(dir, bin)));
}

/** Runs a command and returns its exit code and output. */
export function capture(cmd: Command) {
  const r = spawnSync(cmd.bin, cmd.args, {
    cwd: cmd.cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** Runs a command, shows its output live (optionally rendered per line) and saves the raw output. */
export function runLive(
  cmd: Command,
  outFile: string,
  render: (line: string) => string | undefined = (line) => line,
): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd.bin, cmd.args, { cwd: cmd.cwd, stdio: ["ignore", "pipe", "pipe"] });
    const raw = createWriteStream(outFile);
    let pending = "";
    let done = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      raw.write(chunk);
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) printRendered(render(line));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      raw.write(chunk);
      process.stderr.write(chunk);
    });
    child.on("error", () => finish(127));
    child.on("close", (code) => finish(code ?? 1));
    function finish(code: number) {
      if (done) return;
      done = true;
      if (pending) printRendered(render(pending));
      raw.end(() => resolve(code));
    }
  });
}

function printRendered(text: string | undefined): void {
  if (text !== undefined) console.log(text);
}

/** Hands the terminal to the command (interactive agent sessions). */
export function runInteractive(cmd: Command): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd.bin, cmd.args, { cwd: cmd.cwd, stdio: "inherit" });
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

/** Runs a command with CI=1 and appends stdout and stderr to a log file. */
export function runToFile(cmd: Command, logFile: string): number {
  const fd = openSync(logFile, "a");
  try {
    const r = spawnSync(cmd.bin, cmd.args, {
      cwd: cmd.cwd,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, CI: "1" },
    });
    return r.status ?? 1;
  } finally {
    closeSync(fd);
  }
}

// ---------- git ----------

/** stdout of a git command, trimmed; empty string when git fails. */
export function git(repo: string, ...args: string[]): string {
  const r = capture(gitCommand(repo, args));
  return r.code === 0 ? r.stdout.trim() : "";
}

export function gitOk(repo: string, ...args: string[]): boolean {
  return capture(gitCommand(repo, args)).code === 0;
}

function gitCommand(repo: string, args: string[]): Command {
  return { bin: "git", args: ["-C", repo, ...args], cwd: repo };
}

/**
 * HEAD plus every remote-tracking ref, one entry each. The deny rules cannot match every way
 * to write with git; comparing this before and after an AI call catches the rest, a push too.
 */
export function gitState(repo: string): string[] {
  const head = `${git(repo, "branch", "--show-current")}@${git(repo, "rev-parse", "--short", "HEAD")}`;
  const format = "--format=%(refname:lstrip=2) %(objectname:short)";
  const remotes = git(repo, "for-each-ref", format, "refs/remotes").split("\n").filter(Boolean);
  return [`HEAD ${head}`, ...remotes];
}

/** What differs between two gitState() results, readable; empty when nothing changed. */
export function stateChange(before: string[], after: string[]): string {
  const read = (entries: string[]) =>
    new Map(entries.map((e) => [e.slice(0, e.indexOf(" ")), e.slice(e.indexOf(" ") + 1)]));
  const [was, now] = [read(before), read(after)];
  const names = [...new Set([...was.keys(), ...now.keys()])];
  return names
    .filter((name) => was.get(name) !== now.get(name))
    .map((name) => `${name} ${was.get(name) ?? "(new)"} -> ${now.get(name) ?? "(gone)"}`)
    .join(", ");
}

export type Project = {
  repo: string;
  baseBranch: string;
  /** what this run's branch is compared to: defaultRef(), or the parent of a stacked branch */
  baseRef: string;
  /** owner/name of the origin remote, empty without origin */
  slug: string;
  hasOrigin: boolean;
};

export function openProject(dir: string): Project {
  const r = capture(gitCommand(dir, ["rev-parse", "--show-toplevel"]));
  if (r.code !== 0) throw new DevError(`not a git repo: ${dir}`);
  const repo = r.stdout.trim();
  const hasOrigin = git(repo, "remote").split("\n").includes("origin");
  const baseBranch = defaultBranch(repo);
  return {
    repo,
    baseBranch,
    baseRef: defaultRef({ baseBranch, hasOrigin }),
    slug: remoteSlug(git(repo, "remote", "get-url", "origin")),
    hasOrigin,
  };
}

function defaultBranch(repo: string): string {
  const head = git(repo, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD");
  if (head) return head.replace(/^origin\//, "");
  for (const name of ["main", "master", "trunk"]) {
    if (
      gitOk(repo, "show-ref", "--verify", "--quiet", `refs/heads/${name}`) ||
      gitOk(repo, "show-ref", "--verify", "--quiet", `refs/remotes/origin/${name}`)
    ) {
      return name;
    }
  }
  return git(repo, "branch", "--show-current") || "main";
}

export function remoteSlug(url: string): string {
  const match = url.trim().match(/[:/]([^/:]+\/[^/]+?)(\.git)?$/);
  return match?.[1] ?? "";
}

/** The fresh base: origin/<base> when an origin remote exists, else the local base branch. */
export function defaultRef(p: Pick<Project, "baseBranch" | "hasOrigin">): string {
  return p.hasOrigin ? `origin/${p.baseBranch}` : p.baseBranch;
}

/**
 * Where a new branch starts: on a feature branch it stacks on that branch, on the default
 * branch (or a detached HEAD) it starts from the fresh base ref.
 */
export function startRef(p: Project, currentBranch: string): string {
  return currentBranch && currentBranch !== p.baseBranch ? currentBranch : defaultRef(p);
}

/** Where "what this branch changed" starts: merge-base with the base ref, else the ref itself. */
export function changeBase(p: Project): string {
  return git(p.repo, "merge-base", p.baseRef, "HEAD") || p.baseRef;
}

/** Changed package dirs (packages/x, packages/extensions/x) plus "." for a root package.json. */
export function touchedPackages(p: Project): string[] {
  const changed = new Set(
    [
      git(p.repo, "diff", "--name-only", `${p.baseRef}...HEAD`),
      git(p.repo, "diff", "--name-only"),
      git(p.repo, "ls-files", "-o", "--exclude-standard"),
    ]
      .join("\n")
      .split("\n")
      .filter(Boolean),
  );
  return packagesOf([...changed], existsSync(join(p.repo, "package.json")));
}

export function packagesOf(files: string[], hasRootPackage: boolean): string[] {
  const pkgs = new Set<string>();
  for (const f of files) {
    const m = f.match(/^(packages\/extensions\/[^/]+|packages\/[^/]+)\//);
    if (m?.[1]) pkgs.add(m[1]);
  }
  if (hasRootPackage && files.length > 0) pkgs.add(".");
  return [...pkgs].sort();
}

/** The package manager command for running a script, from the lock file. */
export function packageRunner(pkgDir: string, repo: string): string[] {
  const has = (file: string) => existsSync(join(pkgDir, file)) || existsSync(join(repo, file));
  if (has("pnpm-lock.yaml")) return ["pnpm", "run"];
  if (has("yarn.lock")) return ["yarn"];
  if (has("bun.lockb") || has("bun.lock")) return ["bun", "run"];
  return ["npm", "run"];
}

// ---------- GitHub (read only) ----------

export type IssueData = { title: string; labels: string[]; body: string };

/** Reads an issue with gh; warns and returns undefined when that is not possible. */
export function fetchIssue(p: Project, number: string): IssueData | undefined {
  if (!p.slug) return warnUndefined("no origin remote; using local issue context");
  if (!commandExists("gh")) return warnUndefined("gh unavailable; using local issue context");
  const args = ["issue", "view", number, "-R", p.slug, "--json", "title,labels,body"];
  const r = capture({ bin: "gh", args, cwd: p.repo });
  if (r.code !== 0) return warnUndefined("gh issue view failed (offline/auth?)");
  const json = JSON.parse(r.stdout) as {
    title: string;
    labels: { name: string }[];
    body: string | null;
  };
  return { title: json.title, labels: json.labels.map((l) => l.name), body: json.body ?? "" };
}

function warnUndefined(message: string): undefined {
  warn(message);
  return undefined;
}
