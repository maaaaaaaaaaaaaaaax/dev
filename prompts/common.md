Task: {{what}} in {{repo}} (tier {{tier}}, stage {{stage}}).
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
{{digest_rule}}
