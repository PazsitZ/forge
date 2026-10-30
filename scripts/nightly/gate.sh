#!/usr/bin/env bash
# gate.sh — deterministic gate resolution for /forge-legacy-autopilot.
#
#   usage: gate.sh <run_dir> <gate_name>
#
# The autopilot orchestrator is an LLM. Counting how many times a gate has been
# reached is exactly the kind of bookkeeping an LLM gets wrong, and a wrongly
# confident model that miscounts routes around the one correction round the
# policy guarantees. So the count lives here, in a file, and the orchestrator is
# told to obey the printed verdict verbatim.
#
# Policy: first arrival at a gate sends the work back once; the second arrival
# approves regardless of the agent's self-reported certainty.
#
#   gate                      1st arrival   2nd+ arrival
#   plan_approval             REVISE        APPROVE
#   review_approval           FIX           APPROVE
#   dispatcher_unsure[_*]     RETRY         PROCEED
#   docs_sync                 APPLY         APPLY
#   escalation_<agent>        RETRY         ABORT once 3 loops are reached
#
# [BLOCKING] is the one exception and aborts at any pass. It does not mean "the
# planner is unsure" — autopilot resolves uncertainty by deciding (see §2c of
# the command). It means a genuinely unresolvable external dependency, and
# building on top of one produces garbage rather than a reviewable branch.
#
# Every call appends to <run_dir>/.autopilot-gates.log, which report.py reads
# back as the run's gate trail.

set -euo pipefail

RUN_DIR="${1:-}"
GATE="${2:-}"

if [[ -z "$RUN_DIR" || -z "$GATE" ]]; then
    echo "usage: gate.sh <run_dir> <gate_name>" >&2
    exit 2
fi

LOG="$RUN_DIR/.autopilot-gates.log"
PLAN="$RUN_DIR/plan.md"
PLANNER_LOG="$RUN_DIR/planner.md"
FINDINGS="$RUN_DIR/review-findings.md"

mkdir -p "$RUN_DIR"
touch "$LOG"

# Arrivals at this gate BEFORE the current one.
prior_count() {
    grep -cP "^[^\t]*\t\Q$1\E\t" "$LOG" 2>/dev/null || true
}

# Body of a `## <name>` section, up to the next `## ` heading.
section() {
    awk -v want="$2" '
        /^##[[:space:]]/ {
            name = $0
            sub(/^##[[:space:]]+/, "", name)
            sub(/[[:space:]]+$/, "", name)
            inside = (tolower(name) == tolower(want))
            next
        }
        inside { print }
    ' "$1" 2>/dev/null || true
}

REQUIRED_SECTIONS=(
    "Context" "Scope" "Reachability" "Requirements"
    "Implementation steps" "Existing patterns to reuse"
    "Out of scope" "Open questions"
)

PROBLEMS=()
BLOCKING=0

validate_plan() {
    if [[ ! -f "$PLAN" ]]; then
        PROBLEMS+=("plan.md does not exist at $PLAN")
        return
    fi

    # (1) every required section present and non-empty
    local sect body
    for sect in "${REQUIRED_SECTIONS[@]}"; do
        if ! grep -qiP "^##[[:space:]]+\Q$sect\E[[:space:]]*$" "$PLAN"; then
            PROBLEMS+=("missing required section: ## $sect")
            continue
        fi
        body=$(section "$PLAN" "$sect" | tr -d '[:space:]')
        if [[ -z "$body" ]]; then
            PROBLEMS+=("section is empty: ## $sect")
        fi
    done

    # (2) Reachability must be a table with real rows, none marked NO
    local reach rows no_rows
    reach=$(section "$PLAN" "Reachability")
    rows=$(printf '%s\n' "$reach" | grep -cP '^\s*\|(?!\s*-)(?!\s*:?-)' || true)
    # discount the header row
    if (( rows <= 1 )); then
        PROBLEMS+=("Reachability table has no data rows — every touched symbol must have one")
    else
        no_rows=$(printf '%s\n' "$reach" | grep -cP '^\s*\|.*\bNO\b' || true)
        if (( no_rows > 0 )); then
            PROBLEMS+=("Reachability has $no_rows row(s) marked NO — unreachable code must not be planned")
        fi
    fi

    # (3) [BLOCKING] — hard abort at any pass, see header
    local blocking
    blocking=$(grep -cF '[BLOCKING]' "$PLAN" || true)
    if (( blocking > 0 )); then
        BLOCKING=1
        PROBLEMS+=("$blocking [BLOCKING] item(s) in the plan — genuinely unresolvable, cannot proceed")
    fi

    # (4) the planner must actually have dispatched a researcher
    if [[ -f "$PLANNER_LOG" ]]; then
        local did
        did=$(section "$PLANNER_LOG" "did")
        printf '%s\n' "$did" | grep -qP '^\s*[-*]\s*researcher\s*:' \
            || PROBLEMS+=("planner.md '## did' records no '- researcher:' dispatch — the plan was written without codebase verification")
    else
        PROBLEMS+=("planner.md handoff log does not exist at $PLANNER_LOG")
    fi

    # (5) autopilot's own guesses — surfaced so the one correction round can firm them up
    local decisions low med
    decisions=$(section "$PLAN" "Autopilot decisions")
    if [[ -n "${decisions//[[:space:]]/}" ]]; then
        low=$(printf '%s\n' "$decisions" | grep -cP '^\s*\|.*\|\s*low\s*\|' || true)
        med=$(printf '%s\n' "$decisions" | grep -cP '^\s*\|.*\|\s*medium\s*\|' || true)
        if (( low > 0 )); then
            PROBLEMS+=("$low autopilot decision(s) recorded at LOW confidence — re-resolve each against docs/lessons/, AGENTS.md, or the researcher subagent before settling")
        fi
        if (( med > 0 )); then
            PROBLEMS+=("$med autopilot decision(s) at medium confidence — cite a concrete source for each or downgrade the claim")
        fi
    fi
}

emit() {
    local verdict="$1" pass="$2"
    printf '%s\t%s\t%s\n' "$(date -Is)" "$GATE" "$verdict" >> "$LOG"
    echo "VERDICT: $verdict"
    echo "GATE: $GATE"
    echo "PASS: $pass"
    echo "INSTRUCTION:"
    if (( ${#PROBLEMS[@]} == 0 )); then
        echo "(none)"
    else
        printf -- '- %s\n' "${PROBLEMS[@]}"
    fi
    exit 0
}

COUNT=$(prior_count "$GATE")
PASS=$(( COUNT + 1 ))

case "$GATE" in
    plan_approval)
        validate_plan
        if (( BLOCKING == 1 )); then
            emit ABORT "$PASS"
        fi
        if (( PASS == 1 )) && (( ${#PROBLEMS[@]} > 0 )); then
            emit REVISE "$PASS"
        fi
        PROBLEMS=()
        emit APPROVE "$PASS"
        ;;

    review_approval)
        if (( PASS == 1 )); then
            if [[ -f "$FINDINGS" ]]; then
                PROBLEMS+=("apply every finding in $FINDINGS, then return for re-review")
            else
                PROBLEMS+=("review-findings.md is missing at $FINDINGS — qa-reviewer did not complete its contract")
            fi
            emit FIX "$PASS"
        fi
        PROBLEMS=()
        emit APPROVE "$PASS"
        ;;

    dispatcher_unsure*)
        if (( PASS == 1 )); then
            PROBLEMS+=("re-invoke the same agent with the dispatcher's concern; resolve it from evidence rather than restating the uncertainty")
            emit RETRY "$PASS"
        fi
        PROBLEMS=()
        emit PROCEED "$PASS"
        ;;

    docs_sync)
        PROBLEMS+=("apply every pending entry in docs-updates.md; where a pending entry poses a question, resolve it the same way the planner resolves questions (docs/lessons/, AGENTS.md, project docs) and record the choice")
        emit APPLY "$PASS"
        ;;

    escalation_*)
        if (( PASS >= 3 )); then
            PROBLEMS+=("escalation limit (3) reached for ${GATE#escalation_} — the pipeline is looping and cannot converge unattended")
            emit ABORT "$PASS"
        fi
        PROBLEMS+=("escalation $PASS of 3 for ${GATE#escalation_}")
        emit RETRY "$PASS"
        ;;

    *)
        echo "gate.sh: unknown gate \"$GATE\"" >&2
        exit 2
        ;;
esac
