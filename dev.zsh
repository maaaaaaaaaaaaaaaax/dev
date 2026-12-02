#!/usr/bin/env zsh
# dev - project-agnostic semi-automatic development pipeline (experimental, local-only)
# Runs on the git repo of the current directory and uses that repo's .github agents/skills.
# Docs: README.md and tutorial.md next to this file. The AI cannot commit, push or rewrite git state.

DEV_SRC=${${(%):-%x}:A:h}
DEV_HOME=${DEV_HOME:-$HOME/.config/dev}

typeset -gA DV_V DV_SESS_CREDITS
typeset -ga DV_DENY_GIT DV_STAGE_ORDER

# Copilot matches only the first subcommand, so one rule per git subcommand.
DV_DENY_GIT=()
() {
  local c
  for c in push commit add rm stash reset rebase merge tag checkout switch restore clean branch \
    cherry-pick revert am worktree update-ref; do
    DV_DENY_GIT+=(--deny-tool="shell(git $c)")
  done
}

DV_STAGE_ORDER=(start refine plan implement work check selfreview docs handoff pr release)

# ---------- small helpers ----------
_dv_say() { print -r -- "[dev] $*" }
_dv_warn() { print -r -- "[dev] WARN: $*" >&2 }
_dv_die() { print -r -- "[dev] ERROR: $*" >&2; return 1 }
_dv_hash() { shasum | cut -c1-12 }
_dv_lc() { print -r -- "${(L)1}" }

_dv_set_project() {
  local project_dir=${1:-$PWD} root
  root=$(git -C "$project_dir" rev-parse --show-toplevel 2>/dev/null) ||
    { _dv_die "not a git repo: $project_dir"; return 1; }
  DV_REPO=$root
  DEV_REPO=$root
  DEV_REMOTE_SLUG=$(_dv_remote_slug)
  DEV_BASE_BRANCH=$(_dv_default_branch)
  [[ -n $(git -C $DV_REPO remote 2>/dev/null | grep -x origin) ]] &&
    DEV_BASE_REF=origin/$DEV_BASE_BRANCH || DEV_BASE_REF=$DEV_BASE_BRANCH
  _dv_cache_claim
}

# cache dirs are keyed by folder name; remember the path and warn on a clash
_dv_cache_claim() {
  local d=$(_dv_cache_dir) owner
  [[ -d $DEV_HOME ]] || return 0
  if [[ -f $d/repo-path ]]; then
    owner=$(<$d/repo-path)
    [[ $owner == $DV_REPO ]] || _dv_warn "cache $d belongs to $owner; this repo shares it (same folder name)"
  else
    mkdir -p $d && print -r -- $DV_REPO > $d/repo-path
  fi
  return 0
}

# base for "what this branch changed": merge-base with the base ref, else the ref itself
_dv_base() {
  git -C $DV_REPO merge-base $DEV_BASE_REF HEAD 2>/dev/null || print -r -- $DEV_BASE_REF
}

# reset every per-run variable so nothing leaks from a previous run in this shell
_dv_reset_run() {
  DV_SIZE=auto; DV_FROM=""; DV_TO=""; DV_ONLY=""; DV_AUTO=0; DV_AUTO_PLAN=0
  DV_INTERACTIVE=0; DV_MODEL=""; DV_EFFORT=""; DV_EFFORT_FORCED=""; DV_PLAN=""; DV_STEP=""
  DV_BRANCH=""; DV_NOTE=""; DV_PRACTICES_EXTRA=""; DV_BUILD=0; DV_DRY=0; DV_CTX=.tmp
  DV_SESSION_STARTED=0; DV_TASK=""; DV_TITLE=""; DV_LABELS=""; DV_BODY=""; DV_BODYLEN=0
  DV_ISSUE=""; DV_ISSUE_KIND=""; DV_TIER=""; DV_AUTO_TIER=""; DV_FORCED=0; DV_CHECK=""
  DV_RETRIES=0; DV_REC_USED=""; DV_REC_AVAIL=""; DV_RUN=""; DV_DIR=""; DV_END=""
  DV_ROLE_AGENT=""; DV_ROLE_SKILLS=""
  DV_V=(); DV_SESS_CREDITS=()
}

_dv_default_branch() {
  local branch
  branch=$(git -C $DV_REPO symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null)
  branch=${branch#origin/}
  if [[ -z $branch ]]; then
    for branch in main master trunk; do
      git -C $DV_REPO show-ref --verify --quiet refs/heads/$branch ||
        git -C $DV_REPO show-ref --verify --quiet refs/remotes/origin/$branch && { print -r -- $branch; return; }
    done
    branch=$(git -C $DV_REPO branch --show-current)
  fi
  print -r -- ${branch:-main}
}

_dv_usage() {
  cat <<'EOF'
dev - semi-automatic dev pipeline for the git repo you are in (local-only, never pushes)

  dev <issue|"task text"> [options]   run the pipeline
  dev review <pr> [--timebox <min>]   review a PR (read-only)
  dev status <issue>                  show state + artifacts
  dev init                            seed ~/.config/dev (never overwrites)
  dev practices                       print effective standing rules
  dev inventory                       agents/skills found and the role each fills
  dev sync                            diff agents/skills vs last snapshot, then update it
  dev cache build|refresh|status|show|clear [repo|ctx|<pkg>|--all]
  dev stats                           time/credits per tier and stage
  dev tune [--since 30d]              suggest tiers.conf changes from runs.log (prints only)
  dev recipes list [--all]|show|promote|reject|demote|prune|verify <name>
                                         command recipes drafted by l runs; you decide
  dev learn                           mine past sessions for practice suggestions
  dev doctor                          check tools, repo, config

Options:
  --size auto|xs|s|m|l   tier (default auto)    --from/--to/--only <stage>   --auto  --auto-plan
  --interactive          run AI stages in copilot -i   --model <m>   --effort <level>
  --plan <file> --step <id>   use a local plan file   --branch <name> (skip branch prompt)   --note "<text>"
  --practices <file>     extra rules for this run   --build   --dry-run
  --repo <path>          use this repo instead of the current directory

Repo overrides live in <repo>/.dev/ (practices, prompts, tiers.conf, dev.conf, recipes).

Stages: start refine plan implement work check selfreview docs handoff pr release
EOF
}

# ---------- config lookup ----------
# Order: <repo>/.dev/<rel>  >  ~/.config/dev/<rel>
_dv_lookup() {
  local rel=$1
  if [[ -n ${DV_REPO:-} && -f $DV_REPO/.dev/$rel ]]; then REPLY=$DV_REPO/.dev/$rel; return 0; fi
  if [[ -f $DEV_HOME/$rel ]]; then REPLY=$DEV_HOME/$rel; return 0; fi
  REPLY=""; return 1
}

_dv_default_practices() {
  cat <<'EOF'
- No inline code comments unless a line truly needs clarification. Clean, simple, readable code.
- Smallest change that fully solves the task. No unrelated refactors.
- Test first when behavior is testable. Run the narrowest check that can fail.
- Document decisions persistently in repo docs when behavior or architecture changes.
- Never mention scratch/plan item names from .tmp (e.g. W02, R4) in repo docs or code.
- ASCII only in text output. Concise answers. No praise, no filler.
- Scratch files only in the artifact dir inside .tmp/. Never stage, commit or push.
- On merge conflicts prefer the changes from the base branch.
- PR text: short and simple, follow .github/pull_request_template.md if the repo has one.
- Report results in simple language. Explain findings plainly.
- Draft issues and PR text locally; never post them without explicit instruction.
EOF
}

_dv_default_tiers() {
  cat <<'EOF'
# Sourced by zsh. Edit freely. Empty model = copilot default.
# Example cheap model: TIER_xs_MODEL=claude-haiku-4.5
TIER_xs_STAGES="start work check handoff pr"
TIER_s_STAGES="start work check handoff pr"
TIER_m_STAGES="start plan implement check selfreview docs handoff pr"
TIER_l_STAGES="start refine plan implement check selfreview docs handoff pr"
TIER_xs_MODEL=""; TIER_s_MODEL=""; TIER_m_MODEL=""; TIER_l_MODEL=""
TIER_xs_EFFORT=low; TIER_s_EFFORT=low; TIER_m_EFFORT=medium; TIER_l_EFFORT=medium
STAGE_plan_EFFORT=high
STAGE_selfreview_EFFORT=high
# Size classification thresholds (body length in characters)
SIZE_BUG_XS_MAX=800
SIZE_TECH_S_MAX=1500
SIZE_L_MIN=3500
# Fix-loop attempts after failing lint/test
CHECK_RETRIES=2
EOF
}

_dv_default_conf() {
  cat <<'EOF'
# Sourced by zsh. Role overrides and keywords (all optional).
# Pin an agent/skills to a stage by id (agent file basename before .agent.md, skill dir name):
#   ROLE_plan_agent=planning
#   ROLE_plan_skills="planning"
# Change what keywords a stage looks for in agent/skill names and descriptions:
#   ROLE_KW_plan="plan"
EOF
}

_dv_init() {
  mkdir -p $DEV_HOME/prompts $DEV_HOME/cache
  local f
  [[ -f $DEV_HOME/practices.md ]] || { _dv_default_practices > $DEV_HOME/practices.md; _dv_say "created practices.md" }
  [[ -f $DEV_HOME/tiers.conf ]] || { _dv_default_tiers > $DEV_HOME/tiers.conf; _dv_say "created tiers.conf" }
  [[ -f $DEV_HOME/dev.conf ]] || { _dv_default_conf > $DEV_HOME/dev.conf; _dv_say "created dev.conf" }
  _dv_say "config in $DEV_HOME (existing files untouched)"
  _dv_say "prompts are built in; to override one, put prompts/<stage>.md in $DEV_HOME or <repo>/.dev/"
}

_dv_load_conf() {
  # forget settings from an earlier run (possibly another repo), then: defaults < home < repo
  unset -m 'ROLE_*' 'STAGE_*' 'TIER_*' 'SIZE_*' 'CHECK_RETRIES'
  eval "$(_dv_default_tiers)"
  [[ -f $DEV_HOME/tiers.conf ]] && source $DEV_HOME/tiers.conf
  [[ -n ${DV_REPO:-} && -f $DV_REPO/.dev/tiers.conf ]] && source $DV_REPO/.dev/tiers.conf
  [[ -f $DEV_HOME/dev.conf ]] && source $DEV_HOME/dev.conf
  [[ -n ${DV_REPO:-} && -f $DV_REPO/.dev/dev.conf ]] && source $DV_REPO/.dev/dev.conf
  return 0
}

_dv_practices() {
  local stage=${1:-} out="" f
  if _dv_lookup practices.md; then out=$(<$REPLY); else out=$(_dv_default_practices); fi
  if [[ -n $stage ]] && _dv_lookup practices.$stage.md; then out+=$'\n'$(<$REPLY); fi
  [[ -n ${DV_PRACTICES_EXTRA:-} && -f $DV_PRACTICES_EXTRA ]] && out+=$'\n'$(<$DV_PRACTICES_EXTRA)
  print -r -- "$out"
}

# ---------- prompt templates ----------
_dv_tpl_builtin() {
  case $1 in
  common) cat <<'EOF'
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
EOF
  ;;
  refine) cat <<'EOF'
{{common}}

Stage refine: find gaps in the issue using the code. Write prioritized open questions and assumptions to {{dir}}/refine.md. Do not ask me anything interactively. Max 40 lines.
EOF
  ;;
  plan) cat <<'EOF'
{{common}}

Stage plan: research the code and write an implementation plan to {{dir}}/plan.md. Do not change code.
Format: short problem statement, then a "## Steps" section with one line per step exactly as "- [ ] S1: <title>" (small, independently verifiable, test intent included), then "## Risks".
Keep it as small as the task allows.
EOF
  ;;
  implement) cat <<'EOF'
{{common}}

Stage implement. {{plan_src}}
{{step_rule}}
Implement test-first where meaningful, then run the narrowest check that can fail. Mark finished steps "- [x]" in the plan file only if it lives in {{dir}}. Update docs that the change affects in the same work.
Finish with: files changed, checks run, open items.
EOF
  ;;
  work) cat <<'EOF'
{{common}}

Stage work (small task, one pass): understand the issue, find the code via the digests, fix it test-first, run the narrowest check, update directly related docs. Then do a short self review of your own diff and fix what you find. No plan document needed.
Also write {{dir}}/summary.md: 2-4 plain-language lines on what changed and why (used for the PR text).
Finish with: files changed, checks run, open items.
EOF
  ;;
  selfreview) cat <<'EOF'
{{common}}

Stage selfreview: review the current diff against the project's base branch (git diff, read-only). Check correctness, scope creep, tests, repo conventions, and leftover comments or debug code. Write findings (priority ordered, with file:line) to {{dir}}/review.md, then fix every high/medium finding and list what you fixed.
EOF
  ;;
  docs) cat <<'EOF'
{{common}}

Stage docs: update repo documentation that the change affects (README, architecture, how-to, changelog entry per the changelog skill if one exists, ADR only if a real decision was made). If none needed, write one line to {{dir}}/docs.md saying why.
EOF
  ;;
  pr) cat <<'EOF'
{{common}}

Stage pr: refine the PR skeleton at {{dir}}/pr.md into a short, simple, review-ready PR description following .github/pull_request_template.md. Include how to test. Write the result to {{dir}}/pr.md. Do NOT create or post the PR.
EOF
  ;;
  release) cat <<'EOF'
{{common}}

Stage release: prepare the release-branch update described in the user note, using the release skill if one exists. Prepare locally only. Do not push. Print the exact commands the user must run to commit and push.
EOF
  ;;
  recipes) cat <<'EOF'
Stage recipes (deep runs only). Below is what happened in this run. Propose at most 2 reusable command recipes that save a future small task from exploring: a command or short command sequence that you saw run green in THIS run (for example run one test file, compare two files, regenerate a fixture, run a package script with a filter).
Skip: plain pnpm lint/test/build, anything specific to this issue, anything not seen working.
Existing recipes (do not repeat):
{{existing}}

Output exactly NONE, or 1-2 blocks separated by a line containing only @@@. Each block is:
---
name: kebab-case-name
title: one line, max 90 chars
when: one line trigger, when a future task needs this
scope: package path such as packages/extensions/x, or repo
---
## Command
(one fenced code block, repo-relative paths only)
## Expected output
(1-3 lines)
## Notes
(max 5 lines)
Max 28 lines per block. ASCII. No preamble. No secrets, no absolute paths, no git or gh write commands.

Handoff digest:
{{digest_txt}}

Summary:
{{summary_txt}}

Check log tail:
{{check_txt}}
EOF
  ;;
  fixfail) cat <<'EOF'
{{common}}

Stage fix: checks failed. Fix the cause in the code (not by weakening tests or lint). Failing output tail:
{{fail_tail}}
EOF
  ;;
  review) cat <<'EOF'
{{common}}

Mode review of PR {{pr}} (read-only). Use gh read commands only (gh pr view, gh pr diff, gh pr checks). {{timebox}}
Compare against the plan/context digests above. Output a prioritized, evidence-backed review (file:line) to {{dir}}/review.md: blockers, important, nits. Do not post comments or reviews.
EOF
  ;;
  esac
}

_dv_tpl() {
  local name=$1
  if _dv_lookup prompts/$name.md; then REPLY=$(<$REPLY); else REPLY=$(_dv_tpl_builtin $name); fi
}

_dv_fill() {
  local t=$1 k pass
  for pass in 1 2; do
    for k in ${(k)DV_V}; do t=${t//\{\{$k\}\}/${DV_V[$k]}}; done
  done
  REPLY=$t
}

# ---------- inventory + role resolver ----------
typeset -gA DV_ROLE_KW_DEFAULT
DV_ROLE_KW_DEFAULT=(
  start "start-issue kickoff"
  refine "refin"
  plan "plan"
  implement "implement"
  review "review"
  docs "changelog adr-"
  pr "pr-creation pull-request create-pr"
  release "release"
  work "tdd"
)

_dv_stage_role() {
  case $1 in
    work) print work ;;
    implement) print implement ;;
    selfreview|review) print review ;;
    plan|refine|docs|pr|release|start) print $1 ;;
    *) print "" ;;
  esac
}

_dv_fm() { # file key
  awk -v k="$2" '/^---[ \t]*$/{f++; if(f==2) exit; next} f==1 { if(fold){ if($0 ~ /^[ \t]+/){sub(/^[ \t]+/,""); v=v" "$0; next} else {print v; exit} } if(index($0,k":")==1){sub("^"k":[ \t]*",""); if($0==">"||$0=="|"){fold=1; v=""; next} gsub(/^["\x27]|["\x27]$/,""); print; exit} } END{if(fold && v!="") print v}' "$1"
}

# prints "kind<TAB>id<TAB>name<TAB>path<TAB>desc" per agent/skill
_dv_scan() {
  setopt local_options null_glob
  local f id
  for f in $DV_REPO/.github/agents/*.agent.md; do
    id=${${f:t}%.agent.md}
    print -r -- "agent"$'\t'"$id"$'\t'"$(_dv_fm $f name)"$'\t'"$f"$'\t'"$(_dv_fm $f description)"
  done
  for f in $DV_REPO/.github/skills/*/SKILL.md; do
    id=${${f:h}:t}
    print -r -- "skill"$'\t'"$id"$'\t'"$(_dv_fm $f name)"$'\t'"$f"$'\t'"$(_dv_fm $f description)"
  done
}

# sets DV_ROLE_AGENT, DV_ROLE_SKILLS (space separated "id(path)")
_dv_resolve() {
  local stage=$1 role kws kw
  role=$(_dv_stage_role $stage)
  DV_ROLE_AGENT=""; DV_ROLE_SKILLS=""
  [[ -z $role ]] && return 0
  local pin_a=${(P)${:-ROLE_${role}_agent}} pin_s=${(P)${:-ROLE_${role}_skills}}
  kws=${(P)${:-ROLE_KW_${role}}}
  [[ -z $kws ]] && kws=${DV_ROLE_KW_DEFAULT[$role]}
  local line kind id name spath desc best_a="" best_as=0 sc
  local -a skill_scores
  while IFS=$'\t' read -r kind id name spath desc; do
    [[ -z $id ]] && continue
    sc=0
    local head=${(L)id}" "${(L)name} dl=${(L)desc}
    # a skill/agent named exactly like the stage or role wins (e.g. skill "pr" for stage pr)
    [[ ${(L)id} == ($stage|$role) || ${(L)name} == ($stage|$role) ]] && (( sc += 10 ))
    for kw in ${=kws}; do
      [[ ${(L)id}" "${(L)name} == *${kw}* ]] && (( sc += 3 ))
      [[ ${(L)desc} == *${kw}* ]] && (( sc += 1 ))
    done
    (( sc == 0 )) && continue
    [[ $kind == skill ]] && (( sc < 3 )) && continue
    if [[ $kind == agent ]]; then
      (( sc > best_as )) && { best_as=$sc; best_a=$id }
    else
      skill_scores+=("$sc:$id($spath)")
    fi
  done < <(_dv_scan)
  DV_ROLE_AGENT=$best_a
  local -a top=(${(On)skill_scores})
  DV_ROLE_SKILLS=${(j: :)top[1,2]}
  DV_ROLE_SKILLS=${DV_ROLE_SKILLS//[0-9]#:/}
  [[ -n $pin_a ]] && DV_ROLE_AGENT=$pin_a
  if [[ -n $pin_s ]]; then
    local s sp out=""
    for s in ${=pin_s}; do
      sp=$(_dv_scan | awk -F'\t' -v i="$s" '$1=="skill" && $2==i {print $4; exit}')
      out+="$s($sp) "
    done
    DV_ROLE_SKILLS=${out% }
  fi
}

_dv_roles_text() {
  _dv_resolve $1
  local out=""
  [[ -n $DV_ROLE_AGENT ]] && out+="- agent: $DV_ROLE_AGENT"$'\n'
  [[ -n $DV_ROLE_SKILLS ]] && out+="- skills (load and follow SKILL.md): $DV_ROLE_SKILLS"$'\n'
  [[ -z $out ]] && out="- none matched; follow AGENTS.md and the repo instruction files"$'\n'
  print -rn -- "$out"
}

_dv_inventory() {
  local stage
  _dv_say "agents and skills:"
  _dv_scan | awk -F'\t' '{printf "  %-6s %-24s %s\n",$1,$2,substr($5,1,70)}'
  _dv_say "role -> resolution:"
  for stage in start refine plan implement selfreview docs pr release; do
    _dv_resolve $stage
    printf "  %-11s agent=%-18s skills=%s\n" $stage "${DV_ROLE_AGENT:--}" "${DV_ROLE_SKILLS:--}"
  done
}

_dv_snapshot_text() {
  local kind id name spath desc stage
  while IFS=$'\t' read -r kind id name spath desc; do
    [[ -z $id ]] && continue
    print -r -- "$kind|$id|$(print -rn -- "$desc" | _dv_hash)"
  done < <(_dv_scan) | sort
  for stage in start refine plan implement selfreview docs pr release; do
    _dv_resolve $stage
    print "role|$stage|${DV_ROLE_AGENT:--}|${DV_ROLE_SKILLS//\(*([^ ])\)/}"
  done
}

# $1 = yes to update the snapshot
_dv_sync() {
  local snap=$(_dv_cache_dir)/inventory.snapshot new changed=0 l k
  mkdir -p ${snap:h}
  new=$(_dv_snapshot_text)
  if [[ ! -f $snap ]]; then
    if [[ $1 == yes ]]; then print -r -- "$new" > $snap; _dv_say "snapshot created"; else _dv_say "no snapshot yet (run: dev sync)"; fi
    return 0
  fi
  local old=$(<$snap)
  typeset -A om nm
  for l in ${(f)old}; do [[ $l == role\|* ]] || om[${l%|*}]=${l##*|}; done
  for l in ${(f)new}; do [[ $l == role\|* ]] || nm[${l%|*}]=${l##*|}; done
  local -a gone fresh
  for k in ${(k)om}; do [[ -z ${nm[$k]:-} ]] && gone+=($k); done
  for k in ${(k)nm}; do [[ -z ${om[$k]:-} ]] && fresh+=($k); done
  local g f renamed
  for g in $gone; do
    renamed=""
    for f in $fresh; do
      [[ ${nm[$f]} == ${om[$g]} && ${g%%|*} == ${f%%|*} ]] && { renamed=$f; break }
    done
    if [[ -n $renamed ]]; then _dv_say "renamed: ${g#*|} -> ${renamed#*|}"; fresh=(${fresh:#$renamed})
    else _dv_say "removed: $g"; fi
    changed=1
  done
  for f in $fresh; do _dv_say "added: $f"; changed=1; done
  for k in ${(k)om}; do [[ -n ${nm[$k]:-} && ${nm[$k]} != ${om[$k]} ]] && { _dv_say "description changed: $k"; changed=1 }; done
  local oldr=$(print -r -- "$old" | grep '^role|') newr=$(print -r -- "$new" | grep '^role|')
  if [[ $oldr != $newr ]]; then
    changed=1
    _dv_say "role resolution changed (check stages still pick the right agent/skill):"
    diff <(print -r -- "$oldr") <(print -r -- "$newr") | grep '^[<>]' | sed 's/^/  /'
  fi
  (( changed )) || _dv_say "agents/skills unchanged since last snapshot"
  if [[ $1 == yes ]]; then print -r -- "$new" > $snap; _dv_say "snapshot updated"; fi
  return 0
}

# ---------- cache ----------
_dv_cache_dir() { print -r -- "$DEV_HOME/cache/${DV_REPO:t}" }

_dv_repo_key() {
  { git -C $DV_REPO rev-parse HEAD:.github HEAD:AGENTS.md 2>/dev/null; ls $DV_REPO/packages $DV_REPO/packages/extensions 2>/dev/null } | _dv_hash
}

_dv_ctx_key() {
  [[ -d $DV_REPO/$DV_CTX ]] || { print ""; return }
  local list
  list=$(find $DV_REPO/$DV_CTX -type f \( -name '*.md' -o -name '*.json' -o -name '*.txt' \) -not -path '*/issue-*' -not -path '*/pr-*' -not -path '*/.dev/*' -exec stat -f '%N %z %m' {} + 2>/dev/null | sort)
  [[ -z $list ]] && { print ""; return }
  print -r -- "$list" | _dv_hash
}

_dv_pkg_key() { git -C $DV_REPO rev-parse HEAD:$1 2>/dev/null }

# credits from a --usage-output-file JSON (first numeric value under a key containing "credit")
_dv_usage_credits() {
  [[ -s $1 ]] || { print -- "-"; return }
  python3 -c '
import json, sys
def find(o):
    if isinstance(o, dict):
        for k, v in o.items():
            if "credit" in k.lower() and isinstance(v, (int, float)):
                return v
        for v in o.values():
            r = find(v)
            if r is not None:
                return r
    elif isinstance(o, list):
        for v in o:
            r = find(v)
            if r is not None:
                return r
try:
    r = find(json.load(open(sys.argv[1])))
except Exception:
    r = None
print("-" if r is None else round(r, 2))
' $1 2>/dev/null || print -- "-"
}

# background AI call: read-only (no file writes, no git writes), response captured to a file,
# cost logged as its own row. args: outfile prompt label
_dv_ai_capture() {
  local out=$1 prompt=$2 label=${3:-capture} tmp=$(mktemp) usage=$(mktemp)
  local -a args=(-C $DV_REPO -s --allow-all-tools --no-ask-user --deny-tool='write' $DV_DENY_GIT)
  [[ -n ${DV_MODEL:-} ]] && args+=(--model $DV_MODEL)
  args+=(--reasoning-effort low --usage-output-file $usage)
  if (( DV_DRY )); then _dv_say "dry-run: copilot capture ($label) ${(q)args} -> $out"; rm -f $tmp $usage; return 0; fi
  local t0=$SECONDS
  copilot -p "$prompt" $args > $tmp 2>/dev/null
  local rc=$?
  _dv_log_row $label $(( SECONDS - t0 )) $rc "$(_dv_usage_credits $usage)" -
  rm -f $usage
  if (( rc == 0 )) && [[ -s $tmp ]]; then mv $tmp $out; else rm -f $tmp; return 1; fi
}

_dv_cache_repo_build() {
  local d=$(_dv_cache_dir) key=$(_dv_repo_key) tmp
  mkdir -p $d
  _dv_say "building repo digest (one-time per repo state)"
  tmp=$(mktemp)
  _dv_ai_capture $tmp "Read AGENTS.md, .github/instructions/*, the architecture docs (if any) and the package.json files. Output ONLY markdown, max 120 lines, ASCII: (1) package map: path - purpose, (2) per package: lint/test/build commands, (3) key coding/testing/architecture conventions, (4) git/PR/commit rules and forbidden actions, (5) where tests live. No preamble. Do not list agents/skills (added separately)." cache-repo || { _dv_warn "repo digest build failed"; rm -f $tmp; return 1; }
  (( DV_DRY )) && return 0
  { print "<!-- built-from: $key -->"; cat $tmp } > $d/repo-digest.md
  rm -f $tmp
  _dv_say "wrote $d/repo-digest.md"
}

_dv_cache_ctx_build() {
  local d=$(_dv_cache_dir) key=$(_dv_ctx_key) tmp
  [[ -z $key ]] && return 0
  mkdir -p $d/ctx
  tmp=$(mktemp)
  _dv_say "digesting $DV_CTX (once per content state)"
  _dv_ai_capture $tmp "Digest every file under $DV_CTX (skip subfolders named issue-* or pr-*, skip images). Output ONLY markdown, max 150 lines, ASCII: per file 2-5 bullets of what matters for implementation, then a list of plan steps with ids and status, then open questions and decisions. No preamble." cache-ctx || { _dv_warn "ctx digest failed"; rm -f $tmp; return 1; }
  (( DV_DRY )) && return 0
  { print "<!-- built-from: $key -->"; cat $tmp } > $d/ctx/$key.md
  rm -f $tmp
  local -a old=($d/ctx/*.md(N.om[4,-1]))
  (( ${#old} )) && rm -f $old
  return 0
}

# prints bullet list of existing cache files relevant for this run
_dv_cache_list() {
  local d=$(_dv_cache_dir) f key out="" p
  [[ -f $d/repo-digest.md ]] && out+="- $d/repo-digest.md"$'\n'
  key=$(_dv_ctx_key)
  [[ -n $key && -f $d/ctx/$key.md ]] && out+="- $d/ctx/$key.md (digest of $DV_CTX)"$'\n'
  [[ -f $DV_DIR/context.md ]] && out+="- $DV_DIR/context.md (issue)"$'\n'
  [[ -f $DV_DIR/digest.md ]] && out+="- $DV_DIR/digest.md (previous stage handoff)"$'\n'
  [[ -f $DV_DIR/plan.md ]] && out+="- $DV_DIR/plan.md"$'\n'
  [[ -n ${DV_PLAN:-} ]] && out+="- $DV_PLAN (local plan)"$'\n'
  setopt local_options null_glob
  for f in $d/pkg/*.md; do
    p=${${f:t}%.md}
    if [[ $p == root ]] || grep -qiE "${p//-/[-/]}" $DV_DIR/context.md 2>/dev/null; then out+="- $f (package notes)"$'\n'; fi
  done
  _dv_rec_index
  [[ -f $DV_DIR/recipes-index.md ]] && out+="- $DV_DIR/recipes-index.md (recipe hints, titles only)"$'\n'
  out+="- inventory: $DV_DIR/inventory.md (agents/skills, regenerated each run)"$'\n'
  print -rn -- "$out"
}

_dv_cache_prepare() { # ensure caches per tier
  local d=$(_dv_cache_dir) key
  mkdir -p $d/pkg $d/ctx
  key=$(_dv_repo_key)
  if [[ ! -f $d/repo-digest.md ]]; then
    case $DV_TIER in
      m|l|review) _dv_cache_repo_build ;;
      *) _dv_warn "no repo digest; xs/s runs without it (dev cache build)" ;;
    esac
  elif ! grep -q "built-from: $key" $d/repo-digest.md; then
    case $DV_TIER in
      l) _dv_warn "repo digest stale, refreshing"; _dv_cache_repo_build ;;
      *) _dv_warn "repo digest stale (using anyway; dev cache refresh repo)" ;;
    esac
  fi
  [[ $DV_TIER == l ]] && _dv_rec_prune
  case $DV_TIER in
    m|l|review)
      key=$(_dv_ctx_key)
      [[ -n $key && ! -f $d/ctx/$key.md ]] && _dv_cache_ctx_build ;;
  esac
  _dv_inventory > $DV_DIR/inventory.md 2>&1
}

_dv_pkg_name() { [[ $1 == . ]] && { print root; return }; local p=${1#packages/}; print -r -- ${p//\//-} }

_dv_cache_writeback() { # m/l only
  [[ $DV_TIER == (m|l) ]] || return 0
  local d=$(_dv_cache_dir) pkg name f old stat tmp nl=$'\n'
  stat=$(git -C $DV_REPO diff --stat $DEV_BASE_REF...HEAD 2>/dev/null; git -C $DV_REPO diff --stat 2>/dev/null)
  for pkg in ${(f)"$(_dv_touched_pkgs)"}; do
    name=$(_dv_pkg_name $pkg); f=$d/pkg/$name.md
    old=""; [[ -f $f ]] && old=$(grep -v '^<!--' $f)
    tmp=$(mktemp)
    _dv_ai_capture $tmp "Package $pkg was just changed (issue $DV_ISSUE). Diff stat:$nl$stat${nl}Handoff digest: $(cat $DV_DIR/digest.md 2>/dev/null)${nl}Existing package notes:$nl$old$nl${nl}Output ONLY new markdown bullets (max 8, ASCII) that a future small bug fix in this package needs to know: entry points, test layout, gotchas, decisions. Skip anything already in the notes. If nothing new, output exactly NONE." pkg-notes || { rm -f $tmp; continue }
    if (( ! DV_DRY )) && ! grep -qx 'NONE' $tmp; then
      [[ -f $f ]] || print "# $pkg notes" > $f
      { grep -v '^<!-- tree:' $f; print ""; print "## $(date +%F) issue $DV_ISSUE"; cat $tmp; print "<!-- tree: $(_dv_pkg_key $pkg) -->" } > $f.new && mv $f.new $f
      _dv_say "cache: notes added to pkg/$name.md"
      (( $(wc -l < $f) > 80 )) && _dv_warn "pkg/$name.md is long; consider: dev cache refresh $name"
    fi
    rm -f $tmp
  done
}

_dv_cache_cmd() {
  local sub=${1:-status} what=${2:-} d f
  DV_DRY=${DV_DRY:-0}
  d=$(_dv_cache_dir)
  case $sub in
    status)
      _dv_say "cache dir: $d"
      [[ -f $d/repo-digest.md ]] && { grep -q "built-from: $(_dv_repo_key)" $d/repo-digest.md && _dv_say "repo digest: fresh" || _dv_say "repo digest: STALE" } || _dv_say "repo digest: missing"
      local k=$(_dv_ctx_key); [[ -n $k && -f $d/ctx/$k.md ]] && _dv_say "ctx digest: fresh ($k)" || _dv_say "ctx digest: missing/stale"
      setopt local_options null_glob
      for f in $d/pkg/*.md; do
        local n=${${f:t}%.md} t=$(grep -o 'tree: [0-9a-f]*' $f | tail -1)
        _dv_say "pkg/$n.md ($(wc -l < $f | tr -d ' ') lines, $t)"
      done ;;
    build|refresh)
      case $what in
        ""|repo) _dv_cache_repo_build ;;
        ctx) _dv_cache_ctx_build ;;
        *) f=$d/pkg/$what.md
           [[ -f $f ]] || { _dv_die "no notes for $what"; return 1 }
           local tmp=$(mktemp)
           _dv_ai_capture $tmp "Compress these package notes to max 50 lines, keep facts, drop duplicates, ASCII, markdown only:"$'\n'"$(cat $f)" cache-compress && { cat $tmp > $f; _dv_say "compressed $f" }
           rm -f $tmp ;;
      esac ;;
    show) cat $d/${what:-repo-digest}.md 2>/dev/null || _dv_die "not found" ;;
    clear)
      if [[ $what == --all ]]; then rm -rf $d && _dv_say "cleared $d (including recipes)"
      else rm -rf $d/repo-digest.md $d/ctx $d/pkg $d/inventory.snapshot && _dv_say "cleared digests and package notes in $d (recipes kept; --all removes them too)"; fi ;;
    *) _dv_usage ;;
  esac
}

# ---------- recipes (drafted by l runs, promoted by you, read as hints) ----------
DV_REC_MAX_DRAFTS=2
DV_REC_MAX_LINES=30
DV_REC_MAX_INDEX=8
DV_REC_DRAFT_DAYS=30

_dv_rec_dir() { print -r -- "$(_dv_cache_dir)/recipes" }

_dv_rec_set() { # file key value (frontmatter only)
  awk -v k="$2" -v v="$3" '/^---[ \t]*$/{f++} f==1 && index($0,k":")==1 {print k": "v; next} {print}' "$1" > "$1.new" && mv "$1.new" "$1"
}

_dv_rec_bump() { local n; n=$(_dv_fm $1 $2); _dv_rec_set $1 $2 $(( ${n:-0} + 1 )) }

# REPLY = path of recipe $1 (drafts, user active, repo active)
_dv_rec_find() {
  local d=$(_dv_rec_dir) f
  for f in $d/active/$1.md $d/drafts/$1.md $DV_REPO/.dev/recipes/$1.md; do
    [[ -f $f ]] && { REPLY=$f; return 0 }
  done
  REPLY=""; return 1
}

_dv_rec_state() { # path -> active|draft|team
  case $1 in
    */active/*) print active ;; */drafts/*) print draft ;; *) print team ;;
  esac
}

_dv_rec_files() { # kinds: active|drafts|all
  local d=$(_dv_rec_dir); setopt local_options null_glob
  local -a a
  case $1 in
    active) a=($d/active/*.md $DV_REPO/.dev/recipes/*.md) ;;
    drafts) a=($d/drafts/*.md) ;;
    *) a=($d/active/*.md $d/drafts/*.md $DV_REPO/.dev/recipes/*.md) ;;
  esac
  (( ${#a} )) && print -rl -- $a
  return 0
}

# returns 0 when file is safe to keep; prints reason on failure
_dv_rec_filter() {
  local f=$1 body
  body=$(awk '/^---[ \t]*$/{n++; next} n>=2' $f)
  [[ -n $body ]] || { print "empty body"; return 1 }
  (( $(print -r -- "$body" | wc -l) > DV_REC_MAX_LINES )) && { print "body over $DV_REC_MAX_LINES lines"; return 1 }
  print -r -- "$body" | grep -q '^## Command' || { print "no Command section"; return 1 }
  print -r -- "$body" | grep -qiE 'git[[:space:]]+(push|commit|add|stash|reset|rebase|merge|tag|checkout|clean|rm|am|cherry-pick|restore|switch|branch -[dD])' && { print "git write command"; return 1 }
  print -r -- "$body" | grep -qiE 'gh[[:space:]]+(pr[[:space:]]+(create|merge|edit|comment|close|review|ready)|issue[[:space:]]+(create|edit|comment|close|delete|transfer)|release[[:space:]]+(create|delete)|repo[[:space:]]+(create|delete|edit)|api[[:space:]].*(-X|--method))' && { print "gh write command"; return 1 }
  print -r -- "$body" | grep -qE 'rm[[:space:]]+-[a-zA-Z]*[rf]|sudo |\|[[:space:]]*(ba|z)?sh' && { print "destructive or piped-shell command"; return 1 }
  print -r -- "$body" | grep -qiE 'ghp_|gho_|github_pat_|sk-[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{12,}|BEGIN [A-Z ]*PRIVATE KEY|(api[_-]?key|token|secret|password)[[:space:]]*[=:]' && { print "secret-like text"; return 1 }
  print -r -- "$body" | grep -qE '/Users/|/home/|~/' && { print "absolute or personal path"; return 1 }
  return 0
}

_dv_rec_norm() { print -r -- "${${(L)1}//[^a-z0-9]/}" }

_dv_rec_titles() { # one "name - title" line per known recipe
  local f; for f in ${(f)"$(_dv_rec_files all)"}; do print -r -- "- ${${f:t}%.md} - $(_dv_fm $f title)"; done
}

_dv_rec_propose() { # l only; at most DV_REC_MAX_DRAFTS drafts, never fatal
  [[ $DV_TIER == l ]] || return 0
  local d=$(_dv_rec_dir) tmp work p out n=0 f name title when scope tree norm known
  mkdir -p $d/drafts $d/active
  _dv_tpl recipes
  DV_V[existing]=$(_dv_rec_titles); [[ -z ${DV_V[existing]} ]] && DV_V[existing]="(none)"
  DV_V[digest_txt]=$(head -n 40 $DV_DIR/digest.md 2>/dev/null)
  DV_V[summary_txt]=$(head -n 20 $DV_DIR/summary.md 2>/dev/null)
  DV_V[check_txt]=$(tail -n 40 $DV_DIR/check.log 2>/dev/null)
  _dv_fill "$REPLY"; p=$REPLY
  tmp=$(mktemp); work=$(mktemp -d)
  _dv_say "recipes: asking for up to $DV_REC_MAX_DRAFTS reusable commands"
  if ! _dv_ai_capture $tmp "$p" recipes; then _dv_warn "recipe proposal failed (ignored)"; rm -rf $tmp $work; return 0; fi
  (( DV_DRY )) && { rm -rf $tmp $work; return 0 }
  if grep -qx 'NONE' $tmp; then _dv_say "recipes: none proposed"; rm -rf $tmp $work; return 0; fi
  awk -v dir=$work 'BEGIN{n=1} /^@@@[ \t]*$/{n++; next} {print > (dir"/b"n".md")}' $tmp
  for f in $work/b*.md(N); do
    (( n >= DV_REC_MAX_DRAFTS )) && { _dv_say "recipes: cap reached, dropping rest"; break }
    name=$(_dv_fm $f name); title=$(_dv_fm $f title); when=$(_dv_fm $f when); scope=$(_dv_fm $f scope)
    if [[ ! $name =~ '^[a-z0-9][a-z0-9-]{2,50}$' ]]; then _dv_say "recipes: reject (bad name '$name')"; continue; fi
    if [[ -z $title || ${#title} -gt 90 || -z $when ]]; then _dv_say "recipes: reject $name (title/when)"; continue; fi
    [[ -z $scope ]] && scope=repo
    if [[ $scope != repo && ! -d $DV_REPO/$scope ]]; then _dv_say "recipes: reject $name (scope not a dir)"; continue; fi
    if _dv_rec_find $name >/dev/null; then _dv_say "recipes: reject $name (exists)"; continue; fi
    norm=$(_dv_rec_norm $title); known=0
    for out in ${(f)"$(_dv_rec_files all)"}; do [[ $(_dv_rec_norm "$(_dv_fm $out title)") == $norm ]] && known=1; done
    (( known )) && { _dv_say "recipes: reject $name (same title exists)"; continue }
    out=$(_dv_rec_filter $f) || { _dv_say "recipes: reject $name ($out)"; continue }
    tree=""; [[ $scope != repo ]] && tree=$(_dv_pkg_key $scope)
    {
      print -- "---"
      print -r -- "name: $name"; print -r -- "title: $title"; print -r -- "when: $when"; print -r -- "scope: $scope"
      print -r -- "tree: $tree"; print -r -- "verified: $(date +%F)"
      print -- "uses: 0"; print -- "wins: 0"; print -- "fails: 0"
      print -r -- "source: issue-$DV_ISSUE"
      print -- "---"
      awk '/^---[ \t]*$/{c++; next} c>=2' $f
    } > $d/drafts/$name.md
    (( n++ ))
    _dv_say "recipes: draft $name (review: dev recipes show $name; keep: dev recipes promote $name)"
  done
  rm -rf $tmp $work
}

# builds $DV_DIR/recipes-index.md from active recipes matching this task; sets DV_REC_AVAIL (comma list)
_dv_rec_index() {
  local idx=$DV_DIR/recipes-index.md names=$DV_DIR/recipes-index.names f scope name tree now lines="" n=0 hay flag
  DV_REC_AVAIL=""; rm -f $idx $names
  local -a files=(${(f)"$(_dv_rec_files active)"})
  (( ${#files} )) || return 0
  hay="$(print -r -- ${(L)DV_TITLE} ${(L)DV_TASK}) $(cat $DV_DIR/context.md 2>/dev/null | tr 'A-Z' 'a-z') $(_dv_touched_pkgs | tr '\n' ' ')"
  for f in $files; do
    (( n >= DV_REC_MAX_INDEX )) && break
    scope=$(_dv_fm $f scope); name=$(_dv_fm $f name)
    if [[ $scope != repo && -n $scope ]]; then
      [[ $hay == *${(L)scope}* || $hay == *${(L)scope:t}* ]] || continue
    fi
    flag=""
    tree=$(_dv_fm $f tree)
    if [[ -n $tree && $scope != repo ]]; then now=$(_dv_pkg_key $scope); [[ -n $now && $now != $tree ]] && flag=" [stale: verify first]"; fi
    lines+="- $name - $(_dv_fm $f title) (when: $(_dv_fm $f when))$flag"$'\n'
    print -r -- $name >> $names
    (( n++ ))
  done
  (( n )) || return 0
  { print "Command recipes learned earlier (hints only; titles shown). Open a body ONLY if its title matches the task:"; print -rn -- "$lines"; print "Bodies: $(_dv_rec_dir)/active/<name>.md or .dev/recipes/<name>.md" } > $idx
  DV_REC_AVAIL=${(j:,:)${(f)"$(<$names)"}}
}

# after the run: count uses from summary.md, wins/fails from check result, auto-demote
_dv_rec_count() {
  local names=$DV_DIR/recipes-index.names line n f w fl d=$(_dv_rec_dir)
  [[ -f $names && -f $DV_DIR/summary.md ]] || { DV_REC_USED=""; return 0 }
  line=$(grep -ihE '^recipes-used:' $DV_DIR/summary.md | tail -1 | sed -E 's/^[^:]*:[[:space:]]*//')
  DV_REC_USED=""
  [[ -z $line || ${(L)line} == none* ]] && return 0
  for n in ${(s:,:)line}; do
    n=${${n## #}%% #}
    grep -qx -- $n $names || continue
    _dv_rec_find $n >/dev/null && f=$REPLY || continue
    DV_REC_USED+="${DV_REC_USED:+,}$n"
    [[ $f == $d/active/* ]] || continue
    _dv_rec_bump $f uses
    case ${DV_CHECK:-} in
      green) _dv_rec_bump $f wins ;;
      red) _dv_rec_bump $f fails ;;
    esac
    w=$(_dv_fm $f wins); fl=$(_dv_fm $f fails)
    if (( ${fl:-0} >= 2 && ${fl:-0} > ${w:-0} )); then
      mkdir -p $d/drafts && mv $f $d/drafts/ && _dv_warn "recipe $n failed too often; moved back to drafts"
    fi
  done
  [[ -n $DV_REC_USED ]] && _dv_say "recipes used: $DV_REC_USED (check: ${DV_CHECK:--})"
}

_dv_rec_prune() {
  local d=$(_dv_rec_dir) f c=0; setopt local_options null_glob
  for f in $d/drafts/*.md(N.m+$DV_REC_DRAFT_DAYS); do rm -f $f; (( c++ )); done
  (( c )) && _dv_say "recipes: pruned $c draft(s) older than $DV_REC_DRAFT_DAYS days"
  return 0
}

_dv_recipes_cmd() {
  local sub=${1:-list} name=${2:-} d=$(_dv_rec_dir) f st w u fl flag ans
  mkdir -p $d/drafts $d/active
  case $sub in
    list)
      local kind=active; [[ $name == --all ]] && kind=all
      local -a fs=(${(f)"$(_dv_rec_files $kind)"})
      (( ${#fs} )) || { _dv_say "no recipes${name:+ (all)}. Drafts come from l runs; see: dev recipes list --all"; return 0 }
      for f in $fs; do
        st=$(_dv_rec_state $f); u=$(_dv_fm $f uses); w=$(_dv_fm $f wins); fl=$(_dv_fm $f fails); flag=""
        (( ${u:-0} >= 3 && ${fl:-0} == 0 )) && flag=" candidate-for-script"
        printf '  %-7s %-32s uses=%s wins=%s fails=%s%s\n        %s\n' $st ${${f:t}%.md} ${u:-0} ${w:-0} ${fl:-0} "$flag" "$(_dv_fm $f title)"
      done ;;
    show) _dv_rec_find $name >/dev/null || { _dv_die "no recipe $name"; return 1 }; print "# $REPLY"; cat $REPLY ;;
    promote)
      [[ -f $d/drafts/$name.md ]] || { _dv_die "no draft $name"; return 1 }
      cat $d/drafts/$name.md
      if [[ ${3:-} != --yes ]]; then
        [[ -t 0 ]] || { _dv_die "no tty; pass --yes"; return 1 }
        print -n "[dev] promote $name? you vouch it is safe and useful [y/N] "; read -r ans
        [[ $ans == y ]] || { _dv_say "kept as draft"; return 0 }
      fi
      mv $d/drafts/$name.md $d/active/$name.md && _dv_say "promoted $name" ;;
    reject)
      _dv_rec_find $name >/dev/null && [[ $REPLY != $DV_REPO/* ]] || { _dv_die "no removable recipe $name"; return 1 }
      rm -f $REPLY && _dv_say "removed $name" ;;
    demote)
      [[ -f $d/active/$name.md ]] || { _dv_die "no active recipe $name"; return 1 }
      mv $d/active/$name.md $d/drafts/ && _dv_say "moved $name to drafts" ;;
    prune) _dv_rec_prune ;;
    verify)
      _dv_rec_find $name >/dev/null || { _dv_die "no recipe $name"; return 1 }
      [[ ${3:-} == --yes ]] || { _dv_die "run the command yourself, then: dev recipes verify $name --yes"; return 1 }
      local sc=$(_dv_fm $REPLY scope)
      [[ $sc != repo && -n $sc ]] && _dv_rec_set $REPLY tree $(_dv_pkg_key $sc)
      _dv_rec_set $REPLY verified $(date +%F); _dv_say "verified $name" ;;
    *) _dv_usage ;;
  esac
}

# ---------- copilot runner ----------
# runs.log row. args: stage secs rc credits tokens
# columns: time issue tier stage model secs rc credits tokens auto_tier forced check retries recipes run repo
_dv_log_row() {
  mkdir -p $DEV_HOME
  print -r -- "$(date +%FT%T)"$'\t'"${DV_ISSUE:--}"$'\t'"${DV_TIER:--}"$'\t'"$1"$'\t'"${DV_MODEL:-default}"$'\t'"$2"$'\t'"$3"$'\t'"${4:--}"$'\t'"${5:--}"$'\t'"${DV_AUTO_TIER:--}"$'\t'"${DV_FORCED:-0}"$'\t'"${DV_CHECK:--}"$'\t'"${DV_RETRIES:-0}"$'\t'"${DV_REC_USED:--}"$'\t'"${DV_RUN:--}"$'\t'"${DV_REPO:--}" >> $DEV_HOME/runs.log
}

# AI stage row. Copilot prints the running total of the session, so a resumed session
# logs the difference to the previous stage of the same session. args: stage secs rc outfile session
_dv_log_run() {
  local credits tokens prev sess=$5
  credits=$(grep -E '^AI Credits' $4 2>/dev/null | tail -1 | awk '{print $3}')
  tokens=$(grep -E '^Tokens' $4 2>/dev/null | tail -1 | sed 's/^Tokens *//')
  if [[ $credits == <->(|.<->#) ]]; then
    prev=${DV_SESS_CREDITS[$sess]:-0}
    DV_SESS_CREDITS[$sess]=$credits
    credits=$(awk -v c=$credits -v p=$prev 'BEGIN{d=c-p; if(d<0)d=c; printf "%.2f", d}')
  else
    credits=-
  fi
  _dv_log_row $1 $2 $3 $credits "${tokens:--}"
}

# args: stage prompt-file session-suffix
_dv_copilot() {
  local stage=$1 pf=$2 suffix=${3:-$1} prompt rc out
  prompt=$(<$pf)
  mkdir -p $(_dv_cache_dir)
  local -a args=(-C $DV_REPO --add-dir $DV_DIR --add-dir $(_dv_cache_dir) $DV_DENY_GIT)
  [[ -n $DV_ROLE_AGENT ]] && args+=(--agent $DV_ROLE_AGENT)
  [[ -n ${DV_MODEL:-} ]] && args+=(--model $DV_MODEL)
  [[ -n ${DV_EFFORT:-} ]] && args+=(--reasoning-effort $DV_EFFORT)
  # small tiers keep one session alive: later stages resume it
  local sess
  if [[ $DV_TIER == l ]]; then sess=$DV_RUN-$suffix; args+=(--name $sess)
  else
    sess=$DV_RUN
    if (( DV_SESSION_STARTED )); then args+=(--resume $sess); else args+=(--name $sess); fi
  fi
  if (( DV_INTERACTIVE )); then
    args+=(-i "$prompt")
  else
    args+=(--allow-all-tools --no-ask-user --share $DV_DIR/$suffix.session.md -p "$prompt")
  fi
  out=$DV_DIR/$suffix.out
  if (( DV_DRY )); then
    _dv_say "dry-run: copilot ${(q)args[1,-3]} ... (prompt: $pf)"
    return 0
  fi
  local t0=$SECONDS
  if (( DV_INTERACTIVE )); then copilot $args; rc=$?; : > $out
  else copilot $args 2>&1 | tee $out; rc=${pipestatus[1]}; fi
  DV_SESSION_STARTED=1
  _dv_log_run $suffix $(( SECONDS - t0 )) $rc $out $sess
  # exit code 2 means "user quit" inside the pipeline; a copilot failure must not look like that
  (( rc == 2 )) && rc=1
  return $rc
}

# render + run an AI stage. args: stage [suffix] [extra key=value...]
_dv_ai() {
  local stage=$1 suffix=${2:-$1}; shift 2 2>/dev/null
  local kv effort_var tpl_name=$stage
  [[ $stage == work ]] && tpl_name=work
  _dv_resolve $stage
  DV_V[stage]=$stage
  DV_V[roles]=$(_dv_roles_text $stage)
  DV_V[practices]=$(_dv_practices $stage)
  DV_V[cache]=$(_dv_cache_list)
  DV_V[note]=${DV_NOTE:-none}
  for kv in "$@"; do DV_V[${kv%%=*}]=${kv#*=}; done
  _dv_tpl common; DV_V[common]=$REPLY
  _dv_tpl $tpl_name; _dv_fill "$REPLY"
  if [[ -f $DV_DIR/recipes-index.md && $stage == (work|implement|selfreview) ]]; then
    REPLY+=$'\n'"Recipes: if you used a recipe from the index, add one line 'recipes-used: name1,name2' (or 'recipes-used: none') to $DV_DIR/summary.md."
  fi
  print -r -- "$REPLY" > $DV_DIR/$suffix.prompt.md
  effort_var=STAGE_${stage}_EFFORT
  local saved=$DV_EFFORT
  [[ -n ${(P)effort_var} && -z ${DV_EFFORT_FORCED:-} ]] && DV_EFFORT=${(P)effort_var}
  _dv_copilot $stage $DV_DIR/$suffix.prompt.md $suffix
  local rc=$?
  DV_EFFORT=$saved
  return $rc
}

# ---------- shell stages ----------
_dv_touched_pkgs() {
  local changes
  changes=$(
    {
      git -C $DV_REPO diff --name-only $DEV_BASE_REF...HEAD 2>/dev/null
      git -C $DV_REPO diff --name-only 2>/dev/null
      git -C $DV_REPO ls-files -o --exclude-standard 2>/dev/null
    } | sort -u
  )
  {
    print -r -- "$changes" | sed -nE 's#^(packages/extensions/[^/]+|packages/[^/]+)/.*#\1#p'
    [[ -f $DV_REPO/package.json && -n $changes ]] && print "."
  } | sort -u
}

_dv_package_runner() {
  local dir=$1
  if [[ -f $dir/pnpm-lock.yaml || -f $DV_REPO/pnpm-lock.yaml ]]; then print "pnpm run"
  elif [[ -f $dir/yarn.lock || -f $DV_REPO/yarn.lock ]]; then print "yarn"
  elif [[ -f $dir/bun.lockb || -f $dir/bun.lock || -f $DV_REPO/bun.lockb || -f $DV_REPO/bun.lock ]]; then print "bun run"
  else print "npm run"
  fi
}

_dv_remote_slug() {
  git -C $DV_REPO remote get-url origin 2>/dev/null | sed -E 's#.*[:/]([^/]+/[^/]+)(\.git)?$#\1#; s#\.git$##'
}

_dv_issue_meta() { # sets DV_TITLE DV_LABELS DV_BODYLEN DV_BODY
  DV_TITLE=""; DV_LABELS=""; DV_BODYLEN=0; DV_BODY=""
  if [[ $DV_ISSUE_KIND == task ]]; then DV_TITLE=${DV_TASK[1,80]}; DV_BODY=$DV_TASK; DV_BODYLEN=${#DV_TASK}; return 0; fi
  [[ -n $DEV_REMOTE_SLUG ]] || { _dv_warn "no origin remote; using local issue context"; return 0; }
  command -v gh >/dev/null || { _dv_warn "gh unavailable; using local issue context"; return 0; }
  local j
  j=$(gh issue view $DV_ISSUE -R $DEV_REMOTE_SLUG --json title,labels,body 2>/dev/null) || { _dv_warn "gh issue view failed (offline/auth?)"; return 0 }
  DV_TITLE=$(print -r -- "$j" | python3 -c 'import sys,json;print(json.load(sys.stdin)["title"])' 2>/dev/null)
  DV_LABELS=$(print -r -- "$j" | python3 -c 'import sys,json;print(",".join(l["name"] for l in json.load(sys.stdin)["labels"]))' 2>/dev/null)
  DV_BODY=$(print -r -- "$j" | python3 -c 'import sys,json;print(json.load(sys.stdin)["body"] or "")' 2>/dev/null)
  DV_BODYLEN=${#DV_BODY}
}

# whole words of the labels plus the start of the title ("[Bug] ...", "Fix: ...")
_dv_kind_words() {
  local -a w=(${=${(L)DV_LABELS//[^[:alnum:]]/ }} ${=${(L)DV_TITLE[1,16]//[^[:alnum:]]/ }})
  reply=($w)
}

_dv_classify() {
  local reason
  local -a reply; _dv_kind_words; local -a w=($reply)
  if [[ -n $DV_PLAN ]]; then DV_TIER=l; reason="local plan given"
  elif [[ $DV_ISSUE_KIND == task ]]; then
    (( DV_BODYLEN <= 300 )) && DV_TIER=xs || DV_TIER=s; reason="free text task, ${DV_BODYLEN} chars (use --size to change)"
  elif (( ${w[(I)(bug|fix|bugfix|defect)]} )); then
    (( DV_BODYLEN <= SIZE_BUG_XS_MAX )) && DV_TIER=xs || DV_TIER=s; reason="bug label, body ${DV_BODYLEN} chars"
  elif (( ${w[(I)(feature|epic)]} )) || (( DV_BODYLEN >= SIZE_L_MIN )); then DV_TIER=l; reason="feature label or long body (${DV_BODYLEN})"
  elif (( ${w[(I)(tech|chore|task|refactor)]} )); then
    (( DV_BODYLEN <= SIZE_TECH_S_MAX )) && DV_TIER=s || DV_TIER=m; reason="tech label, body ${DV_BODYLEN} chars"
  else DV_TIER=m; reason="default"; fi
  _dv_say "tier=$DV_TIER ($reason, labels: ${DV_LABELS:-none})"
}

_dv_st_start() {
  local cur
  if [[ -z $DV_BRANCH ]]; then
    [[ -t 0 ]] || { _dv_die "branch name required; run interactively or pass --branch <name>"; return 1 }
    while true; do
      print -n "[dev] branch name > "
      IFS= read -r DV_BRANCH || { _dv_die "branch name input cancelled"; return 1 }
      if [[ -n $DV_BRANCH && $DV_BRANCH != -* ]] && git -C $DV_REPO check-ref-format "refs/heads/$DV_BRANCH"; then
        break
      fi
      _dv_warn "invalid branch name; enter a valid Git branch name"
      DV_BRANCH=""
    done
  elif [[ $DV_BRANCH == -* ]] || ! git -C $DV_REPO check-ref-format "refs/heads/$DV_BRANCH"; then
    _dv_die "invalid branch name: $DV_BRANCH"
    return 1
  fi
  if (( ! DV_DRY )) && [[ -n $(git -C $DV_REPO remote 2>/dev/null | grep -x origin) ]]; then
    git -C $DV_REPO fetch -q origin $DEV_BASE_BRANCH 2>/dev/null || _dv_warn "fetch failed"
  fi
  cur=$(git -C $DV_REPO branch --show-current)
  if [[ $cur == $DV_BRANCH ]]; then _dv_say "already on $DV_BRANCH"
  elif [[ -n $(git -C $DV_REPO status --porcelain --untracked-files=no) ]]; then
    _dv_die "uncommitted changes on '$cur'; commit or stash them yourself, or continue on this branch with --branch $cur"
    return 1
  elif git -C $DV_REPO show-ref --verify -q refs/heads/$DV_BRANCH; then
    (( DV_DRY )) && _dv_say "dry-run: git switch $DV_BRANCH" || git -C $DV_REPO switch -q -- $DV_BRANCH
  else
    (( DV_DRY )) && _dv_say "dry-run: git switch --no-track -c $DV_BRANCH $DEV_BASE_REF" ||
      git -C $DV_REPO switch -q --no-track -c $DV_BRANCH $DEV_BASE_REF || return 1
    (( DV_DRY )) || _dv_say "created branch $DV_BRANCH from $DEV_BASE_REF (no upstream; first push: git push -u origin $DV_BRANCH)"
  fi
  {
    print "# Task: ${DV_TITLE:-$DV_ISSUE}"
    print "Issue: $DV_ISSUE${DEV_REMOTE_SLUG:+ ($DEV_REMOTE_SLUG)}, labels: ${DV_LABELS:-none}"
    print ""
    print -r -- "$DV_BODY"
  } > $DV_DIR/context.md
  if [[ $DV_ISSUE_KIND == issue ]] && (( DV_BODYLEN < 200 )); then
    _dv_warn "issue body is only ${DV_BODYLEN} chars; plan will rest on assumptions. Add --note \"...\" or --ctx <dir> with the real requirements."
  fi
  _dv_cache_prepare
}

_dv_run_in() { # dir cmd...
  local d=$1; shift
  if (( DV_DRY )); then _dv_say "dry-run: (cd $d && $*)"; return 0; fi
  (cd $d && CI=1 "$@")
}

_dv_st_check() {
  local pkg tries=0 failed log=$DV_DIR/check.log
  local -a pkgs
  DV_CHECK=skipped
  while true; do
    pkgs=(${(f)"$(_dv_touched_pkgs)"})
    if (( ${#pkgs} == 0 )); then _dv_say "check: no package changes, skipping"; return 0; fi
    failed=0; : > $log
    for pkg in $pkgs; do
      local pj=$DV_REPO/$pkg/package.json s
      local runner=$(_dv_package_runner ${pj:h})
      local -a runner_cmd=(${=runner})
      local -a scripts=(lint test)
      (( DV_BUILD )) && scripts+=(build)
      for s in $scripts; do
        grep -q "\"$s\"" $pj 2>/dev/null || continue
        _dv_say "check: $pkg -> $runner $s"
        print "### $pkg $s" >> $log
        if (( DV_DRY )); then continue; fi
        (cd $DV_REPO/$pkg && CI=1 "${runner_cmd[@]}" $s) >> $log 2>&1 ||
          { failed=1; print "### FAILED $pkg $s" >> $log }
      done
    done
    (( failed == 0 )) && { DV_CHECK=green; DV_RETRIES=$tries; _dv_say "check: all green"; return 0 }
    (( tries >= CHECK_RETRIES )) && { DV_CHECK=red; DV_RETRIES=$tries; _dv_warn "check still failing after $tries fix attempts; see $log"; return 1 }
    (( tries++ ))
    _dv_say "check failed; fix attempt $tries/$CHECK_RETRIES"
    _dv_ai fixfail fix$tries "fail_tail=$(tail -n 80 $log)" || return 1
  done
}

_dv_st_handoff() {
  local type=feat scope msg pkg out=$DV_DIR/handoff.md br
  local -a reply; _dv_kind_words; local -a w=($reply)
  (( ${w[(I)(bug|fix|bugfix|defect)]} )) && type=fix
  (( ${w[(I)(tech|chore|refactor)]} )) && type=chore
  pkg=$(_dv_touched_pkgs | head -1); [[ $pkg == . ]] && pkg=""; scope=${pkg:t}
  local subj=${(L)DV_TITLE}; subj=${subj#\[*\] }
  msg="$type${scope:+($scope)}: ${subj:-work on $DV_ISSUE}"
  [[ $DV_ISSUE_KIND == issue ]] && msg+=" (#$DV_ISSUE)"
  msg=${msg//[$'\n\r\t']/ }
  br=$(git -C $DV_REPO branch --show-current)
  {
    print "# Handoff (NOT executed)"
    print -r -- "Branch: $br"
    print -r -- "Suggested commit message: $msg"
    print ""
    print "Review, then run yourself:"
    print -r -- "  cd ${(q)DV_REPO} && git add -p && git commit -m ${(qq)msg}"
    print -r -- "  git push -u origin ${(q)br}"
    print ""
    print -r -- "Diff stat vs $DEV_BASE_REF (merge-base):"
    git -C $DV_REPO diff --stat $(_dv_base) 2>/dev/null
    git -C $DV_REPO status --short --untracked-files=all | grep -v ' .tmp/' | head -30
  } > $out
  cat $out
}

_dv_pr_skeleton() {
  local out=$DV_DIR/pr.md
  {
    print "Closes #$DV_ISSUE"
    print ""
    print "### What's included in this change?"
    if [[ -s $DV_DIR/summary.md ]]; then cat $DV_DIR/summary.md; else print "${DV_TITLE:-$DV_ISSUE}"; fi
    print ""
    print "Files:"
    git -C $DV_REPO diff --name-only $(_dv_base) 2>/dev/null | head -20 | sed 's/^/- /'
    print ""
    print "### How to test"
    if [[ -f $DV_DIR/check.log ]]; then
      print "Automated (${DV_CHECK:-not run}): $(awk '/^### FAILED /{sub(/^### FAILED /,""); f[$0]=1; next} /^### /{sub(/^### /,""); o[++n]=$0} END{for(i=1;i<=n;i++) printf "%s%s%s", (i>1?", ":""), o[i], (o[i] in f?" (failed)":"")}' $DV_DIR/check.log)"
    fi
  } > $out
  [[ $DV_ISSUE_KIND == task ]] && sed -i '' '1,2d' $out
  _dv_say "PR skeleton: $out"
}

_dv_st_pr() {
  _dv_pr_skeleton
  [[ $DV_TIER == (m|l) ]] && _dv_ai pr pr
  _dv_say "PR text: $DV_DIR/pr.md (not posted)"
  return 0
}

_dv_st_implement() {
  local -a steps
  local st rc plan=$DV_DIR/plan.md
  if [[ -n $DV_PLAN ]]; then plan=$DV_PLAN; fi
  if [[ -n $DV_STEP ]]; then steps=($DV_STEP)
  elif [[ $DV_TIER == l && -f $plan ]]; then steps=(${(f)"$(grep -oE '^- \[ \] [A-Za-z0-9_.-]+' $plan | awk '{print $4}' | tr -d ':')"})
  fi
  if (( ! DV_DRY )) && [[ $DV_TIER == (m|l) && -z ${DV_PLAN:-} && ! -s $DV_DIR/plan.md ]]; then
    _dv_warn "no plan at $DV_DIR/plan.md; run the plan stage first (--from plan) or pass --plan <file>"; return 1
  fi
  [[ -n ${DV_PLAN:-} ]] && DV_V[plan_src]="Approved local plan file: $DV_PLAN. Do not change its meaning." || DV_V[plan_src]="Plan file: $DV_DIR/plan.md (user-approved)."
  if (( ${#steps} == 0 )); then
    DV_V[step_rule]="Implement the whole plan in order."
    [[ -n ${DV_PLAN:-} ]] && DV_V[step_rule]="Implement the next unfinished step only."
    _dv_ai implement implement || return 1
    return 0
  fi
  for st in $steps; do
    DV_V[step_rule]="Implement exactly one step: $st. Stop after it."
    while true; do
      _dv_ai implement impl-$st || return 1
      _dv_st_check
      _dv_gate "implement step $st" impl-$st || { rc=$?; [[ $rc == 1 ]] && continue; [[ $rc == 2 ]] && return 2 }
      break
    done
  done
}

# ---------- gates ----------
# returns 0 continue, 1 rerun, 2 quit
_dv_gate() {
  (( DV_AUTO )) && [[ $1 != plan ]] && return 0
  (( DV_AUTO_PLAN )) && [[ $1 == plan ]] && return 0
  [[ -t 0 ]] || { _dv_say "no tty: auto-continue"; return 0 }
  local ans n
  while true; do
    print -n "[dev] after '$1' (artifacts: $DV_DIR) [c]ontinue [r]erun [n]ote+rerun [o]pen dir [d]iff stat [q]uit > "
    read -r ans
    case $ans in
      c|"") return 0 ;;
      r) return 1 ;;
      n) print -n "note: "; read -r n; DV_NOTE=$n; return 1 ;;
      o) open $DV_DIR ;;
      d) git -C $DV_REPO diff --stat ;;
      q) return 2 ;;
    esac
  done
}

# ---------- run pipeline ----------
_dv_stages_for() {
  local v=TIER_${DV_TIER}_STAGES
  print -r -- ${(P)v}
}

_dv_run_stage() {
  local st=$1
  case $st in
    start) _dv_st_start ;;
    check) _dv_st_check ;;
    handoff) _dv_st_handoff ;;
    pr) _dv_st_pr ;;
    implement) _dv_st_implement ;;
    plan)
      if [[ -n $DV_PLAN ]]; then _dv_say "plan: using local plan $DV_PLAN"; return 0; fi
      _dv_ai plan plan || return $?
      if (( ! DV_DRY )) && [[ ! -s $DV_DIR/plan.md ]]; then _dv_warn "plan stage wrote no $DV_DIR/plan.md"; return 1; fi
      return 0 ;;
    docs) _dv_ai docs docs || return $?
          _dv_cache_writeback
          _dv_rec_propose
          return 0 ;;
    refine|work|selfreview|release)
      DV_V[plan_src]="" ; DV_V[step_rule]=""
      _dv_ai $st $st ;;
    *) _dv_die "unknown stage $st" ;;
  esac
}

# runs the given stages in order, honoring --from/--to. returns 0 done, 2 quit, other = failed
_dv_run_stages() {
  local st on=1 rc g
  [[ -n $DV_FROM ]] && on=0
  for st in "$@"; do
    [[ $st == $DV_FROM ]] && on=1
    (( on )) || continue
    _dv_say "== stage: $st =="
    while true; do
      _dv_run_stage $st; rc=$?
      if (( rc != 0 && rc != 2 )); then
        _dv_warn "stage $st failed (rc=$rc)"
        (( DV_AUTO )) && return $rc
        _dv_gate "$st (FAILED)"; g=$?
        (( g == 1 )) && continue
        (( g == 2 )) && return 2
        break
      fi
      (( rc == 2 )) && return 2
      case $st in
        refine|plan|work|selfreview|docs|release|implement)
          if ! [[ $st == implement && $DV_TIER == l ]]; then
            _dv_gate $st; g=$?
            (( g == 1 )) && continue
            (( g == 2 )) && return 2
          fi ;;
      esac
      break
    done
    print -r -- $st > $DV_DIR/state
    [[ $st == $DV_TO ]] && break
  done
  return 0
}

_dv_main_run() {
  local issue=$1; shift
  local repo_path=$PWD
  _dv_reset_run
  while (( $# )); do
    case $1 in
      --size) DV_SIZE=$2; shift ;; --from) DV_FROM=$2; shift ;; --to) DV_TO=$2; shift ;;
      --only) DV_ONLY=$2; shift ;; --auto) DV_AUTO=1 ;; --auto-plan) DV_AUTO_PLAN=1 ;;
      --interactive) DV_INTERACTIVE=1 ;; --model) DV_MODEL=$2; shift ;;
      --effort) DV_EFFORT=$2; DV_EFFORT_FORCED=1; shift ;;
      --plan) DV_PLAN=${2:A}; shift ;; --step) DV_STEP=$2; shift ;; --branch) DV_BRANCH=$2; shift ;;
      --note) DV_NOTE=$2; shift ;; --practices) DV_PRACTICES_EXTRA=${2:A}; shift ;;
      --ctx) DV_CTX=$2; shift ;; --build) DV_BUILD=1 ;;
      --dry-run) DV_DRY=1 ;; --repo) repo_path=${2:A}; shift ;;
      -h|--help) _dv_usage; return 0 ;;
      *) _dv_die "unknown option $1"; return 1 ;;
    esac
    shift
  done
  _dv_set_project "$repo_path" || return 1
  command -v copilot >/dev/null || { _dv_die "copilot CLI not found"; return 1 }
  _dv_load_conf
  if [[ $issue == <-> || $issue == '#'<-> ]]; then DV_ISSUE=${issue#\#}; DV_ISSUE_KIND=issue
  else DV_TASK=$issue; DV_ISSUE_KIND=task; DV_ISSUE="t$(print -r -- "$issue" | _dv_hash | cut -c1-6)"; fi
  DV_DIR=$DV_REPO/.tmp/issue-$DV_ISSUE
  mkdir -p $DV_DIR
  DV_RUN=dev-$DV_ISSUE-$(date +%m%d%H%M)
  _dv_sync no
  _dv_issue_meta
  if [[ $DV_SIZE == auto ]]; then _dv_classify; DV_AUTO_TIER=$DV_TIER
  else
    _dv_classify >/dev/null; DV_AUTO_TIER=$DV_TIER
    DV_TIER=$DV_SIZE; DV_FORCED=1; _dv_say "tier=$DV_TIER (forced; auto would pick $DV_AUTO_TIER)"
  fi
  [[ $DV_TIER == (xs|s|m|l) ]] || { _dv_die "bad size $DV_TIER"; return 1 }
  local mv=TIER_${DV_TIER}_MODEL ev=TIER_${DV_TIER}_EFFORT
  [[ -z $DV_MODEL ]] && DV_MODEL=${(P)mv}
  [[ -z $DV_EFFORT ]] && DV_EFFORT=${(P)ev}
  DV_V=()
  DV_V[repo]=$DV_REPO; DV_V[tier]=$DV_TIER; DV_V[dir]=$DV_DIR; DV_V[issue]=$DV_ISSUE
  DV_V[what]="issue $DV_ISSUE${DV_TITLE:+ - $DV_TITLE}"
  [[ $DV_ISSUE_KIND == task ]] && DV_V[what]="task: $DV_TASK"
  DV_V[digest_rule]=""
  [[ $DV_TIER == (m|l) ]] && DV_V[digest_rule]="At the end update $DV_DIR/digest.md (max 40 lines: decisions, files touched, open items) so later stages need no re-reading."
  DV_V[timebox]=""; DV_V[pr]=""; DV_V[fail_tail]=""
  local x
  for x in $DV_ONLY $DV_FROM $DV_TO; do
    (( ${DV_STAGE_ORDER[(Ie)$x]} )) || { _dv_die "unknown stage '$x' (stages: ${DV_STAGE_ORDER[*]})"; return 1 }
  done
  local -a tier_st=(${=$(_dv_stages_for)}) stages=()
  if [[ -n $DV_ONLY ]]; then DV_FROM=$DV_ONLY; DV_TO=$DV_ONLY; tier_st=($DV_ONLY); fi
  [[ -n $DV_FROM ]] && tier_st+=($DV_FROM)
  for x in $DV_STAGE_ORDER; do (( ${tier_st[(Ie)$x]} )) && stages+=($x); done
  _dv_say "run $DV_RUN | stages: ${stages[*]}${DV_FROM:+ (from $DV_FROM)}${DV_TO:+ (to $DV_TO)}"
  local rc
  _dv_run_stages $stages; rc=$?
  if (( ! DV_DRY )); then _dv_rec_count; _dv_log_row _run 0 $rc - -; fi
  case $rc in
    0) _dv_say "done. artifacts: $DV_DIR (nothing committed or pushed)" ;;
    2) _dv_say "stopped by you. artifacts: $DV_DIR (resume with --from <stage>)" ;;
    *) _dv_warn "run failed (rc=$rc). artifacts: $DV_DIR" ;;
  esac
  return $rc
}

# ---------- other commands ----------
_dv_review() {
  local pr=$1; shift
  local repo_path=$PWD
  _dv_reset_run
  DV_TIER=review; DV_ISSUE="pr-$pr"; DV_ISSUE_KIND=issue
  local tb=""
  while (( $# )); do
    case $1 in
      --timebox) tb=$2; shift ;; --note) DV_NOTE=$2; shift ;; --model) DV_MODEL=$2; shift ;;
      --dry-run) DV_DRY=1 ;; --repo) repo_path=${2:A}; shift ;; --interactive) DV_INTERACTIVE=1 ;;
      *) _dv_die "unknown option $1"; return 1 ;;
    esac; shift
  done
  _dv_set_project "$repo_path" || return 1
  command -v copilot >/dev/null || { _dv_die "copilot CLI not found"; return 1 }
  _dv_load_conf
  DV_DIR=$DV_REPO/.tmp/pr-$pr; mkdir -p $DV_DIR
  DV_RUN=dev-pr$pr-$(date +%m%d%H%M)
  DV_V=(); DV_V[repo]=$DV_REPO; DV_V[tier]=review; DV_V[dir]=$DV_DIR; DV_V[what]="review PR $pr"; DV_V[pr]=$pr
  DV_V[digest_rule]=""; DV_V[plan_src]=""; DV_V[step_rule]=""; DV_V[fail_tail]=""
  DV_V[timebox]=${tb:+Timebox: about $tb minutes; focus on blockers first.}
  _dv_cache_prepare
  _dv_ai review review
}

_dv_status() {
  _dv_set_project "$PWD" || return 1
  local d=$DV_REPO/.tmp/issue-${1#\#}
  [[ -d $d ]] || { _dv_die "no artifacts at $d"; return 1 }
  _dv_say "dir: $d | last stage: $(cat $d/state 2>/dev/null || print none)"
  ls -1 $d | grep -vE 'prompt|session|\.out$' | sed 's/^/  /'
  awk -F'\t' -v i="${1#\#}" -v r="$DV_REPO" '$2==i && (NF<16 || $16==r)' $DEV_HOME/runs.log 2>/dev/null | tail -5
}

_dv_stats() {
  [[ -f $DEV_HOME/runs.log ]] || { _dv_say "no runs yet"; return 0 }
  _dv_say "per tier (runs, seconds, credits):"
  awk -F'\t' '$4!="_run"{t[$3]++; s[$3]+=$6; if($8!="-")c[$3]+=$8} END{for(k in t) printf "  %-4s stage-calls=%d secs=%d credits=%.2f\n",k,t[k],s[k],c[k]}' $DEV_HOME/runs.log
  _dv_say "per stage:"
  awk -F'\t' '$4!="_run"{n[$4]++; s[$4]+=$6; if($8!="-")c[$4]+=$8} END{for(k in n) printf "  %-14s runs=%d secs=%d credits=%.2f\n",k,n[k],s[k],c[k]}' $DEV_HOME/runs.log | sort
  _dv_say "whole runs by tier and check result:"
  awk -F'\t' '$4=="_run"{o[$3" "$12]++} END{for(k in o) printf "  %s = %d\n",k,o[k]}' $DEV_HOME/runs.log | sort
}

_dv_tune() {
  local since=30d t
  while (( $# )); do case $1 in --since) since=$2; shift ;; *) _dv_usage; return 1 ;; esac; shift; done
  [[ -f $DEV_HOME/runs.log ]] || { _dv_say "no runs yet"; return 0 }
  local conf=""
  for t in xs s m l; do
    local mv=TIER_${t}_MODEL ev=TIER_${t}_EFFORT
    conf+="$t ${(P)mv:-default} ${(P)ev:-default}"$'\n'
  done
  conf+="SIZE_BUG_XS_MAX ${SIZE_BUG_XS_MAX:-800}"$'\n'"SIZE_TECH_S_MAX ${SIZE_TECH_S_MAX:-1500}"$'\n'
  python3 "${DEV_TUNE_PY:-$DEV_SRC/tune.py}" $DEV_HOME/runs.log $since "$conf"
}

_dv_learn() {
  _dv_set_project "$PWD" || return 1
  local db=$HOME/.copilot/session-store.db
  [[ -f $db ]] || { _dv_die "no session db"; return 1 }
  _dv_say "recent user messages in $DEV_REPO that look like standing preferences/corrections."
  _dv_say "candidates for practices.md (nothing is changed):"
  sqlite3 -readonly $db "SELECT substr(replace(t.user_message, char(10), ' '),1,200) FROM turns t JOIN sessions s ON s.id=t.session_id WHERE (s.cwd = '${DEV_REPO//\'/\'\'}' OR s.cwd LIKE '${DEV_REPO//\'/\'\'}/%') AND length(t.user_message) < 600 AND t.user_message NOT LIKE '%Output ONLY%' AND t.user_message NOT LIKE '%Compress these%' AND (t.user_message LIKE '%no comment%' OR t.user_message LIKE '%always%' OR t.user_message LIKE '%never%' OR t.user_message LIKE '%instead%' OR t.user_message LIKE '%makes no sense%' OR t.user_message LIKE '%simple%' OR t.user_message LIKE '%prefer%' OR t.user_message LIKE '%do not%' OR t.user_message LIKE '%dont%') ORDER BY t.timestamp DESC LIMIT 25;" | sed 's/^/  - /'
}

_dv_doctor() {
  _dv_set_project "$PWD" || return 1
  DV_DIR=${TMPDIR:-/tmp}; DV_TIER=m; DV_CTX=.tmp
  local t
  for t in copilot gh git pnpm sqlite3 python3 shasum; do
    command -v $t >/dev/null && _dv_say "ok   $t" || _dv_say "MISS $t"
  done
  _dv_say "ok   repo $DV_REPO (remote ${DEV_REMOTE_SLUG:-none})"
  gh auth status >/dev/null 2>&1 && _dv_say "ok   gh auth" || _dv_say "WARN gh not authenticated (tier auto = m)"
  if [[ -f $DEV_HOME/practices.md || -f $DEV_HOME/tiers.conf || -f $DEV_HOME/dev.conf ]]; then _dv_say "ok   config $DEV_HOME"
  else _dv_say "info no config files in $DEV_HOME; using built-in defaults (optional: dev init)"; fi
  _dv_load_conf
  _dv_inventory
  _dv_cache_cmd status
  _dv_sync no
  local f b
  for f in $DEV_HOME/prompts/*.md(N); do
    b=${${f:t}%.md}
    [[ -n $(_dv_tpl_builtin $b) ]] || continue
    [[ "$(<$f)" == "$(_dv_tpl_builtin $b)" ]] || _dv_say "NOTE prompts/$b.md overrides the built-in text (may be stale; delete it to reset)"
  done
}

dev() {
  emulate -L zsh
  setopt extended_glob no_nomatch
  local cmd=${1:-help}
  case $cmd in
    help|-h|--help) _dv_usage ;;
    init) _dv_init ;;
    practices) _dv_set_project "$PWD" || return 1; _dv_practices ${2:-} ;;
    inventory) _dv_set_project "$PWD" || return 1; _dv_load_conf; _dv_inventory ;;
    sync) _dv_set_project "$PWD" || return 1; _dv_load_conf; _dv_sync yes ;;
    cache) _dv_reset_run; _dv_set_project "$PWD" || return 1; DV_DIR=${TMPDIR:-/tmp}; DV_TIER=cache; _dv_load_conf; shift; _dv_cache_cmd "$@" ;;
    stats) _dv_stats ;;
    recipes) _dv_set_project "$PWD" || return 1; shift; _dv_recipes_cmd "$@" ;;
    tune) DV_REPO=""; _dv_set_project "$PWD" 2>/dev/null; _dv_load_conf; shift; _dv_tune "$@" ;;
    learn) _dv_learn ;;
    doctor) _dv_doctor ;;
    status) [[ -n ${2:-} ]] || { _dv_usage; return 1 }; _dv_status $2 ;;
    review) [[ -n ${2:-} ]] || { _dv_usage; return 1 }; shift; _dv_review "$@" ;;
    *) _dv_main_run "$@" ;;
  esac
}

[[ ${ZSH_EVAL_CONTEXT:-} == toplevel ]] && dev "$@"
