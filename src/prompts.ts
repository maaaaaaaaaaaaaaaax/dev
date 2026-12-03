import { readFileSync } from "node:fs";
import { lookup } from "./config.js";

// Built-in prompt templates. {{name}} placeholders are filled from the run's variables.
// Override one by writing prompts/<name>.md in <repo>/.dev/ or ~/.config/dev/.

const COMMON = `Task: {{what}} in {{repo}} (tier {{tier}}, stage {{stage}}).
Artifact dir (scratch, inside repo .tmp): {{dir}}
Read these first; open source files only if they are not enough:
{{cache}}
Agents/skills available for this stage (names may change; use what exists):
{{roles}}
Rules:
- Local only. Never stage, commit, push, create PRs, or write to GitHub (issues, comments, projects, status). Save outputs as files in the artifact dir.
- Stay inside this stage.
- Git state is the user's: commit, push, add, checkout, switch, reset, restore, clean, stash, branch, merge, rebase and tag are blocked. Only edit files.
- Local files replace GitHub. These are WAIVED, do not attempt or check them: project Status/Ready gates, approved-plan-in-issue-comments, status updates, posting. Use gh only to read. The issue text in {{dir}}/context.md is the full source. The file {{dir}}/plan.md (or the local plan named below) IS the approved plan. If the issue is thin, state your assumptions in the output and continue; never stop only because GitHub state cannot be read.
{{practices}}
User note: {{note}}
{{digest_rule}}`;

export const TEMPLATES: Record<string, string> = {
  common: COMMON,
  refine: `{{common}}

Stage refine: find gaps in the issue using the code. Write prioritized open questions and assumptions to {{dir}}/refine.md. Do not ask me anything interactively. Max 40 lines.`,
  plan: `{{common}}

Stage plan: research the code and write an implementation plan to {{dir}}/plan.md. Do not change code.
Format: short problem statement, then a "## Steps" section with one line per step exactly as "- [ ] S1: <title>" (small, independently verifiable, test intent included), then "## Risks".
Keep it as small as the task allows.`,
  implement: `{{common}}

Stage implement. {{plan_src}}
{{step_rule}}
Implement test-first where meaningful, then run the narrowest check that can fail. Mark finished steps "- [x]" in the plan file only if it lives in {{dir}}. Update docs that the change affects in the same work.
Finish with: files changed, checks run, open items.`,
  work: `{{common}}

Stage work (small task, one pass): understand the issue, find the code via the digests, fix it test-first, run the narrowest check, update directly related docs. Then do a short self review of your own diff and fix what you find. No plan document needed.
Also write {{dir}}/summary.md: 2-4 plain-language lines on what changed and why (used for the PR text).
Finish with: files changed, checks run, open items.`,
  selfreview: `{{common}}

Stage selfreview: review the current diff against the base {{base}} (git diff {{base}}..., read-only). You did not write this change: judge it against the issue in {{dir}}/context.md and the plan listed above (if there is one). Check correctness, scope creep, tests, repo conventions, and leftover comments or debug code. Write findings (priority ordered, with file:line) to {{dir}}/review.md, then fix every high/medium finding and list what you fixed.`,
  docs: `{{common}}

Stage docs: update repo documentation that the change affects (README, architecture, how-to, changelog entry per the changelog skill if one exists, ADR only if a real decision was made). If none needed, write one line to {{dir}}/docs.md saying why.`,
  pr: `{{common}}

Stage pr: refine the PR skeleton at {{dir}}/pr.md into a short, simple, review-ready PR description following .github/pull_request_template.md. Include how to test. Write the result to {{dir}}/pr.md. Do NOT create or post the PR.`,
  release: `{{common}}

Stage release: prepare the release-branch update described in the user note, using the release skill if one exists. Prepare locally only. Do not push. Print the exact commands the user must run to commit and push.`,
  fixfail: `{{common}}

Stage fix: checks failed. Fix the cause in the code (not by weakening tests or lint). Failing output tail:
{{fail_tail}}`,
  review: `{{common}}

Mode review of PR {{pr}} (read-only). Use gh read commands only (gh pr view, gh pr diff, gh pr checks). {{timebox}}
Compare against the plan/context digests above. Output a prioritized, evidence-backed review (file:line) to {{dir}}/review.md: blockers, important, nits. Do not post comments or reviews.`,
};

/** The template text: a user override if one exists, else the built-in one. */
export function template(name: string, repo: string | undefined): string {
  const override = lookup(`prompts/${name}.md`, repo);
  return override ? readFileSync(override, "utf8").replace(/\n+$/, "") : (TEMPLATES[name] ?? "");
}

/** Replaces {{key}} placeholders. Two passes, so values may contain placeholders themselves. */
export function fill(text: string, vars: Record<string, string>): string {
  let out = text;
  for (let pass = 0; pass < 2; pass++) {
    for (const [key, value] of Object.entries(vars)) out = out.split(`{{${key}}}`).join(value);
  }
  return out;
}

/** The full prompt of a stage: its template with the common block and all variables filled in. */
export function renderPrompt(
  name: string,
  vars: Record<string, string>,
  repo: string | undefined,
): string {
  return fill(template(name, repo), { ...vars, common: template("common", repo) });
}
