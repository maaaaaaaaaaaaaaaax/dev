# dev

A CLI that runs one ticket (GitHub issue or plain text) through a staged pipeline using an
agent CLI: **GitHub Copilot CLI** or **Claude Code**. It works on the git repo of the current
directory and uses that repo's agents (`.github/agents/*.agent.md`) and skills
(`.github/skills/*/SKILL.md`) with either tool.

dev does not commit, push or stage. You review and commit yourself. Every AI stage is a normal
session of the agent CLI, so you can open it afterwards and continue by hand.

Experimental.

## Requirements

Node >= 20, pnpm, git, and at least one of `copilot` or `claude`.
Optional: `gh` (read issues and PRs). macOS tested.

## Install

```sh
git clone <this repo> ~/.dev
cd ~/.dev && pnpm install && pnpm build && npm link
```

`~/.dev` is the installed copy that the global `dev` command runs. Update it with
`cd ~/.dev && git pull && pnpm install && pnpm build`.

No setup needed: without config files dev uses built-in defaults. `dev init` writes editable
copies (`practices.md`, `dev.yaml`) to `~/.config/dev/`.

## Usage

```sh
cd <repo>
dev doctor                  # tools, backend, repo, agents/skills found
dev 123                     # run issue #123 of the origin remote
dev "fix typo in readme"    # run a plain text task
dev 123 --backend claude    # pick the agent CLI for this run
dev 123 --dry-run           # show size, stages, prompts and agent commands; no AI calls, no git changes
dev review 42               # review PR #42 into .tmp/pr-42/review.md
```

Step-by-step guide: [tutorial.md](tutorial.md). Adapter details: [docs/adapters.md](docs/adapters.md).

## Backends

| | Copilot | Claude Code |
|---|---|---|
| Select | `--backend copilot` or `backend: copilot` | `--backend claude` or `backend: claude` |
| Agents | loaded natively (`--agent`) | agent file inlined into the prompt |
| Skills | path in the prompt | path in the prompt |
| Cost in `runs.log` | credits | USD |

Without a setting dev uses the first CLI it finds (copilot, then claude).

## Pipeline

The ticket gets a size; the size selects the stages.

| Size | Stages |
| --- | --- |
| xs, s | start, work, check, handoff, pr |
| m | start, plan, implement, check, selfreview, docs, handoff, pr |
| l | start, refine, plan, implement (per plan step), check, selfreview, docs, handoff, pr |

- Size: issue labels and title start (`bug`/`fix` -> xs/s, `feature` -> l, `chore`/`refactor` -> s/m)
  plus body length. Free text: xs up to 300 characters, else s. Override with `--size`.
- Shell stages (no AI): `start` (asks for a branch name and creates it without upstream: from
  the fresh base branch when you are on it, else stacked on your current branch, which then is
  the base for diffs, checks and the PR), `check` (`lint` and `test` scripts of changed packages; on failure the AI gets
  2 fix attempts), `handoff` (commit message, git commands and session resume commands, not
  executed), `pr` (writes `pr.md`, never posts).
- AI stages pick the best-matching agent/skill per stage by name and description.
  Pin one in `dev.yaml` (`roles: { plan: { agent: planning } }`).
- Sizes xs/s/m keep one agent session for the whole run; l starts one per stage.
  `selfreview` always starts its own session on every size, so the review does not see the
  chat that wrote the change; it works from the diff, the issue and the plan.
- Sizes m/l: the plan starts with a `## Done when` list of 2-5 lines
  `- D1: <something you can check>`, which you approve with the plan. `selfreview` marks every
  line in `review.md`: `- [x] D1: ... - <evidence>` or `- [ ] D1: ... - not done: <reason>`.
  The stage fails while a line is unmarked; an open "not done" with a reason passes. The pr
  stage copies the list into `pr.md`. A plan without the list is not checked. xs/s have no list.
- After each AI stage dev prints the session's resume command and waits: continue, rerun,
  add a note, jump into the session, quit. The plan always needs approval.
- Without a terminal, gates stop the run and print the flag to bypass them: `--auto` for
  other gates, `--auto-plan` for plan approval.

## Options

```
--backend copilot|claude   --size auto|xs|s|m|l   --from/--to/--only <stage>
--auto   --auto-plan   --branch <name>   --note "<text>"   --practices <file>
--plan <file> --step <id>   --model <m>   --effort <level>   --build
--interactive   --ctx <dir>   --repo <path>   --dry-run
```

Other commands: `status`, `inventory`, `cache`, `stats`, `practices`, `init`, `doctor`.
Run `dev help`.

## Config

`~/.config/dev/dev.yaml` and `<repo>/.dev/dev.yaml` (repo wins); only set what you change:

```yaml
backend: claude
tiers:
  xs: { model: { copilot: claude-haiku-4.5, claude: haiku } }
stageEffort: { plan: high, selfreview: high }
checkRetries: 2
roles:
  plan: { agent: planning, skills: [planning] }
```

Models: no tier sets a model by default, so dev passes no `--model` and the agent CLI uses its
own default (Claude Code: `model` in `~/.claude/settings.json`; Copilot: its configured model).
Set one per tier and backend as above, or per run with `--model`. Default effort: xs/s `low`,
m/l `medium`, plan and selfreview `high`.

## Safety

- The AI is denied these git commands with both backends: `push commit add rm stash reset
  rebase merge tag checkout switch restore clean branch cherry-pick revert am worktree update-ref`.
  The `git -C <dir> <verb>` form is denied too. Other spellings (a shell alias, `git -c key=value
  <verb>`, `sh -c`) are not.
- After every AI stage dev compares HEAD, the branch and all remote-tracking refs with their
  state before. If one moved (a commit, a checkout, a push, also a fetch), the stage ends with a
  warning and exit 1. A push to a plain URL, a tag-only push or a push with nothing new moves no
  remote-tracking ref and is not noticed.
- Headless stages run tools without asking (`--allow-all-tools` / `bypassPermissions`); the deny
  rules still apply. `--interactive` lets the agent ask you.
- `gh` is not restricted. Prompts tell the AI to only read from GitHub.
- Background AI calls (digests) cannot use the agent's file-edit tools; shell commands are not
  blocked there either, so this too is a guard, not a sandbox.
- `start` stops on uncommitted changes instead of continuing on the current branch.
- The deny list is a guard, not a sandbox.

## Files

| Path | Content |
| --- | --- |
| `<repo>/.tmp/issue-<n>/` | prompts, AI output, sessions.json, plan, review, check log, handoff, PR text (add `.tmp/` to `.gitignore`) |
| `~/.config/dev/` | `practices.md`, `dev.yaml`, optional `prompts/<stage>.md` |
| `<repo>/.dev/` | per-repo overrides of the same files |
| `prompts/<stage>.md` (in the dev package) | built-in prompt of each stage; `common.md` is the shared head. Lookup order: `<repo>/.dev/` > `~/.config/dev/` > package |
| `<repo>/.github/skills/<id>/SKILL.md` | repo skills; the best matches per stage are added to the stage prompt, they do not replace it |
| `~/.config/dev/cache/<repo>/` | repo digest, ctx digest, package notes |
| `~/.config/dev/runs.log` | one row per AI call: stage, backend, model, seconds, cost, unit |

Lookup order: `<repo>/.dev/` > `~/.config/dev/` > built-in.

## Development

```sh
pnpm check      # typecheck, lint, format check, tests
pnpm build      # compile to dist/
```

Work in a second clone (e.g. `~/Documents/dev`), not in `~/.dev`, so the running tool never
executes code that is being edited. dev can work on its own issues this way:

```sh
cd ~/Documents/dev
dev 4                                # installed dev from ~/.dev works on this clone
pnpm build && node dist/cli.js doctor   # try this clone's build without installing it
```

The `.github/skills/` folder in this repo is for working on dev itself. It is not shipped
behaviour: in other repos dev uses that repo's own skills.

After a change is merged, update `~/.dev` as described under Install.

Code map: `src/cli.ts` (commands) -> `src/pipeline.ts` (tier, stage loop) -> `src/stages.ts`
(start, check, implement, handoff, pr, gate) and `src/ai.ts` (one AI stage) ->
`src/adapters/` (one file per agent CLI). Supporting: `config.ts`, `prompts.ts` (loads `prompts/*.md`), `roles.ts`,
`cache.ts`, `git.ts` (all process spawning), `log.ts`, `run.ts` (run state).

## Not ported yet

Recipes, `dev learn`, `dev tune`, `dev sync` and package-notes write-back from the old zsh version
come later.

## Limits

- Changed packages are detected under `packages/*` and `packages/extensions/*`, else the repo root.
- Cache folders are named after the repo folder.
- Repo skills that require GitHub state (e.g. a "Ready" status) are told it is waived; this may
  not always work.
