#!/usr/bin/env bash
# nightly-forge.sh — unattended forge runs over the docs/nightly/ story queue.
#
# Each story gets its own git worktree and its own feature branch, so the main
# checkout is never touched: no branch switching under an open editor, no stash
# dance, and a crash leaves your working tree exactly as it was.
#
#   nightly-forge.sh                      every pending story, in priority order
#   nightly-forge.sh --story <file>       one specific story
#   nightly-forge.sh --dry-run            everything except the host call
#   nightly-forge.sh --print-host         the agent CLI this run would drive, then stop
#   MAX_STORIES=1 nightly-forge.sh        stop after the first story
#
# The orchestrator is the driver, not a model. Each story runs
# `forge-driver.mjs start --policy auto`; this script does only what the JSON it prints
# asks — run the agent, hand the result back, repeat. Nothing here routes, and nothing
# here answers a gate.
#
# Env: MAX_STORIES, STORY_TIMEOUT, NIGHTLY_BUDGET_SECONDS, WORKTREE_BASE, NIGHTLY_BASE,
#      NODE_BIN, MAX_TURNS, SKIP_REPORT.
#      FORGE_HOST (claude | pi), FORGE_HOST_CMD, FORGE_HOST_MODEL, NIGHTLY_ALLOWED_TOOLS.
#      CLAUDE_BIN still names the claude binary, so an existing timer unit needs no edit.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

NIGHTLY_DIR="$REPO_ROOT/docs/nightly"
WORKFLOW_DIR="$REPO_ROOT/docs/workflow"
WORKTREE_BASE="${WORKTREE_BASE:-$(dirname "$REPO_ROOT")/.raz-nightly}"
# Which commit a story branch starts from. `master` used to be hard-coded, so the nightly could
# only ever run the pipeline that is on mainline — which made it useless for exactly the thing a
# rewrite needs tested before merge, and the preflight below checked this checkout's tracked
# files while the worktree checked out another branch's. The default stays master; a branch
# proving its own orchestrator sets it.
NIGHTLY_BASE="${NIGHTLY_BASE:-master}"
LOCK_FILE="${LOCK_FILE:-/tmp/raz-nightly.lock}"

NODE_BIN="${NODE_BIN:-node}"
MAX_TURNS="${MAX_TURNS:-40}"                       # driver round-trips allowed per story
MAX_STORIES="${MAX_STORIES:-0}"                       # 0 = unlimited
STORY_TIMEOUT="${STORY_TIMEOUT:-25m}"
NIGHTLY_BUDGET_SECONDS="${NIGHTLY_BUDGET_SECONDS:-21600}"   # 6h
SKIP_REPORT="${SKIP_REPORT:-0}"

DRY_RUN=0
PRINT_HOST=0
SINGLE_STORY=""

# Nothing in this pipeline runs under an activated venv: systemd starts the
# runner with a bare PATH, and the agents shell out from there. The repo's
# tooling needs the venv interpreter — codemap imports tree_sitter, which the
# system python does not have — so a bare `python` anywhere in a hook or a
# script would fail and take the story's commits down with it. .githooks/pre-commit
# now calls .venv/bin/python explicitly; this stays as the safety net for
# everything that does not.
export PATH="$REPO_ROOT/.venv/bin:$PATH"

# The pipeline's own tests must never reach the production stack. conftest.py
# uses os.environ.setdefault ("safe for CI overrides"), so exporting these here
# genuinely wins: a mis-mocked unit test cannot touch the live Qdrant on :6333
# or the real vault, it just fails to connect.
export QDRANT_HOST="${NIGHTLY_QDRANT_HOST:-http://127.0.0.1:1}"
export DATA_ROOT="${NIGHTLY_DATA_ROOT:-/tmp/raz-nightly-data}"
export OLLAMA_HOST="${NIGHTLY_OLLAMA_HOST:-http://127.0.0.1:1}"
export TOOL_GUARD_MODE="${TOOL_GUARD_MODE:-enforce}"

# In dontAsk mode Claude auto-allows read-only Bash; only mutating commands need
# listing. An unlisted tool call aborts the session rather than prompting, so
# this list is the difference between a finished story and a wasted one.
ALLOWED_TOOLS=(
    Read Write Edit Glob Grep Task Skill TodoWrite
    "Bash(git:*)"
    "Bash(.venv/bin/pytest:*)"
    "Bash(python3:*)"
    "Bash(mkdir:*)"
)
if [[ -n "${NIGHTLY_ALLOWED_TOOLS:-}" ]]; then
    read -r -a ALLOWED_TOOLS <<< "$NIGHTLY_ALLOWED_TOOLS"
fi

log()  { printf '%s  %s\n' "$(date +%H:%M:%S)" "$*"; }
die()  { printf 'nightly-forge: %s\n' "$*" >&2; exit 1; }

usage() {
    awk 'NR>1 && /^#/ { sub(/^# ?/, ""); print; next } NR>1 { exit }' "${BASH_SOURCE[0]}"
    exit 0
}

# ---------------------------------------------------------------- host profile --
#
# Which agent CLI a story runs on. This script used to name `claude` and its flags outright,
# which made the unattended path untestable anywhere else: the only way to find a bug in the
# loop below was to wait for a night and read the log in the morning.
#
# A host is a binary plus the flags that make it run unattended, and those differ in kind —
# Claude needs a permission mode and an allow-listed tool set, pi needs an ephemeral session
# and takes a model. So the two are chosen together, and a half-set assembled by hand is not
# something this file can be left holding. `FORGE_HOST_CMD` overrides the binary when the host
# is right and the PATH entry is not (a wrapper, a pinned version).
FORGE_HOST="${FORGE_HOST:-claude}"
FORGE_HOST_MODEL="${FORGE_HOST_MODEL:-}"

case "$FORGE_HOST" in
    claude) HOST_BIN=("${FORGE_HOST_CMD:-${CLAUDE_BIN:-claude}}") ;;
    pi)     HOST_BIN=("${FORGE_HOST_CMD:-pi}") ;;
    *)      die "FORGE_HOST=$FORGE_HOST is not a host this nightly knows (claude, pi)" ;;
esac

# The argv for one stage agent, prompt last. A function, not a call site, so that
# `--print-host` and the story loop cannot drift apart — one reports what the other runs.
#   $1 — name of the caller's array to fill
#   $2 — the prompt
host_argv() {
    local -n out_ref="$1"
    local prompt="$2"
    case "$FORGE_HOST" in
        claude)
            # In dontAsk mode Claude auto-allows read-only Bash; only mutating commands need
            # listing. An unlisted tool call aborts the session rather than prompting, so the
            # allow-list below is the difference between a finished story and a wasted one.
            out_ref=("${HOST_BIN[@]}" -p "$prompt"
                --permission-mode dontAsk
                --allowedTools "${ALLOWED_TOOLS[@]}"
                --settings "$SCRIPT_DIR/nightly-settings.json"
                --output-format json)
            ;;
        pi)
            # `--no-session`: a nightly that left a session file per stage in the worktree
            # would dirty a tree the story commits from. `--` before the prompt because pi
            # reads @file arguments from argv and a task prompt is not one.
            out_ref=("${HOST_BIN[@]}" -p --no-session
                ${FORGE_HOST_MODEL:+--model "$FORGE_HOST_MODEL"}
                -- "$prompt")
            ;;
    esac
}

while (( $# )); do
    case "$1" in
        --dry-run)    DRY_RUN=1 ;;
        --print-host) PRINT_HOST=1 ;;
        --story)    SINGLE_STORY="${2:-}"; shift ;;
        --max)      MAX_STORIES="${2:-}"; shift ;;
        -h|--help)  usage ;;
        *)          die "unknown argument: $1" ;;
    esac
    shift
done

# Answered before any preflight: "which CLI would tonight's run drive?" must work on a machine
# with no story queue and no agent logged in, which is exactly when the question gets asked.
if (( PRINT_HOST )); then
    pa=()
    host_argv pa "<task prompt>"
    printf 'FORGE_HOST=%s\n' "$FORGE_HOST"
    printf 'FORGE_HOST_BIN=%s\n' "${HOST_BIN[0]}"
    printf 'FORGE_HOST_MODEL=%s\n' "${FORGE_HOST_MODEL:-<host default>}"
    printf 'FORGE_HOST_ARGV='
    printf '%q ' "${pa[@]}"
    printf '\n'
    exit 0
fi

# ---------------------------------------------------------------- preflight --

command -v git >/dev/null   || die "git not found"
[[ -d "$NIGHTLY_DIR" ]]     || die "$NIGHTLY_DIR does not exist"
git -C "$REPO_ROOT" rev-parse --verify --quiet "${NIGHTLY_BASE}^{commit}" >/dev/null \
    || die "NIGHTLY_BASE=$NIGHTLY_BASE is not a commit here — stories would have no base to branch from"

if (( ! DRY_RUN )); then
    command -v "${HOST_BIN[0]}" >/dev/null \
        || die "$FORGE_HOST CLI not found (looked for '${HOST_BIN[0]}'; set FORGE_HOST_CMD, or CLAUDE_BIN for the claude host)"
fi

# Preflight the install the way the driver preflights a run, because the failure this
# catches is a worktree holding half a pipeline: a module added on another branch, a
# config that never got committed, a template left out of the copy. A worktree only ever
# contains committed files, so anything uncommitted here fails every story at its first
# gate — which is exactly how the gate script this replaced used to fail them.
for tracked in scripts/forge-driver.mjs scripts/forge.json hooks/tool_guard.py; do
    git -C "$REPO_ROOT" ls-files --error-unmatch "$tracked" >/dev/null 2>&1 \
        || die "$tracked is not committed — worktrees would not have it. Commit it first."
done
command -v "$NODE_BIN" >/dev/null || die "node ('$NODE_BIN') not found — the driver is the orchestrator"
if (( ! DRY_RUN )); then
    if ! "$NODE_BIN" "$REPO_ROOT/scripts/forge-driver.mjs" doctor >/dev/null 2>&1; then
        "$NODE_BIN" "$REPO_ROOT/scripts/forge-driver.mjs" doctor || true
        die "this install does not pass 'forge-driver.mjs doctor' — fix it before queueing stories"
    fi
fi

exec 9>"$LOCK_FILE"
flock -n 9 || die "another nightly run holds $LOCK_FILE — exiting"

RUN_DATE="$(date +%F)"
REPORT_DIR="$NIGHTLY_DIR/reports"
RESULTS_DIR="$REPORT_DIR/.results/$RUN_DATE"
mkdir -p "$RESULTS_DIR" "$REPORT_DIR/$RUN_DATE" "$WORKTREE_BASE" "$WORKFLOW_DIR"

RUN_START=$(date +%s)

# ------------------------------------------------------------- story runner --

CURRENT_WORKTREE=""
cleanup() {
    if [[ -n "$CURRENT_WORKTREE" && -d "$CURRENT_WORKTREE" ]]; then
        log "cleaning up worktree $CURRENT_WORKTREE"
        git -C "$REPO_ROOT" worktree remove --force "$CURRENT_WORKTREE" 2>/dev/null || true
    fi
}
trap cleanup EXIT INT TERM

run_story() {
    local story_file="$1" story_id="$2" story_title="$3"
    local branch="nightly/$story_id"
    local worktree="$WORKTREE_BASE/wt-$story_id"
    local started finished start_epoch end_epoch
    local verdict="failed" reason="" exit_code=0
    local cost="null" session="" run_dir_rel="" run_dir_name=""

    started="$(date -Is)"; start_epoch=$(date +%s)
    log "── $story_id — $story_title"

    if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$branch"; then
        log "   branch $branch already exists — skipping to avoid clobbering it"
        write_result "$story_id" "$story_title" "$branch" skipped \
            "branch $branch already exists; delete or rename it to re-run" \
            "$started" "$(date -Is)" 0 0 null "" ""
        return 1
    fi

    rm -rf "$worktree"
    git -C "$REPO_ROOT" worktree add --quiet -b "$branch" "$worktree" "$NIGHTLY_BASE" \
        || { log "   worktree creation failed"; return 1; }
    CURRENT_WORKTREE="$worktree"

    # .claude / .pi (agents, commands, hooks), .venv and .env are all gitignored, so a
    # fresh worktree has none of them — and a host with no agent definitions answers
    # "unknown agent" for every stage. data/ is deliberately NOT symlinked: it is
    # only partly gitignored, so a symlink would end up committed by `git add -A`,
    # and DATA_ROOT points elsewhere anyway.
    local link
    for link in .claude .pi .venv .env; do
        if [[ -e "$REPO_ROOT/$link" ]]; then
            ln -sfn "$REPO_ROOT/$link" "$worktree/$link"
        fi
    done

    # A worktree only contains committed files, so a story dropped in tonight and
    # not yet committed would simply not exist there. Copy it into a gitignored
    # incoming/ dir: that works whether or not the story is committed, and keeps
    # `git add -A` from landing the story file on the feature branch.
    local story_rel="docs/nightly/.incoming/$(basename "$story_file")"
    mkdir -p "$worktree/docs/nightly/.incoming"
    cp "$story_file" "$worktree/$story_rel"

    if (( DRY_RUN )); then
        log "   [dry-run] would run: node scripts/forge-driver.mjs start --args $story_rel --policy auto"
        verdict="dry-run"
    else
        local err_log="$RESULTS_DIR/$story_id.pipeline.log"
        set +e
        run_pipeline "$worktree" "$story_rel" "$err_log"
        exit_code=$?
        set -e

        # The driver's exit status is the verdict: 0 reached `done`, 1 aborted or
        # errored, 2 met a gate the policy would not answer. The last one is a gap in
        # the policy table, not a model failure, and names the gate in its own line.
        case "$exit_code" in
            0)       verdict="complete" ;;
            2)       verdict="failed"; reason="a gate reached the run under --policy auto, which refuses to answer gates — events.jsonl names it" ;;
            124|137) verdict="timed-out"; reason="exceeded STORY_TIMEOUT=$STORY_TIMEOUT" ;;
            *)       verdict="failed"; reason="pipeline exited $exit_code: $(tail -c 400 "$err_log" | tr '\n' ' ')" ;;
        esac
    fi

    # Cost is no longer reported per story. It used to come from the single `claude -p`
    # envelope; a story is now several sessions, and summing their costs would mean
    # parsing each one here, which is bookkeeping this script should not own. The session
    # ids are in the pipeline log if a cost question comes up.

    # Run artifacts live in the worktree under docs/workflow/, which is
    # gitignored — they would die with the worktree. Move them into the main
    # tree so report.py can read them.
    local wt_run
    for wt_run in "$worktree"/docs/workflow/run-*/; do
        [[ -d "$wt_run" ]] || continue
        run_dir_name="$(basename "${wt_run%/}")"
        cp -a "${wt_run%/}" "$WORKFLOW_DIR/" 2>/dev/null || true
        run_dir_rel="docs/workflow/$run_dir_name"
    done

    # Diff and commit list, captured before the worktree goes away.
    local diffstat="" commits=""
    if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$branch"; then
        diffstat=$(git -C "$REPO_ROOT" diff --shortstat "master...$branch" || true)
        commits=$(git -C "$REPO_ROOT" log --format='%h %s' "master..$branch" || true)
        git -C "$REPO_ROOT" diff "master...$branch" \
            > "$RESULTS_DIR/$story_id.diff" 2>/dev/null || true
    fi

    if [[ -z "$commits" && "$verdict" == "complete" ]]; then
        verdict="empty"; reason="pipeline completed but produced no commits"
    fi

    git -C "$REPO_ROOT" worktree remove --force "$worktree" 2>/dev/null || true
    git -C "$REPO_ROOT" worktree prune 2>/dev/null || true
    CURRENT_WORKTREE=""

    end_epoch=$(date +%s); finished="$(date -Is)"

    write_result "$story_id" "$story_title" "$branch" "$verdict" "$reason" \
        "$started" "$finished" "$(( end_epoch - start_epoch ))" "$exit_code" \
        "$cost" "$session" "$run_dir_rel" "$diffstat" "$commits"

    # The story file is the queue: move it out so the next run does not retry it.
    local dest_dir="$NIGHTLY_DIR/done"
    local status_field="complete"
    if [[ "$verdict" != "complete" && "$verdict" != "dry-run" ]]; then
        dest_dir="$NIGHTLY_DIR/failed"
        status_field="$verdict"
    fi

    if (( ! DRY_RUN )); then
        python3 "$SCRIPT_DIR/story.py" stamp "$story_file" \
            "status=$status_field" "branch=$branch" "run=$run_dir_rel" \
            "verdict=$verdict" "started=$started" "finished=$finished"
        mkdir -p "$dest_dir"
        mv "$story_file" "$dest_dir/"
    fi

    log "   → $verdict  ${diffstat:-no changes}"
    [[ "$verdict" == "complete" || "$verdict" == "dry-run" ]]
}

write_result() {
    python3 - "$RESULTS_DIR" "$@" <<'PY'
import json, sys
results_dir = sys.argv[1]
keys = ["id", "title", "branch", "verdict", "reason", "started", "finished",
        "duration_s", "exit_code", "cost_usd", "session_id", "run_dir",
        "diffstat", "commits"]
vals = sys.argv[2:]
rec = dict(zip(keys, vals + [""] * (len(keys) - len(vals))))
for k in ("duration_s", "exit_code"):
    try:
        rec[k] = int(rec[k])
    except (ValueError, TypeError):
        rec[k] = 0
try:
    rec["cost_usd"] = json.loads(rec["cost_usd"] or "null")
except json.JSONDecodeError:
    rec["cost_usd"] = None
rec["commits"] = [c for c in (rec["commits"] or "").splitlines() if c.strip()]
with open(f"{results_dir}/{rec['id']}.json", "w", encoding="utf-8") as fh:
    json.dump(rec, fh, indent=2)
PY
}

# ------------------------------------------------------------ the thin executor --
#
# Everything the old wrapper delegated to a model — decide the stage, count the
# round-trips, resolve the gates, notice it was stuck — lives in the driver now. What is
# left is a loop with no opinion: ask for the next step, perform it, hand the result back.
#
# Exit codes: 0 done · 1 aborted, errored or out of budget · 2 a gate appeared that the
# policy would not answer, which is a gap in the policy table and a bug worth filing.

# One field out of a JSON object on stdin — python3, because the runner host does not
# guarantee jq.
jfield() {
    python3 -c '
import json, sys
try:
    value = json.load(sys.stdin).get(sys.argv[1])
except Exception:
    value = None
if isinstance(value, (dict, list)):
    print(json.dumps(value))
elif value is None:
    print("")
else:
    print(value)' "$1"
}

run_pipeline() {
    local worktree="$1" story_rel="$2" err_log="$3"
    local driver="$worktree/scripts/forge-driver.mjs"
    local out action agent prompt run_dir waits=0 turns=0

    : > "$err_log"
    out=$(cd "$worktree" && "$NODE_BIN" "$driver" start --args "$story_rel" --policy auto 2>>"$err_log")
    if [[ -z "$out" ]]; then
        log "   the driver printed nothing for start — see $err_log"
        return 1
    fi

    # Every call after this one names the run directory. `next` with no `--run` is an
    # error by design — the driver will not guess which run in the directory is
    # meant — and a bare `next` here killed every story after its first agent while
    # the acceptance greps went on passing, because a grep can prove a filename is
    # present and cannot prove a call is legal.
    run_dir=$(printf '%s' "$out" | jfield run_dir)
    if [[ -z "$run_dir" ]]; then
        log "   start returned no run_dir — see $err_log"
        return 1
    fi

    while (( turns < MAX_TURNS )); do
        turns=$(( turns + 1 ))
        action=$(printf '%s' "$out" | jfield action)

        case "$action" in
            invoke_agent)
                agent=$(printf '%s' "$out" | jfield agent)
                prompt=$(printf '%s' "$out" | jfield task_prompt)
                log "   [$turns] $agent"
                argv=()
                host_argv argv "$prompt"
                ( cd "$worktree" && timeout --signal=TERM --kill-after=60s "$STORY_TIMEOUT" \
                    "${argv[@]}" ) >> "$err_log" 2>&1
                # An agent that crashed still left something in the run directory, and
                # the driver is what decides what a missing or broken handoff means.
                # Pre-empting that judgement here would be pipeline logic.
                out=$(cd "$worktree" && "$NODE_BIN" "$driver" next --run "$run_dir" 2>>"$err_log")
                ;;
            ask_user)
                log "   UNANSWERED GATE $(printf '%s' "$out" | jfield gate): the policy has no rule for it, and inventing one here is the thing this rewrite removed"
                return 2
                ;;
            wait)
                waits=$(( waits + 1 ))
                if (( waits > 2 )); then
                    log "   still waiting after $waits attempts — giving up the story"
                    return 1
                fi
                log "   $(printf '%s' "$out" | jfield note) (attempt $waits)"
                sleep 5
                out=$(cd "$worktree" && "$NODE_BIN" "$driver" next --run "$run_dir" 2>>"$err_log")
                ;;
            done)
                log "   done in $turns step(s)"
                return 0
                ;;
            abort)
                log "   aborted: $(printf '%s' "$out" | jfield reason)"
                return 1
                ;;
            error)
                log "   error: $(printf '%s' "$out" | jfield error)"
                return 1
                ;;
            *)
                log "   unreadable action from the driver: ${out:0:200}"
                return 1
                ;;
        esac
    done

    log "   exceeded MAX_TURNS=$MAX_TURNS without finishing"
    return 1
}

# ------------------------------------------------------------------- driver --

if [[ -n "$SINGLE_STORY" ]]; then
    [[ -f "$SINGLE_STORY" ]] || die "story file not found: $SINGLE_STORY"
    STORIES=$(printf '%s\t%s\t%s\n' "$SINGLE_STORY" \
        "$(python3 "$SCRIPT_DIR/story.py" get "$SINGLE_STORY" id)" \
        "$(python3 "$SCRIPT_DIR/story.py" get "$SINGLE_STORY" title)")
else
    STORIES=$(python3 "$SCRIPT_DIR/story.py" list "$NIGHTLY_DIR")
fi

if [[ -z "${STORIES//[[:space:]]/}" ]]; then
    log "no pending stories in $NIGHTLY_DIR — nothing to do"
    exit 0
fi

TOTAL=$(printf '%s\n' "$STORIES" | grep -c . || true)
log "nightly forge — $TOTAL pending story/stories, timeout $STORY_TIMEOUT each"
(( DRY_RUN )) && log "DRY RUN — no $FORGE_HOST calls will be made"

COUNT=0 OK=0 BAD=0
while IFS=$'\t' read -r story_file story_id story_title; do
    [[ -z "$story_file" ]] && continue

    if (( MAX_STORIES > 0 && COUNT >= MAX_STORIES )); then
        log "MAX_STORIES=$MAX_STORIES reached — stopping"; break
    fi
    if (( $(date +%s) - RUN_START >= NIGHTLY_BUDGET_SECONDS )); then
        log "nightly budget of ${NIGHTLY_BUDGET_SECONDS}s exhausted — stopping"; break
    fi

    COUNT=$(( COUNT + 1 ))
    if run_story "$story_file" "$story_id" "$story_title"; then
        OK=$(( OK + 1 ))
    else
        BAD=$(( BAD + 1 ))
    fi
done <<< "$STORIES"

log "done — $COUNT run, $OK ok, $BAD not ok"

if (( ! SKIP_REPORT )) && (( COUNT > 0 )); then
    log "writing report"
    REPORT_ARGS=(--date "$RUN_DATE" --repo "$REPO_ROOT"
                 --host "$FORGE_HOST" --host-bin "${HOST_BIN[0]}")
    [[ -n "$FORGE_HOST_MODEL" ]] && REPORT_ARGS+=(--host-model "$FORGE_HOST_MODEL")
    # A dry run has no real record to summarise, so don't spend a call on it.
    (( DRY_RUN )) && REPORT_ARGS+=(--no-summary)
    python3 "$SCRIPT_DIR/report.py" "${REPORT_ARGS[@]}" \
        || log "report generation failed (results are in $RESULTS_DIR)"
fi

exit 0
