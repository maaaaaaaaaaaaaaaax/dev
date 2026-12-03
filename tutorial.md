# dev tutorial

Step by step, every feature once. Reference: `README.md`.
dev never commits or pushes; the AI cannot change git state (commit, push, checkout, reset, ...).

dev always works on the git repo you are in, with that repo's `.github` agents and skills,
whichever agent CLI you use:

```
cd ~/code/web-app && dev doctor      # web-app, with its own skills
cd ~/code/api && dev doctor          # api, with its own skills
```

## 1. First time (per machine, then per repo)

```
dev init             # optional: editable copies of the defaults in ~/.config/dev
cd <your repo>
dev doctor           # tools, backend, repo, config, agents/skills found
dev inventory        # which agents/skills fill which step
dev practices        # your standing rules (edit practices.md to change)
dev cache build      # one-time repo digest for this repo (small AI call)
```

Make sure `.tmp/` is in the repo's `.gitignore`.

## 2. Pick the agent CLI

```
dev 101 --backend claude        # this run with Claude Code
dev 101 --backend copilot       # this run with Copilot
```

To make it stick, put `backend: claude` in `~/.config/dev/dev.yaml` (your machine) or
`<repo>/.dev/dev.yaml` (the repo). Without a setting dev takes the first CLI it finds.
Models per backend: `tiers: { xs: { model: { claude: haiku, copilot: claude-haiku-4.5 } } }`.

## 3. A small ticket (xs/s)

```
dev 101 --dry-run     # see tier, steps, prompts, agent commands. No AI, no git changes
dev 101               # real run
```

What happens: size is guessed from the issue (free), dev asks for a branch name and creates it
from the base branch (without upstream, so your first push needs `git push -u origin <branch>`),
one AI session fixes it, lint and tests run in the shell, you get a commit message and a PR text.
You run the git commands yourself.

Free text also works: `dev "fix typo in readme"` (xs up to 300 characters, else s).
Force a size: `--size xs|s|m|l`. Other model: `--model <m>`.

Stacked branches: run dev while on a feature branch and the new branch starts from that
branch instead of main. Diffs, checks, the self review and the handoff (`gh pr create --base
<parent>`) then compare against the parent. On main it starts from the fresh `origin/main`.

If you have uncommitted changes, `start` stops. Commit or stash first, or stay on your
current branch with `--branch <current branch>`.

## 4. Look into a session

After every AI stage dev prints a line like

```
[dev] session: cd /path/to/repo && claude --resume 6f1c...
```

At the gate press `j` to jump into that session, look around or steer the agent, then exit the
agent to come back to the gate. `handoff.md` lists all sessions of the run with their resume
commands, so you can also open them later.

## 5. A medium ticket (m)

```
dev 102 --size m
```

Extra steps: plan (you approve it), implement, self review, docs. The plan always asks you.
The self review runs in a fresh session and has its own line in `handoff.md`.
The plan starts with a short `## Done when` list. The self review ticks each line with evidence
(or writes `not done:` with a reason) in `review.md`; it fails while a line is unmarked, and the
list ends up in `pr.md`.
Skip plan approval with `--auto-plan` and stage gates with `--auto`; the branch name is still asked.
Pass `--branch <name>` to skip that prompt (required when running without a terminal).
Gate keys: `c` continue, `r` rerun, `n` note and rerun, `j` jump into the session,
`o` open folder, `d` diff stat, `q` quit.

## 6. A big ticket (l)

```
dev 103 --size l
dev 103 --plan .tmp/my-plan.md --step R4
```

- Adds a refine step. Every step starts a fresh session and reads digests.
- With `--plan` and `--step` it does exactly one step of your local plan.

Resume or partial runs: `--from <step>`, `--to <step>`, `--only <step>`. Steps keep their order.
Check progress: `dev status 103`.

## 7. Add context

- `--note "text"` one-off hint for the AI.
- `--practices file.md` one-off extra rules.
- `.tmp/` is digested once and reused (`--ctx <dir>` for another folder).
- `--build` also runs the build in the check step.
- Repo-specific rules: `<repo>/.dev/practices.md`, `<repo>/.dev/dev.yaml`.

## 8. Review a PR

```
dev review 42 --timebox 20
```

Writes `.tmp/pr-42/review.md`. The prompt asks for gh read commands only; nothing is posted by dev.

## 9. Costs

```
dev stats                      # time and cost per backend, size and step
```

Copilot reports credits, Claude reports USD; stats keep them apart.

## 10. When agents or skills change

```
dev inventory   # new match per step
```

Pin a step to a specific agent or skill in `dev.yaml`
(`roles: { review: { agent: reviewer, skills: [code-review] } }`; the role of selfreview is `review`).

## 11. Change prompts

Write `~/.config/dev/prompts/<step>.md` (or `<repo>/.dev/prompts/<step>.md`) to replace a built-in
prompt. It stays frozen until you delete it; `dev doctor` lists such overrides.
An override of `plan`, `selfreview` or `pr` needs the `## Done when` rules of the built-in prompt;
without a list in the plan nothing is checked.
Cache tools: `dev cache status|refresh|show|clear`.

## Safety recap

- The AI cannot run git commands that change git state (commit, push, add, checkout, switch,
  reset, restore, clean, stash, branch, merge, rebase, tag, ...), with either backend.
- If a stage still moves HEAD, the branch or a remote ref (a push, a fetch), it ends with a
  warning and exit 1. Check the repo before you continue.
- The AI may use gh; the prompts ask it to only read.
- Scratch files stay in `<repo>/.tmp/`. Everything outside the repo: `~/.config/dev/`.
