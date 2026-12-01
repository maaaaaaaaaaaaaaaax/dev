# dev

A zsh function that runs one ticket (GitHub issue or plain text) through a staged pipeline
using the GitHub Copilot CLI. It works on the git repo of the current directory and uses that
repo's agents (`.github/agents/*.agent.md`) and skills (`.github/skills/*/SKILL.md`).

dev does not commit, push or stage. You review and commit yourself.

Experimental.

## Requirements

zsh, git, [GitHub Copilot CLI](https://github.com/github/copilot-cli) (`copilot`), python3.
Optional: `gh` (read issues), `sqlite3` (`dev learn`). macOS tested.

## Install

```sh
git clone <this repo> ~/.dev-pipeline
echo 'source ~/.dev-pipeline/dev.zsh' >> ~/.zshrc
```

No setup needed: without config files dev uses built-in defaults and creates
`~/.config/dev/` on first run. `dev init` writes editable copies of the defaults
(`practices.md`, `tiers.conf`, `dev.conf`) if you want to change them.

## Usage

```sh
cd <repo>
dev doctor                  # tools, repo, agents/skills found
dev 123                     # run issue #123 of the origin remote
dev "fix typo in readme"    # run a plain text task
dev 123 --dry-run           # show size, stages and prompts; no AI calls, no git changes
dev review 42               # review PR #42 into .tmp/pr-42/review.md
```

Step-by-step guide: [tutorial.md](tutorial.md).

## Pipeline

The ticket gets a size; the size selects the stages.

| Size | Stages |
| --- | --- |
| xs, s | start, work, check, handoff, pr |
| m | start, plan, implement, check, selfreview, docs, handoff, pr |
| l | start, refine, plan, implement (per plan step), check, selfreview, docs, handoff, pr |

- Size: issue labels and title start (`bug`/`fix` -> xs/s, `feature` -> l, `chore`/`refactor` -> s/m)
  plus body length. Free text: xs up to 300 characters, else s. Override with `--size`.
- Shell stages (no AI): `start` (branch from the base branch), `check` (`lint` and `test` scripts of
  changed packages; on failure the AI gets 2 fix attempts), `handoff` (commit message and git
  commands, not executed), `pr` (writes `pr.md`, never posts).
- AI stages pick the best-matching agent/skill per stage by name and description.
  Pin one in `dev.conf`, e.g. `ROLE_plan_agent=planning`.
- After each AI stage dev waits: continue, rerun, add a note, quit. The plan always needs approval.

## Options

```
--size auto|xs|s|m|l   --from/--to/--only <stage>   --auto   --auto-plan
--branch <name>        --note "<text>"              --practices <file>
--plan <file> --step <id>   --model <m>   --effort <level>   --build
--interactive          --ctx <dir>   --repo <path>   --dry-run
```

Other commands: `status`, `inventory`, `sync`, `cache`, `stats`, `tune`, `recipes`, `learn`,
`practices`, `init`, `doctor`. Run `dev help`.

## Safety

- The AI is denied these git commands: `push commit add rm stash reset rebase merge tag checkout
  switch restore clean branch cherry-pick revert am worktree update-ref`.
- `gh` is not restricted. Prompts tell the AI to only read from GitHub.
- Background AI calls (digests, notes) cannot write files.
- `start` stops on uncommitted changes instead of continuing on the current branch.
- The deny list is a guard, not a sandbox.

## Files

| Path | Content |
| --- | --- |
| `<repo>/.tmp/issue-<n>/` | prompts, AI output, plan, check log, handoff, PR text (add `.tmp/` to `.gitignore`) |
| `~/.config/dev/` | `practices.md`, `tiers.conf`, `dev.conf`, optional `prompts/<stage>.md` |
| `<repo>/.dev/` | per-repo overrides of the same files, plus `recipes/` |
| `~/.config/dev/cache/<repo>/` | repo digest, package notes, recipes |
| `~/.config/dev/runs.log` | one row per AI call: stage, model, seconds, credits |

Lookup order: `<repo>/.dev/` > `~/.config/dev/` > built-in.

## Caching and learning

- m/l runs write a repo digest and a digest of `.tmp/`; later runs read them instead of the sources.
- After m/l runs, package notes are added to `cache/<repo>/pkg/`.
- l runs may draft command recipes. Drafts are used only after `dev recipes promote <name>`.

## Costs

`dev stats` sums credits per size and stage. `dev tune` prints suggestions for `tiers.conf`
from `runs.log`; it changes nothing.

## Limits

- Changed packages are detected under `packages/*` and `packages/extensions/*`, else the repo root.
- Cache folders are named after the repo folder.
- Repo skills that require GitHub state (e.g. a "Ready" status) are told it is waived; this may
  not always work.
