# Script-Driven Orchestrator — Node Driver Owns All Control Flow (C3)

## Context

`/forge`'s orchestrator previously encoded every routing, sequencing, escalation-counting, and
handoff-JSON-parsing decision as markdown prose inside `commands/forge.md`, with a `dispatcher`
subagent making the certainty→action call. That works fine on a strong model, but forge is a
distributable, dual-host (Claude Code + CoPilot) template meant to run reliably under smaller and
more varied LLM models, where prose-driven routing drifts — an LLM can misread a stage transition,
miscount an escalation loop, or malform the JSON it's supposed to relay.

Two alternatives were considered and rejected: a standalone terminal CLI (breaks the interactive
grill-me/approval-gate UX) and a Claude-Agent-SDK app (adds an API-key dependency forge doesn't
want). The chosen shape keeps `/forge` as the interactive slash-command entrypoint but moves all
control flow — mode detection, stage sequencing, routing, prompt rendering, escalation counting,
and state — out of the LLM and into a plain Node script. The LLM's only remaining job is the
creative per-stage work (plan/code/review/test/docs) and relaying the driver's decisions verbatim.
The dispatcher subagent, no longer needed once routing is a code lookup, is retired.

---

## What changes

### `scripts/forge-driver.mjs` *(new)*
Self-contained Node ESM driver (`node scripts/forge-driver.mjs start|next ...`), Node built-ins
only, no `package.json`. Owns mode detection (idea-first / doc-first / resume), the per-run state
file (`.forge-state.json`), the full stage machine (`planner → coder → qa-reviewer → test-writer →
docs-writer`, plus every escalation and approval-gate branch), per-stage prompt-template rendering,
and escalation-cap counting (max 3 re-entries per stage, counting both agent-driven escalations and
user Revise/Fix bounces). Emits exactly one JSON action object on stdout — `invoke_agent`,
`ask_user`, `done`, `abort`, or `error` — and nothing else; the host never constructs a prompt or a
routing decision itself.

| Symbol | Purpose |
|--------|---------|
| `doStart(argsRaw)` | Entry for the `start` verb — detects mode from `$ARGUMENTS`, seeds a new run directory + state file, or delegates to `doResume` |
| `doResume(argsRaw)` | Resumes an interrupted run: replays pending state from `.forge-state.json`, or (if that file is missing) reconstructs position by scanning handoff logs most-advanced-first |
| `doNext(runDirRaw, hasUserResponse, userResponse)` | Entry for the `next` verb — advances the stage machine off a completed agent handoff or a user's gate response |
| `routeAfterStage` / `processAfterPlanner`, `processAfterCoder`, `processAfterQaReviewer`, `processAfterTestWriter`, `processAfterDocsWriter` | The stage machine — certainty→action routing, auto-escalation, and the two approval gates |
| `GATES` | The 9 `ask_user` gates (2 approval gates, 2 "uncertain" gates, 5 escalation-cap gates) with their options, follow-up prompts, and generic question text |
| `resumeGateQuestion(runDir, gateName)` | Reconstructs the exact narrative-derived question text for the 4 narrative-concern gates when a run resumes mid-`ask_user`, instead of falling back to a generic question |
| `invokeAgent(state, agent, templateName, vars)` | Loads and interpolates a `scripts/prompts/*.md` template, returns the `invoke_agent` action |
| `askUser(state, gateName, question)` | Returns the `ask_user` action for a given gate |
| `composeSummary(state)` | Builds the final `done` summary from the run's accumulated handoff logs |
| `main()` | CLI entry point — parses argv, dispatches to `start`/`next`, writes a single JSON object to stdout, exits non-zero only on an internal driver failure |

### `scripts/prompts/*.md` *(new, 13 templates)*
Per-stage task-prompt templates the driver loads and interpolates at each step
(`planner-idea-first.md`, `planner-doc-first.md`, `planner-escalation.md`, `planner-revise.md`,
`coder-implement.md`, `coder-clarify.md`, `coder-fix-review.md`, `coder-fix-user.md`,
`coder-fix-testbug.md`, `qa-reviewer.md`, `test-writer.md`, `docs-writer.md`). This replaces the
inline prompt text that used to live directly in `commands/forge.md`; the rendered `task_prompt` is
now produced entirely by the driver and copied into `Task` verbatim.

### `commands/forge.md` *(modified)*
Rewritten from the full stage/dispatcher prose to a thin executor loop: run the driver, branch on
its JSON `action`, invoke exactly the one named subagent with the driver's `task_prompt` verbatim,
present `ask_user` prompts and relay the answer back to the driver, repeat until `done` / `abort` /
`error`. A new ORCHESTRATOR IDENTITY block makes explicit that the command must never author a
prompt, choose the next agent, parse a handoff, or count an escalation — all of that now belongs to
`scripts/forge-driver.mjs`. Bash is scoped to invoking the driver only.

### `bootstrap.md` *(modified)*
Added the `{driver-script}` project-level placeholder (the path to `forge-driver.mjs` in the target
install layout, e.g. `.claude/scripts/forge-driver.mjs` or `.github/scripts/forge-driver.mjs`) with
a host-permission note that Bash must be allowed to run it. Extended the search-replace step to also
cover `scripts/`, since the driver and its prompt templates carry the same `{...}` tokens as the
agent files. Removed the now-stale dispatcher references.

### `README.md` *(modified)*
Requirements now state Node.js is required — the driver runs the pipeline and there is no
LLM-driven routing fallback — dropping the earlier zero-dependency framing. Both install trees
(Claude and CoPilot) now include `scripts/forge-driver.mjs` and `scripts/prompts/`, with
`dispatcher.md` removed. The placeholders table gains `{driver-script}`. The pipeline table and the
"Routing and certainty grades" section are rewritten to describe driver-owned routing instead of a
dispatcher subagent. Repository layout updated to match.

### `agents/dispatcher.md` *(deleted)*
Retired. Certainty→action routing is now a plain code lookup in `scripts/forge-driver.mjs`'s
`GATES` table, and `ask_user` question text is composed by the driver directly from the escalating
agent's handoff narrative — no subagent call is needed to make that decision anymore.
