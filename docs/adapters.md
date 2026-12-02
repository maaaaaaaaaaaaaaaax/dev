# Adapters

`dev` drives an agent CLI through an adapter in `src/adapters/`. An adapter only builds command
lines and parses output; `dev` itself spawns the process. Every stage is a normal CLI session,
so you can resume it yourself with the command `dev` prints.

Both adapters run in the repo where `dev` is executed and use its `.github/agents` and
`.github/skills`.

Checked against: GitHub Copilot CLI 1.0.119, Claude Code 2.1.334.

| Need | Copilot (`copilot`) | Claude Code (`claude`) |
|---|---|---|
| Headless prompt | `-p <prompt>` | `-p <prompt>` |
| Interactive with first prompt | `-i <prompt>` | `<prompt>` as argument, no `-p` |
| Working directory | `-C <dir>` (dev also sets cwd) | process cwd |
| Extra directories | `--add-dir <dir>` | `--add-dir <dir>` |
| New named session | `--name <name>` | `--session-id <uuid>` (UUID required) |
| Resume session | `--resume <name>` | `--resume <uuid>` |
| Model | `--model <id>` | `--model <alias or id>` (e.g. `sonnet`) |
| Effort | `--reasoning-effort <level>` | `--effort <low/medium/high/xhigh/max>` |
| Agent | `--agent <id>` (loads `.github/agents/<id>.agent.md`) | not loaded from `.github`; dev inlines the agent file into the prompt |
| Skills | path in prompt ("load and follow SKILL.md") | same |
| Run tools without asking | `--allow-all-tools --no-ask-user` | `--permission-mode bypassPermissions` |
| Deny git writes | `--deny-tool 'shell(git push)'` per verb; deny wins over allow | `--disallowedTools 'Bash(git push:*)'` per verb; deny wins over bypass |
| Deny `git -C <dir> <verb>` | covered by the rule above; Copilot finds the subcommand behind `-C` | not covered by the rule above; needs `Bash(git -C * push*)` per verb |
| Read-only (no file edits) | `--deny-tool write` | `--disallowedTools Edit Write NotebookEdit` |
| Machine-readable output | stats footer on stdout (`AI Credits`, `Tokens`); `--usage-output-file` JSON | `--output-format stream-json --verbose`; final `result` event has `total_cost_usd`, `usage` |
| Transcript | `--share <stage>.session.md` | raw stream in `<stage>.out`; the session itself via `claude --resume` |
| Cost unit | credits (session total, dev logs the difference per stage) | USD per call |

The `-C` rule for Claude Code was found by trying it: `Bash(git -C * push:*)` blocks nothing and
`Bash(git -C * push *)` lets a bare `git -C <dir> push` through. The rule matches on text, so a
read like `git -C <dir> log --grep push` is denied as well.

## Adding a tool

Create `src/adapters/<tool>.ts` implementing `AgentAdapter` from `src/adapters/adapter.ts`,
add it to the `adapters` list in `src/adapters/index.ts`, extend the safety test in
`test/adapters.test.ts`, and add its column to the table above.
