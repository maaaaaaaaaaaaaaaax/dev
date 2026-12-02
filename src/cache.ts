import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { capture, git } from "./git.js";
import { DevError, say, warn } from "./log.js";
import { inventory, scanAssets } from "./roles.js";
import { logCall, type Run } from "./run.js";

// Digests that later prompts read instead of the sources:
// - repo digest: package map, commands, conventions (rebuilt when .github/AGENTS.md/packages change)
// - ctx digest: the files in .tmp/ (rebuilt when their size or time changes)
// - package notes: pkg/<name>.md, listed when the issue mentions the package

export function cacheDir(home: string, repo: string): string {
  return join(home, "cache", basename(repo));
}

/** Cache dirs are keyed by folder name: remember the repo path and warn on a clash. */
export function claimCache(home: string, repo: string): void {
  if (!existsSync(home)) return;
  const dir = cacheDir(home, repo);
  const owner = join(dir, "repo-path");
  if (!existsSync(owner)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(owner, repo + "\n");
  } else if (readFileSync(owner, "utf8").trim() !== repo) {
    warn(`cache ${dir} belongs to ${readFileSync(owner, "utf8").trim()}; this repo shares it`);
  }
}

function hash(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 12);
}

export function repoKey(repo: string): string {
  const list = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort().join(" ") : "");
  return hash(
    [
      git(repo, "rev-parse", "HEAD:.github"),
      git(repo, "rev-parse", "HEAD:AGENTS.md"),
      list(join(repo, "packages")),
      list(join(repo, "packages", "extensions")),
    ].join("\n"),
  );
}

/** Key of the context folder's text files (path, size, mtime); empty when there are none. */
export function ctxKey(repo: string, ctx: string): string {
  const root = resolve(repo, ctx);
  if (!existsSync(root)) return "";
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((rel) => /\.(md|json|txt)$/.test(rel))
    .filter((rel) => !/(^|\/)(issue-|pr-|\.dev\/)/.test(rel))
    .map((rel) => {
      const s = statSync(join(root, rel));
      return s.isFile() ? `${join(root, rel)} ${s.size} ${Math.floor(s.mtimeMs / 1000)}` : "";
    })
    .filter(Boolean)
    .sort();
  return files.length ? hash(files.join("\n")) : "";
}

/** A read-only agent call; returns its answer, or undefined on failure or dry run. */
export function askAgent(run: Run, prompt: string, label: string): string | undefined {
  const usageFile = join(tmpdir(), `dev-usage-${process.pid}-${Date.now()}.json`);
  const cmd = run.adapter.captureCommand({
    prompt,
    repo: run.project.repo,
    model: run.model || undefined,
    usageFile,
  });
  if (run.opts.dry) {
    say(`dry-run: ${run.adapter.name} capture (${label})`);
    return undefined;
  }
  const started = Date.now();
  const r = capture(cmd);
  const usageText = existsSync(usageFile) ? readFileSync(usageFile, "utf8") : undefined;
  rmSync(usageFile, { force: true });
  const secs = Math.round((Date.now() - started) / 1000);
  logCall(run, label, secs, r.code, run.adapter.parseUsage(r.stdout, usageText));
  const text = run.adapter.captureText(r.stdout).trim();
  return r.code === 0 && text ? text : undefined;
}

const REPO_DIGEST_PROMPT =
  "Read AGENTS.md, .github/instructions/*, the architecture docs (if any) and the package.json files. Output ONLY markdown, max 120 lines, ASCII: (1) package map: path - purpose, (2) per package: lint/test/build commands, (3) key coding/testing/architecture conventions, (4) git/PR/commit rules and forbidden actions, (5) where tests live. No preamble. Do not list agents/skills (added separately).";

export function buildRepoDigest(run: Run): void {
  const dir = cacheDir(run.home, run.project.repo);
  mkdirSync(dir, { recursive: true });
  say("building repo digest (one-time per repo state)");
  const text = askAgent(run, REPO_DIGEST_PROMPT, "cache-repo");
  if (run.opts.dry) return;
  if (!text) return warn("repo digest build failed");
  writeFileSync(
    join(dir, "repo-digest.md"),
    `<!-- built-from: ${repoKey(run.project.repo)} -->\n${text}\n`,
  );
  say(`wrote ${join(dir, "repo-digest.md")}`);
}

export function buildCtxDigest(run: Run): void {
  const key = ctxKey(run.project.repo, run.opts.ctx);
  if (!key) return;
  const dir = join(cacheDir(run.home, run.project.repo), "ctx");
  mkdirSync(dir, { recursive: true });
  say(`digesting ${run.opts.ctx} (once per content state)`);
  const prompt = `Digest every file under ${run.opts.ctx} (skip subfolders named issue-* or pr-*, skip images). Output ONLY markdown, max 150 lines, ASCII: per file 2-5 bullets of what matters for implementation, then a list of plan steps with ids and status, then open questions and decisions. No preamble.`;
  const text = askAgent(run, prompt, "cache-ctx");
  if (run.opts.dry) return;
  if (!text) return warn("ctx digest failed");
  writeFileSync(join(dir, `${key}.md`), `<!-- built-from: ${key} -->\n${text}\n`);
  // keep the three newest digests
  const old = readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    .slice(3);
  for (const file of old) rmSync(file);
}

function isFresh(file: string, key: string): boolean {
  return readFileSync(file, "utf8").includes(`built-from: ${key}`);
}

/** Makes sure the digests a tier needs exist; writes the inventory into the run dir. */
export function prepareCache(run: Run): void {
  const dir = cacheDir(run.home, run.project.repo);
  mkdirSync(join(dir, "pkg"), { recursive: true });
  const digest = join(dir, "repo-digest.md");
  const deep = ["m", "l", "review"].includes(run.tier);
  if (!existsSync(digest)) {
    if (deep) buildRepoDigest(run);
    else warn("no repo digest; xs/s runs without it (dev cache build)");
  } else if (!isFresh(digest, repoKey(run.project.repo))) {
    if (run.tier === "l") {
      warn("repo digest stale, refreshing");
      buildRepoDigest(run);
    } else {
      warn("repo digest stale (using anyway; dev cache refresh repo)");
    }
  }
  const key = ctxKey(run.project.repo, run.opts.ctx);
  if (deep && key && !existsSync(join(dir, "ctx", `${key}.md`))) buildCtxDigest(run);
  const assets = scanAssets(run.project.repo);
  writeFileSync(
    join(run.dir, "inventory.md"),
    inventory(assets, run.config.roles).join("\n") + "\n",
  );
}

/** The "read these first" list of a prompt: digests and run files that exist right now. */
export function cacheList(run: Run): string {
  const dir = cacheDir(run.home, run.project.repo);
  const lines: string[] = [];
  const add = (file: string, note = "") => {
    if (existsSync(file)) lines.push(`- ${file}${note}`);
  };
  add(join(dir, "repo-digest.md"));
  const key = ctxKey(run.project.repo, run.opts.ctx);
  if (key) add(join(dir, "ctx", `${key}.md`), ` (digest of ${run.opts.ctx})`);
  add(join(run.dir, "context.md"), " (issue)");
  add(join(run.dir, "digest.md"), " (previous stage handoff)");
  add(join(run.dir, "plan.md"));
  if (run.opts.plan) lines.push(`- ${run.opts.plan} (local plan)`);
  const context = existsSync(join(run.dir, "context.md"))
    ? readFileSync(join(run.dir, "context.md"), "utf8")
    : "";
  for (const file of listMd(join(dir, "pkg"))) {
    const pkg = basename(file, ".md");
    const mentioned = new RegExp(pkg.replaceAll("-", "[-/]"), "i").test(context);
    if (pkg === "root" || mentioned) lines.push(`- ${file} (package notes)`);
  }
  lines.push(`- inventory: ${join(run.dir, "inventory.md")} (agents/skills, regenerated each run)`);
  return lines.join("\n");
}

function listMd(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => join(dir, f));
}

export type CacheTarget = { home: string; repo: string; ctx: string };

/**
 * `dev cache status|build|refresh|show|clear [repo|ctx|<pkg>|--all]`.
 * Only build/refresh call the agent, so only they need a run (and an installed CLI).
 */
export function cacheCommand(t: CacheTarget, agentRun: () => Run, sub = "status", what = ""): void {
  const dir = cacheDir(t.home, t.repo);
  const digest = join(dir, "repo-digest.md");
  if (sub === "status") {
    say(`cache dir: ${dir}`);
    if (!existsSync(digest)) say("repo digest: missing");
    else say(`repo digest: ${isFresh(digest, repoKey(t.repo)) ? "fresh" : "STALE"}`);
    const key = ctxKey(t.repo, t.ctx);
    const fresh = key && existsSync(join(dir, "ctx", `${key}.md`));
    say(fresh ? `ctx digest: fresh (${key})` : "ctx digest: missing/stale");
    for (const file of listMd(join(dir, "pkg"))) {
      const lines = readFileSync(file, "utf8").split("\n").length - 1;
      say(`pkg/${basename(file)} (${lines} lines)`);
    }
  } else if (sub === "build" || sub === "refresh") {
    const run = agentRun();
    if (what === "" || what === "repo") buildRepoDigest(run);
    else if (what === "ctx") buildCtxDigest(run);
    else compressNotes(run, join(dir, "pkg", `${what}.md`));
  } else if (sub === "show") {
    const key = ctxKey(t.repo, t.ctx);
    const file = what === "ctx" ? join(dir, "ctx", `${key}.md`) : cacheFile(dir, what);
    if (!existsSync(file)) throw new DevError(`not found: ${file}`);
    process.stdout.write(readFileSync(file, "utf8"));
  } else if (sub === "clear") {
    const targets =
      what === "--all"
        ? [dir]
        : what === ""
          ? ["repo-digest.md", "ctx", "pkg"].map((f) => join(dir, f))
          : [what === "ctx" ? join(dir, "ctx") : cacheFile(dir, what)];
    for (const target of targets) rmSync(target, { recursive: true, force: true });
    say(`cleared ${targets.join(", ")}`);
  } else {
    throw new DevError(`unknown cache command '${sub}'`);
  }
}

/** repo (or nothing) -> the repo digest, anything else -> that package's notes */
function cacheFile(dir: string, what: string): string {
  return what === "" || what === "repo"
    ? join(dir, "repo-digest.md")
    : join(dir, "pkg", `${what}.md`);
}

function compressNotes(run: Run, file: string): void {
  if (!existsSync(file)) throw new DevError(`no notes for ${basename(file, ".md")}`);
  const prompt = `Compress these package notes to max 50 lines, keep facts, drop duplicates, ASCII, markdown only:\n${readFileSync(file, "utf8")}`;
  const text = askAgent(run, prompt, "cache-compress");
  if (!text) return;
  writeFileSync(file, text + "\n");
  say(`compressed ${file}`);
}
