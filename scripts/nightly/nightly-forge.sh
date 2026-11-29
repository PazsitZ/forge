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
#   nightly-forge.sh --check-host         is that CLI usable (binary, credential, cap)?
#   MAX_STORIES=1 nightly-forge.sh        stop after the first story
#
# The orchestrator is the driver, not a model. Each story runs
# `forge-driver.mjs start --policy auto`; this script does only what the JSON it prints
# asks — run the agent, hand the result back, repeat. Nothing here routes, and nothing
# here answers a gate.
#
# Env: MAX_STORIES, STORY_TIMEOUT, NIGHTLY_BUDGET_SECONDS, WORKTREE_BASE, NIGHTLY_BASE,
#      NODE_BIN, MAX_TURNS, SKIP_REPORT.
#      FORGE_HOST (claude | claude-api | pi), FORGE_HOST_CMD, FORGE_HOST_MODEL,
#      FORGE_API_KEY_FILE, NIGHTLY_ALLOWED_TOOLS, NIGHTLY_STORY_BUDGET_USD, NIGHTLY_BUDGET_USD.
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
# Money, for a metered host. `--max-budget-usd` is handed to each agent session so a stuck
# story stops spending inside the call; NIGHTLY_BUDGET_USD is summed from the envelopes between
# stories, so the worst-case overrun is the story already in flight, not the rest of the night.
NIGHTLY_STORY_BUDGET_USD="${NIGHTLY_STORY_BUDGET_USD:-4}"
NIGHTLY_BUDGET_USD="${NIGHTLY_BUDGET_USD:-10}"
SKIP_REPORT="${SKIP_REPORT:-0}"

DRY_RUN=0
PRINT_HOST=0
CHECK_HOST=0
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
# `claude-api` is the same CLI driven by an API key instead of a subscription login: an expired
# OAuth session used to stop every unattended run with nothing on disk to show for the night.
# It is a separate host, not a flag, because the difference is not cosmetic — it bills per token,
# so it carries a spend cap and names its model, and it needs a credential file that the
# subscription path has no reason to have.
FORGE_API_KEY_FILE="${FORGE_API_KEY_FILE:-$HOME/.config/forge/anthropic-api-key}"

# HOST_NEEDS_KEY — a metered credential file must exist. HOST_AUTH_CHECK — the CLI can be asked
# whether it holds a usable credential at all (`auth status`), which is the difference between
# "the key file exists" and "tonight will authenticate".
case "$FORGE_HOST" in
    claude)     HOST_BIN=("${FORGE_HOST_CMD:-${CLAUDE_BIN:-claude}}"); HOST_NEEDS_KEY=0; HOST_AUTH_CHECK=1 ;;
    claude-api) HOST_BIN=("${FORGE_HOST_CMD:-${CLAUDE_BIN:-claude}}"); HOST_NEEDS_KEY=1; HOST_AUTH_CHECK=1 ;;
    pi)         HOST_BIN=("${FORGE_HOST_CMD:-pi}");                    HOST_NEEDS_KEY=0; HOST_AUTH_CHECK=0 ;;
    *)          die "FORGE_HOST=$FORGE_HOST is not a host this nightly knows (claude, claude-api, pi)" ;;
esac

# Read the metered credential and put it where the CLI looks for it. Exported, never passed as
# an argument: argv lands in the pipeline log and in `ps`, and a key in either place is a key
# that has to be rotated. The file lives outside the repo for the same reason — a worktree only
# copies committed files, and a secret committed by a story's `git add -A` is not theory.
load_api_key() {
    [[ -r "$FORGE_API_KEY_FILE" ]] || return 1
    local key
    key="$(head -n1 "$FORGE_API_KEY_FILE" | tr -d '[:space:]')"
    [[ -n "$key" ]] || return 1
    export ANTHROPIC_API_KEY="$key"
}

# Is this host able to run a story right now? Answers before any story is queued, because what
# it prevents is a night of per-story failures in a log somebody reads at 07:00. Loads the
# metered credential as a side effect, so the preflight calls it and the export it performs is
# what the story loop and the report then inherit.
check_host() {
    local ok=0 mode
    if command -v "${HOST_BIN[0]}" >/dev/null; then
        log "ok    host=$FORGE_HOST bin=$(command -v "${HOST_BIN[0]}")"
    else
        log "FAIL  ${HOST_BIN[0]} not found — set FORGE_HOST_CMD (or CLAUDE_BIN for a claude host)"
        return 1
    fi
    if (( HOST_NEEDS_KEY )); then
        if [[ ! -r "$FORGE_API_KEY_FILE" ]]; then
            log "FAIL  no key: FORGE_API_KEY_FILE=$FORGE_API_KEY_FILE is missing or unreadable"
            log "      create it: install -m 600 /dev/null '$FORGE_API_KEY_FILE' && \$EDITOR '$FORGE_API_KEY_FILE'"
            ok=1
        else
            mode="$(stat -c '%a' "$FORGE_API_KEY_FILE" 2>/dev/null || echo unknown)"
            [[ "$mode" == 600 || "$mode" == 400 ]] \
                || { log "FAIL  $FORGE_API_KEY_FILE is mode $mode — a metered credential should be 600"; ok=1; }
            load_api_key || { log "FAIL  $FORGE_API_KEY_FILE is empty"; ok=1; }
            log "ok    key=$FORGE_API_KEY_FILE (value not printed)"
        fi
        log "info  cap=\$${NIGHTLY_STORY_BUDGET_USD}/story, \$${NIGHTLY_BUDGET_USD}/night"
    fi
    if (( HOST_AUTH_CHECK )); then
        # A file on disk is not a credential; the CLI is what decides. Asked last, because the
        # metered path only reports `api_key` once the key above is in the environment.
        # Captured before parsing, not piped: under `pipefail` a CLI that answers and then exits
        # non-zero would make the parser look like it failed, and the fallback would print a
        # second, contradicting state on the next line.
        local raw state
        raw="$("${HOST_BIN[0]}" auth status 2>/dev/null || true)"
        state="$(printf '%s' "$raw" | python3 -c '
import json, sys
try:
    status = json.load(sys.stdin)
except Exception:
    status = None
if not isinstance(status, dict) or "loggedIn" not in status:
    # An answer that is not this shape is not evidence of anything: neither a stub host in a
    # test nor an older CLI should be read as "logged out".
    print("unknown none"); raise SystemExit
print(("ok" if status.get("loggedIn") else "no") + " " + str(status.get("authMethod") or "none"))' 2>/dev/null || echo "unknown none")"
        case "$state" in
            ok\ *)   log "ok    authenticated as ${state#ok }" ;;
            no\ *)   log "FAIL  not authenticated (authMethod=${state#no })"
                     log "      a claude host: run 'claude /login', or switch to FORGE_HOST=claude-api"
                     ok=1 ;;
            *)       log "info  this CLI did not answer 'auth status' — credential state unknown"
                     ;;
        esac
    fi
    return "$ok"
}

# The argv for one stage agent, prompt last. A function, not a call site, so that
# `--print-host` and the story loop cannot drift apart — one reports what the other runs.
#   $1 — name of the caller's array to fill
#   $2 — the prompt
host_argv() {
    local -n out_ref="$1"
    local prompt="$2"
    case "$FORGE_HOST" in
        claude|claude-api)
            # In dontAsk mode Claude auto-allows read-only Bash; only mutating commands need
            # listing. An unlisted tool call aborts the session rather than prompting, so the
            # allow-list below is the difference between a finished story and a wasted one.
            # The settings file is the tool-guard hook, and both claude hosts load it: an API
            # key is a way to authenticate, not a reason to run unattended and unguarded.
            out_ref=("${HOST_BIN[@]}" -p "$prompt"
                --permission-mode dontAsk
                --allowedTools "${ALLOWED_TOOLS[@]}"
                --settings "$SCRIPT_DIR/nightly-settings.json")
            if [[ "$FORGE_HOST" == claude-api ]]; then
                # An API account has no subscription behind it to inherit a default from, and a
                # metered loop needs to stop on its own rather than on STORY_TIMEOUT alone.
                [[ -n "$FORGE_HOST_MODEL" ]] && out_ref+=(--model "$FORGE_HOST_MODEL")
                out_ref+=(--max-budget-usd "$NIGHTLY_STORY_BUDGET_USD")
            fi
            out_ref+=(--output-format json)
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
        --print-host)  PRINT_HOST=1 ;;
        --check-host)  CHECK_HOST=1 ;;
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
    if (( HOST_NEEDS_KEY )); then
        # Status, never the value: this output goes into logs and, during an incident, into
        # somebody's pasted transcript.
        printf 'FORGE_HOST_KEY=%s (%s)\n' "$FORGE_API_KEY_FILE" \
            "$([[ -r "$FORGE_API_KEY_FILE" ]] && echo present || echo missing)"
    fi
    exit 0
fi

# Also answered before preflight: `--check-host` on a machine with no story queue is the normal
# way to find out that tonight would not have run.
if (( CHECK_HOST )); then
    check_host && exit 0 || exit 1
fi

# ---------------------------------------------------------------- preflight --

command -v git >/dev/null   || die "git not found"
[[ -d "$NIGHTLY_DIR" ]]     || die "$NIGHTLY_DIR does not exist"
git -C "$REPO_ROOT" rev-parse --verify --quiet "${NIGHTLY_BASE}^{commit}" >/dev/null \
    || die "NIGHTLY_BASE=$NIGHTLY_BASE is not a commit here — stories would have no base to branch from"
# Pinned now, so "what did this story change" cannot drift if the base branch moves during the
# night — and so a story is measured against the commit it actually started from.
NIGHTLY_BASE_SHA="$(git -C "$REPO_ROOT" rev-parse "${NIGHTLY_BASE}^{commit}")"

if (( ! DRY_RUN )); then
    check_host >/dev/null \
        || die "host '$FORGE_HOST' is not usable — run 'nightly-forge.sh --check-host' to see which part"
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
# What the last story cost, in dollars, or `null` when the host reports nothing (pi). Set by
# run_story, read by the nightly spend cap below.
LAST_COST="null"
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
    local session="" run_dir_rel="" run_dir_name=""

    started="$(date -Is)"; start_epoch=$(date +%s)
    log "── $story_id — $story_title"

    # A rehearsal leaves the repository as it found it. Rehearsing used to create the real branch,
    # and the real run refuses to clobber an existing one — so the documented `--dry-run` step
    # poisoned the night it rehearsed: run it once and the story never runs. It now says what it
    # would do and touches nothing.
    if (( DRY_RUN )); then
        log "   [dry-run] would branch $branch from $NIGHTLY_BASE into $worktree"
        log "   [dry-run] would run: node scripts/forge-driver.mjs start --args docs/nightly/.incoming/$(basename "$story_file") --policy auto"
        write_result "$story_id" "$story_title" "$branch" dry-run "not run — dry run" \
            "$started" "$(date -Is)" 0 0 null "" "" "" "$NIGHTLY_BASE"
        return 0
    fi

    if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$branch"; then
        log "   branch $branch already exists — skipping to avoid clobbering it"
        write_result "$story_id" "$story_title" "$branch" skipped \
            "branch $branch already exists; delete or rename it to re-run" \
            "$started" "$(date -Is)" 0 0 null "" "" "" "$NIGHTLY_BASE"
        return 1
    fi

    rm -rf "$worktree"
    git -C "$REPO_ROOT" worktree add --quiet -b "$branch" "$worktree" "$NIGHTLY_BASE" \
        || { log "   worktree creation failed"; return 1; }
    CURRENT_WORKTREE="$worktree"

    # .claude / .pi (agents, commands, hooks), .venv and .env are host environment, not story
    # work, so a fresh worktree has none of them — and a host with no agent definitions answers
    # "unknown agent" for every stage. data/ is deliberately NOT symlinked: it is
    # only partly gitignored, so a symlink would end up committed by `git add -A`,
    # and DATA_ROOT points elsewhere anyway. The same argument covers the links themselves: git
    # ignores .claude, .pi and .env, but a project that does not ignore .venv would get the
    # harness's symlink into the story commit, so the list is named once and unstaged there.
    HARNESS_LINKS=(.claude .pi .venv .env)
    local link
    for link in "${HARNESS_LINKS[@]}"; do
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

    if (( ! DRY_RUN )); then
        local err_log="$RESULTS_DIR/$story_id.pipeline.log"
        set +e
        run_pipeline "$worktree" "$story_rel" "$err_log"
        exit_code=$?
        set -e
        LAST_COST="$(sum_cost "$err_log")"

        # The driver's exit status is the verdict: 0 reached `done`, 1 aborted or
        # errored, 2 met a gate the policy would not answer. The last one is a gap in
        # the policy table, not a model failure, and names the gate in its own line.
        case "$exit_code" in
            0)       verdict="complete" ;;
            2)       verdict="failed"; reason="a gate reached the run under --policy auto, which refuses to answer gates — events.jsonl names it" ;;
            # No `124` case here, which used to promise a `timed-out` verdict that could never happen:
            # `timeout` wraps each call inside run_pipeline, so what comes back is the driver's status.
            *)       verdict="failed"; reason="pipeline exited $exit_code: $(tail -c 400 "$err_log" | tr '\n' ' ')" ;;
        esac

        if (( PIPELINE_TIMEOUT_CALLS > 0 )); then
            local noun="calls"; (( PIPELINE_CALLS == 1 )) && noun="call"
            local note="$PIPELINE_TIMEOUT_CALLS of $PIPELINE_CALLS host $noun killed at STORY_TIMEOUT=$STORY_TIMEOUT"
            reason="${reason:+$reason; }$note"
        fi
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

    # Nothing else commits. An agent spec ends at "the file is written", and the driver
    # deliberately owns no git action — so the harness, which owns the worktree's life and death,
    # commits the story's work before removing the tree. It used to remove it outright, and a
    # pipeline that had just spent an hour writing files reported `complete` over a branch with
    # zero commits.
    #
    # The story file itself stays out: it lives in .incoming/ and belongs to the queue, not to the
    # feature branch. Work from a story that did not finish is committed too and labelled as such —
    # a failed night is exactly when the half-finished tree is worth reading, and the verdict next
    # to it in the report says so.
    local commit_subject="nightly: $story_id — $story_title"
    [[ "$verdict" == "complete" ]] || commit_subject="$commit_subject (pipeline $verdict)"
    if [[ -d "$worktree" ]]; then
        # `add` takes no pathspec. Naming a path here — even inside `:(exclude)` — makes git check
        # it against .gitignore and exit 1 when it is ignored, and `docs/nightly` always is: that is
        # how this step committed nothing on the first night it ran, on a story with three files
        # written. Queue paths are therefore staged with everything and unstaged after. Errors go to
        # a file for the same reason — sending them to /dev/null is what made the silence readable
        # as "no changes".
        local git_log="$RESULTS_DIR/$story_id.git.log"
        if git -C "$worktree" add -A >>"$git_log" 2>&1 &&
           git -C "$worktree" reset -q -- docs/nightly "${HARNESS_LINKS[@]}" >>"$git_log" 2>&1 &&
           ! git -C "$worktree" diff --cached --quiet; then
            git -C "$worktree" \
                -c user.name="${GIT_AUTHOR_NAME:-forge nightly}" \
                -c user.email="${GIT_AUTHOR_EMAIL:-nightly@localhost}" \
                commit -q -m "$commit_subject" >>"$git_log" 2>&1 \
                || { verdict="failed"; reason="the pipeline finished but the work would not commit; the tree is kept at $worktree"; }
        fi
    fi

    # Diff and commit list, captured before the worktree goes away, and measured against the base
    # the branch was cut from — not against `master`. Measuring against master reported "96 files
    # changed" for a story that touched two, and it blinded the check below: a branch with no work
    # still had every commit between master and the base to list.
    local diffstat="" commits=""
    if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$branch"; then
        diffstat=$(git -C "$REPO_ROOT" diff --shortstat "$NIGHTLY_BASE_SHA...$branch" || true)
        commits=$(git -C "$REPO_ROOT" log --format='%h %s' "$NIGHTLY_BASE_SHA..$branch" || true)
        git -C "$REPO_ROOT" diff "$NIGHTLY_BASE_SHA...$branch" \
            > "$RESULTS_DIR/$story_id.diff" 2>/dev/null || true
    fi

    if [[ -z "$commits" && "$verdict" == "complete" ]]; then
        verdict="empty"; reason="pipeline completed but produced no commits"
    fi

    # Keep the tree only when committing failed: that is the one case where work would otherwise
    # be destroyed rather than reported.
    if [[ "$verdict" != "failed" || "$reason" != *"would not commit"* ]]; then
        git -C "$REPO_ROOT" worktree remove --force "$worktree" 2>/dev/null || true
        git -C "$REPO_ROOT" worktree prune 2>/dev/null || true
    else
        log "   keeping $worktree — the work is uncommitted"
    fi
    CURRENT_WORKTREE=""

    end_epoch=$(date +%s); finished="$(date -Is)"

    write_result "$story_id" "$story_title" "$branch" "$verdict" "$reason" \
        "$started" "$finished" "$(( end_epoch - start_epoch ))" "$exit_code" \
        "$LAST_COST" "$session" "$run_dir_rel" "$diffstat" "$commits" "$NIGHTLY_BASE"

    # The story file is the queue: move it out so the next run does not retry it. Only a real run
    # gets here — a dry run returned above without touching the queue or git.
    local dest_dir="$NIGHTLY_DIR/done"
    local status_field="complete"
    if [[ "$verdict" != "complete" ]]; then
        dest_dir="$NIGHTLY_DIR/failed"
        status_field="$verdict"
    fi

    python3 "$SCRIPT_DIR/story.py" stamp "$story_file" \
        "status=$status_field" "branch=$branch" "run=$run_dir_rel" \
        "verdict=$verdict" "started=$started" "finished=$finished"
    mkdir -p "$dest_dir"
    mv "$story_file" "$dest_dir/"

    log "   → $verdict  ${diffstat:-no changes}"
    [[ "$verdict" == "complete" ]]
}

write_result() {
    python3 - "$RESULTS_DIR" "$@" <<'PY'
import json, sys
results_dir = sys.argv[1]
keys = ["id", "title", "branch", "verdict", "reason", "started", "finished",
        "duration_s", "exit_code", "cost_usd", "session_id", "run_dir",
        # `base` belongs in the record (F-22): the diff next to it was measured against that ref, and
        # a reader — or the morning report — should not have to guess which one it was that night.
        "diffstat", "commits", "base"]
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

# What the host charged for one story, or `null` when it reports nothing. See cost.py for why
# absence is kept instead of being reported as 0.
sum_cost() {
    python3 "$SCRIPT_DIR/cost.py" "$1"
}

run_pipeline() {
    local worktree="$1" story_rel="$2" err_log="$3"
    # How many host calls this story made, and how many `timeout` killed. A killed call is not a
    # verdict — the driver sees no handoff and decides what that means, usually a retry — but two
    # 25-minute calls that returned nothing is most of a night, and the morning report has to say so
    # instead of showing a story that merely took three hours.
    PIPELINE_CALLS=0
    PIPELINE_TIMEOUT_CALLS=0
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
                PIPELINE_CALLS=$(( PIPELINE_CALLS + 1 ))
                local call_status=0
                ( cd "$worktree" && timeout --signal=TERM --kill-after=60s "$STORY_TIMEOUT" \
                    "${argv[@]}" ) >> "$err_log" 2>&1 || call_status=$?
                if [[ "$call_status" == 124 || "$call_status" == 137 ]]; then
                    PIPELINE_TIMEOUT_CALLS=$(( PIPELINE_TIMEOUT_CALLS + 1 ))
                    log "   host call $PIPELINE_CALLS killed at STORY_TIMEOUT=$STORY_TIMEOUT"
                fi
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

COUNT=0 OK=0 BAD=0 SPENT=0 MEASURED=0
while IFS=$'\t' read -r story_file story_id story_title; do
    [[ -z "$story_file" ]] && continue

    if (( MAX_STORIES > 0 && COUNT >= MAX_STORIES )); then
        log "MAX_STORIES=$MAX_STORIES reached — stopping"; break
    fi
    if (( $(date +%s) - RUN_START >= NIGHTLY_BUDGET_SECONDS )); then
        log "nightly budget of ${NIGHTLY_BUDGET_SECONDS}s exhausted — stopping"; break
    fi

    COUNT=$(( COUNT + 1 ))
    LAST_COST="null"
    if run_story "$story_file" "$story_id" "$story_title"; then
        OK=$(( OK + 1 ))
    else
        BAD=$(( BAD + 1 ))
    fi

    # Checked between stories, so the most a night can overrun is the story already running.
    # A host that reports no cost (pi) leaves SPENT at zero and the cap inert — silence here
    # would read as "free", so the summary line says which of the two it was.
    if [[ "$LAST_COST" != "null" ]]; then
        MEASURED=1
        SPENT="$(awk -v s="$SPENT" -v c="$LAST_COST" 'BEGIN { printf "%.4f", s + c }')"
        log "   metered \$$LAST_COST this story, \$$SPENT so far"
        if [[ -n "$NIGHTLY_BUDGET_USD" ]] &&
           (( $(awk -v s="$SPENT" -v m="$NIGHTLY_BUDGET_USD" 'BEGIN { print (s >= m + 0) ? 1 : 0 }') )); then
            log "metered spend \$$SPENT reached NIGHTLY_BUDGET_USD=\$$NIGHTLY_BUDGET_USD — stopping"
            break
        fi
    fi
done <<< "$STORIES"

if (( MEASURED )); then
    log "done — $COUNT run, $OK ok, $BAD not ok, \$$SPENT metered"
else
    log "done — $COUNT run, $OK ok, $BAD not ok ($FORGE_HOST reports no cost)"
fi

if (( ! SKIP_REPORT )) && (( COUNT > 0 )); then
    log "writing report"
    REPORT_ARGS=(--date "$RUN_DATE" --repo "$REPO_ROOT"
                 --host "$FORGE_HOST" --host-bin "${HOST_BIN[0]}")
    [[ -n "$FORGE_HOST_MODEL" ]] && REPORT_ARGS+=(--host-model "$FORGE_HOST_MODEL")
    REPORT_ARGS+=(--host-budget "$NIGHTLY_STORY_BUDGET_USD")
    REPORT_ARGS+=(--base "$NIGHTLY_BASE")
    # A dry run has no real record to summarise, so don't spend a call on it.
    (( DRY_RUN )) && REPORT_ARGS+=(--no-summary)
    python3 "$SCRIPT_DIR/report.py" "${REPORT_ARGS[@]}" \
        || log "report generation failed (results are in $RESULTS_DIR)"
fi

exit 0
