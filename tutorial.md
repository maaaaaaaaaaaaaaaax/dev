# dev tutorial

Step by step, every feature once. Reference: `README.md`.
dev never commits or pushes; the AI cannot change git state (commit, push, checkout, reset, ...).

dev always works on the git repo you are in, with that repo's agents and skills:

```
cd ~/code/web-app && dev doctor      # web-app, with its own skills
cd ~/code/api && dev doctor          # api, with its own skills
```

## 1. First time (per machine, then per repo)

```
dev init             # optional: editable copies of the defaults in ~/.config/dev
cd <your repo>
dev doctor           # tools, repo, config, agents/skills found
dev inventory        # which agents/skills fill which step
dev practices        # your standing rules (edit practices.md to change)
dev cache build      # one-time repo digest for this repo (small AI call)
dev sync             # save the agents/skills snapshot for this repo
```

Make sure `.tmp/` is in the repo's `.gitignore`.

## 2. A small ticket (xs/s)

```
dev 101 --dry-run     # see tier, steps, prompts. No AI, no git changes
dev 101               # real run
```

What happens: size is guessed from the issue (free), dev asks for a branch name and creates it
from the base branch, one AI session fixes it, lint and tests run in the shell, you get a commit
message and a PR text. You run the git commands yourself.

Free text also works: `dev "fix typo in readme"` (xs up to 300 characters, else s).
Force a size: `--size xs|s|m|l`. Other model: `--model <m>`.

If you have uncommitted changes, `start` stops. Commit or stash first, or stay on your
current branch with `--branch <current branch>`.

## 3. A medium ticket (m)

```
dev 102 --size m
```

Extra steps: plan (you approve it), implement, self review, docs. The plan always asks you.
Skip plan approval with `--auto-plan` and stage gates with `--auto`; the branch name is still asked.
Pass `--branch <name>` to skip that prompt (required when running without a terminal).
Gate keys: `c` continue, `r` rerun, `n` note and rerun, `o` open folder, `d` diff stat, `q` quit.

## 4. A big ticket (l)

```
dev 103 --size l
dev 103 --plan .tmp/my-plan.md --step R4
```

- Adds a refine step. Every step starts a fresh session and reads digests.
- With `--plan` and `--step` it does exactly one step of your local plan.
- Only `l` can draft recipes (see 7).

Resume or partial runs: `--from <step>`, `--to <step>`, `--only <step>`. Steps keep their order.
Check progress: `dev status 103`.

## 5. Add context

- `--note "text"` one-off hint for the AI.
- `--practices file.md` one-off extra rules.
- `.tmp/` is digested once and reused (`--ctx <dir>` for another folder).
- `--build` also runs the build in the check step.
- Repo-specific rules: `<repo>/.dev/practices.md`, `<repo>/.dev/tiers.conf`, `<repo>/.dev/dev.conf`.

## 6. Review a PR

```
dev review 42 --timebox 20
```

Writes `.tmp/pr-42/review.md`. The prompt asks for gh read commands only; nothing is posted by dev.

## 7. Recipes

After an `l` run:

```
dev recipes list --all         # drafts appear here
dev recipes show <name>
dev recipes promote <name>     # you vouch for it
```

Later xs/s/m runs see matching active recipes as one-line hints.
Bad ones fall back to drafts on their own. `dev cache clear` keeps recipes.

## 8. Costs and tuning

```
dev stats                      # time, credits, green/red per size and step
dev tune                       # suggestions only; you edit tiers.conf
```

Credits are per step, including the background digest and notes calls.
`tune` needs about 10 runs to say anything useful.

## 9. When agents or skills change

```
dev sync        # shows added/removed/renamed, updates this repo's snapshot
dev inventory   # new match per step
```

Pin a step to a specific agent or skill in `~/.config/dev/dev.conf` or `<repo>/.dev/dev.conf`
(`ROLE_<role>_agent`, `ROLE_<role>_skills`; the role of selfreview is `review`).

## 10. Learn from history

```
dev learn       # suggests lines for practices.md from past sessions in this repo. Prints only.
```

## 11. Change prompts

Write `~/.config/dev/prompts/<step>.md` (or `<repo>/.dev/prompts/<step>.md`) to replace a built-in
prompt. It stays frozen until you delete it; `dev doctor` lists such overrides.
Cache tools: `dev cache status|refresh|show|clear`.

## Safety recap

- The AI cannot run git commands that change git state (commit, push, add, checkout, switch,
  reset, restore, clean, stash, branch, merge, rebase, tag, ...).
- The AI may use gh; the prompts ask it to only read.
- Scratch files stay in `<repo>/.tmp/`. Everything outside the repo: `~/.config/dev/`.
