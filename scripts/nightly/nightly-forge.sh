#!/usr/bin/env bash
# nightly-forge.sh — unattended forge runs over the docs/nightly/ story queue.
#
# Each story gets its own git worktree and its own feature branch, so the main
# checkout is never touched: no branch switching under an open editor, no stash
# dance, and a crash leaves your working tree exactly as it was.
#
#   nightly-forge.sh                      every pending story, in priority order
#   nightly-forge.sh --story <file>       one specific story
#   nightly-forge.sh --dry-run            everything except the claude call
#   MAX_STORIES=1 nightly-forge.sh        stop after the first story
#
# Env: MAX_STORIES, STORY_TIMEOUT, NIGHTLY_BUDGET_SECONDS, WORKTREE_BASE,
#      CLAUDE_BIN, SKIP_REPORT.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

NIGHTLY_DIR="$REPO_ROOT/docs/nightly"
WORKFLOW_DIR="$REPO_ROOT/docs/workflow"
WORKTREE_BASE="${WORKTREE_BASE:-$(dirname "$REPO_ROOT")/.raz-nightly}"
LOCK_FILE="${LOCK_FILE:-/tmp/raz-nightly.lock}"

CLAUDE_BIN="${CLAUDE_BIN:-claude}"
MAX_STORIES="${MAX_STORIES:-0}"                       # 0 = unlimited
STORY_TIMEOUT="${STORY_TIMEOUT:-25m}"
NIGHTLY_BUDGET_SECONDS="${NIGHTLY_BUDGET_SECONDS:-21600}"   # 6h
SKIP_REPORT="${SKIP_REPORT:-0}"

DRY_RUN=0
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
    "Bash(bash scripts/nightly/gate.sh:*)"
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

while (( $# )); do
    case "$1" in
        --dry-run)  DRY_RUN=1 ;;
        --story)    SINGLE_STORY="${2:-}"; shift ;;
        --max)      MAX_STORIES="${2:-}"; shift ;;
        -h|--help)  usage ;;
        *)          die "unknown argument: $1" ;;
    esac
    shift
done

# ---------------------------------------------------------------- preflight --

command -v git >/dev/null   || die "git not found"
[[ -d "$NIGHTLY_DIR" ]]     || die "$NIGHTLY_DIR does not exist"
[[ -x "$SCRIPT_DIR/gate.sh" ]] || die "gate.sh is not executable"

if (( ! DRY_RUN )); then
    command -v "$CLAUDE_BIN" >/dev/null \
        || die "claude CLI not found (looked for '$CLAUDE_BIN'; set CLAUDE_BIN)"
fi

# gate.sh is invoked by the autopilot from inside the worktree, by relative
# path. A worktree only ever contains committed files, so an uncommitted
# scripts/nightly/ means every story fails at its first gate.
git -C "$REPO_ROOT" ls-files --error-unmatch scripts/nightly/gate.sh >/dev/null 2>&1 \
    || die "scripts/nightly/gate.sh is not committed — worktrees would not have it. Commit scripts/nightly/ first."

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
    git -C "$REPO_ROOT" worktree add --quiet -b "$branch" "$worktree" master \
        || { log "   worktree creation failed"; return 1; }
    CURRENT_WORKTREE="$worktree"

    # .claude (agents, commands, hooks), .venv and .env are all gitignored, so a
    # fresh worktree has none of them. data/ is deliberately NOT symlinked: it is
    # only partly gitignored, so a symlink would end up committed by `git add -A`,
    # and DATA_ROOT points elsewhere anyway.
    local link
    for link in .claude .venv .env; do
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
        log "   [dry-run] would run: $CLAUDE_BIN -p \"/forge-legacy-autopilot $story_rel\""
        verdict="dry-run"
    else
        local out_json="$RESULTS_DIR/$story_id.claude.json"
        local err_log="$RESULTS_DIR/$story_id.stderr.log"
        set +e
        ( cd "$worktree" && timeout --signal=TERM --kill-after=60s "$STORY_TIMEOUT" \
            "$CLAUDE_BIN" -p "/forge-legacy-autopilot $story_rel" \
                --permission-mode dontAsk \
                --allowedTools "${ALLOWED_TOOLS[@]}" \
                --settings "$SCRIPT_DIR/nightly-settings.json" \
                --output-format json ) > "$out_json" 2> "$err_log"
        exit_code=$?
        set -e

        if (( exit_code == 124 || exit_code == 137 )); then
            verdict="timed-out"; reason="exceeded STORY_TIMEOUT=$STORY_TIMEOUT"
        elif (( exit_code != 0 )); then
            verdict="failed"; reason="claude exited $exit_code: $(tail -c 400 "$err_log" | tr '\n' ' ')"
        else
            verdict="complete"
        fi

        if [[ -s "$out_json" ]]; then
            cost=$(python3 -c '
import json,sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    print("null"); raise SystemExit
print(json.dumps(d.get("total_cost_usd")))' "$out_json" 2>/dev/null || echo null)
            session=$(python3 -c '
import json,sys
try:
    print(json.load(open(sys.argv[1])).get("session_id",""))
except Exception:
    print("")' "$out_json" 2>/dev/null || echo "")
        fi
    fi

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
(( DRY_RUN )) && log "DRY RUN — no claude calls will be made"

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
    REPORT_ARGS=(--date "$RUN_DATE" --repo "$REPO_ROOT" --claude-bin "$CLAUDE_BIN")
    # A dry run has no real record to summarise, so don't spend a call on it.
    (( DRY_RUN )) && REPORT_ARGS+=(--no-summary)
    python3 "$SCRIPT_DIR/report.py" "${REPORT_ARGS[@]}" \
        || log "report generation failed (results are in $RESULTS_DIR)"
fi

exit 0
