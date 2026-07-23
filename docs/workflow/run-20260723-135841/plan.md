# Plan: Script-driven orchestrator — Node driver owns all control flow (C3)

## Context

`docs/todo/script-driven-orchestrator.md` proposed converting the pure-Markdown `/forge`
orchestrator into a script-driven system. The forge repo is a distributable, dual-host
(Claude Code + Copilot) drop-in template: `commands/forge.md` (the orchestrator slash-command)
plus `agents/*.md` subagent definitions, installed into a target project's `.claude/` or
`.github/`.

The current orchestrator encodes all routing/sequencing/escalation/JSON-parsing as Markdown
**prose** interpreted by the host LLM. The project owner's driving requirement: this template
must run reliably under **smaller and varied LLM models**, where pure-Markdown routing prose
drifts. Therefore **all control flow must move out of the LLM and into deterministic code**,
so the LLM is never responsible for orchestration decisions — only for the irreducible
creative per-stage work (plan/code/review/test/docs), each of which remains a subagent call.

Chosen architecture (**Option C3**, selected after ruling out a standalone terminal CLI (C1)
and a Claude-Agent-SDK app (C2) — both conflict with keeping `/forge` interactive,
cross-platform, and zero-API-key):

- `/forge` stays the **interactive slash-command entrypoint** — the grill-me interview and
  approval gates keep working through `AskUserQuestion` / `ask_questions`.
- A **Node driver** (`scripts/forge-driver.mjs`) owns **100% of control flow** in code: mode
  detection, stage sequencing, routing/dispatch decisions, per-stage task-prompt rendering,
  escalation counting, state, and handoff-JSON parsing.
- `commands/forge.md` is gutted to a **thin executor loop**: run the driver → read its JSON
  action → invoke the one named subagent with the exact rendered prompt → relay the user's
  answer back to the driver → repeat.
- The **dispatcher subagent is retired** — certainty→action is a pure code lookup, and the
  driver composes `ask_user` questions deterministically from the escalating agent's
  `escalate_reason` + narrative.

This document is a plan only. Per repo CLAUDE.md convention: STOP after writing it — do not
implement until explicitly told to proceed.

## Locked decisions (from the interview)

1. Interpretation: **C3** — `/forge` interactive entrypoint; a Node driver owns all control flow.
2. Runtime: **Node ESM** (`.mjs`, no `package.json`), Node built-ins only. **Hard requirement**
   (see 9).
3. Per-stage task prompts move **into the driver**: relocated to `scripts/prompts/<agent>.md`
   templates the driver reads and interpolates. `next` returns a **fully-rendered** `task_prompt`
   string; the host copies it verbatim into Task with zero construction.
4. `agents/dispatcher.md` is **deleted**. Routing is a code lookup; `ask_user` text is
   driver-composed from handoff data.
5. Driver is **stateless per call**: invoked fresh each step (`start` / `next`), reconstructing
   everything from `{run_dir}/.forge-state.json` + the on-disk handoff files. Subagents keep
   writing their own handoff files unchanged; the driver reads them and never writes them.
6. Command surface: two verbs — `start --args "$ARGUMENTS"` and
   `next --run <dir> [--user-response "<answer>"]`.
7. Action schema: 5 actions — `invoke_agent`, `ask_user`, `done`, `abort`, `error` (§ R4).
8. Escalation counting: **count-both** (dispatcher-style escalation *and* user Revise/Fix
   bounce), per-stage, cap 3, enforced entirely in driver code; at the 3rd re-entry the driver
   surfaces to the user instead of auto-looping.
9. **No LLM-routing fallback.** The driver is mandatory; `/forge` aborts with a clear error if
   `node {driver-script}` cannot run. The README's "zero-dependency" framing is dropped — Node
   is a hard requirement for both Claude and Copilot hosts.
10. Naming: `scripts/forge-driver.mjs`; new bootstrap placeholder `{driver-script}` (path the
    host invokes, resolved per install layout). The `prompts/` templates need no placeholder —
    the driver locates them relative to its own file (`import.meta.url`).
11. Bash carve-out wording unchanged despite per-step frequency: *"Bash permitted only to invoke
    `node {driver-script} …`; never to implement, read, edit, or inspect files."*
12. Unchanged agents: `planner.md`, `coder.md`, `qa-reviewer.md`, `test-writer.md`,
    `researcher.md`, `docs-writer.md` — their bodies are the subagents' system prompts,
    unaffected by routing.

## Scope (file-by-file)

- **create:**
  - `scripts/forge-driver.mjs` — the Node ESM orchestration driver (all control flow).
  - `scripts/prompts/*.md` — per-stage task-prompt templates (§ R8).
- **modify:**
  - `commands/forge.md` — gut to the executor loop + new ORCHESTRATOR IDENTITY.
  - `README.md` — Requirements (add Node), install trees (add `scripts/`), Placeholders (add
    `{driver-script}`), pipeline table + "Routing and certainty grades" (dispatcher retired,
    routing now in the driver).
  - `bootstrap.md` — add `{driver-script}`; extend the search-replace step to cover `scripts/`;
    remove dispatcher references.
- **delete:**
  - `agents/dispatcher.md`.
- **unchanged:** `agents/planner.md`, `agents/coder.md`, `agents/qa-reviewer.md`,
  `agents/test-writer.md`, `agents/researcher.md`, `agents/docs-writer.md`.
- **untouched:** anything under `.claude/` (runtime install; explicitly out of scope).

## Requirements

### R1 — `scripts/forge-driver.mjs`: self-contained Node ESM module
- Runs via `node scripts/forge-driver.mjs <verb> [flags]`; **no** `package.json`, Node built-ins
  only (`fs`, `path`, `process`, `url`).
- Emits **exactly one** JSON object (the action) on **stdout**; diagnostics go to **stderr**.
- Exit `0` on a normal action (including `abort`/`ask_user`/`done`); non-zero only on an internal
  driver failure, in which case it prints `{ "action": "error", "error": "<msg>" }` to stdout and
  exits non-zero so the host surfaces it.
- Bootstrap-resolved placeholders (`{workflow-dir}`, `{changelog-dir}`, …) appear in this file as
  literal tokens and are search-replaced at bootstrap (§ R11), same as in the `.md` files.

### R2 — `start` verb
- Invocation: `node {driver-script} start --args "<$ARGUMENTS>"`.
- Mode detection (first match wins), mirroring current `commands/forge.md` Setup:
  1. `--args` contains `/run-` → **resume**.
  2. `--args` ends in `.md` or begins with a path separator → **doc-first**.
  3. otherwise → **idea-first**.
- idea-first / doc-first: generate `ts` (`YYYYMMDD-HHMMSS`), create `{workflow-dir}/run-<ts>/`,
  write the seed state file (§ R7), and return the first action (`invoke_agent` for the planner,
  idea-first or doc-first template) — with `run_dir` and `ts` included so the host has the path.
- resume: parse `run_dir` from `--args` (strip trailing `/`), load `.forge-state.json`; if it is
  missing, reconstruct position by scanning handoff logs most-advanced-first (`test-writer.md` →
  `qa-reviewer.md` → `coder.md` → `planner.md`). `ts` is taken from the path, never regenerated.
  Return the next action for the resumed position. If no handoff logs exist, return `abort` with
  `no completed steps found in <run_dir>`.

### R3 — `next` verb
- Invocation: `node {driver-script} next --run <dir> [--user-response "<answer>"]`.
- Load state. Resolve the just-happened input:
  - `awaiting == "agent_handoff"` → read `<run_dir>/<expected_handoff>`, extract and `JSON.parse`
    the fenced ```json front-matter block (the handoff's Part 1). Malformed/missing → `error`.
  - `awaiting == "user_response"` → require `--user-response`; if absent, `error`.
- Apply the stage machine (§ R5), update state (§ R7), and return the next action.

### R4 — Action schema (driver → stdout JSON; the host reads, never authors)
```json
{"action":"invoke_agent","agent":"coder","task_prompt":"<fully rendered, verbatim>","run_dir":"…"}
{"action":"ask_user","header":"Plan review","question":"…","options":["Approve","Revise","Abort"],"follow_up":"What corrections should the planner make?"}
{"action":"done","summary":"<final summary text, driver-composed from handoffs + state.history>"}
{"action":"abort","reason":"…"}
{"action":"error","error":"…"}
```
- `invoke_agent.task_prompt` is fully rendered — including escalation re-invocation context and
  user-correction text injected by the driver. `agent` is one of
  `planner|coder|qa-reviewer|test-writer|docs-writer`.
- `ask_user.follow_up` is present only when an option (Revise/Fix) requires a typed follow-up;
  otherwise omit it.

### R5 — Stage machine (all routing in driver code)
The driver reproduces the exact intended behavior of the current `commands/forge.md` Stages 1–5
and the two approval gates, with every decision in code. Certainty→action base rule: `sure` →
proceed; `unsure`/`dont-know` → `ask_user` (question composed from the handoff's `why-handover`
/ `open-issues` narrative). Per-stage routing:

| After stage (handoff read) | Driver decision |
|---|---|
| **planner** | Always emit the **plan approval gate** `ask_user` (`Approve` / `Revise` / `Abort`). If planner `certainty != sure`, fold the concern into the question text. `Approve` → invoke **coder** (`coder-implement`). `Revise`+correction → bump `planner`; if `<3` invoke **planner-revise** injecting `{correction}`, else `ask_user` (cap reached). `Abort` → `abort`. |
| **coder** | `status==escalate, escalate_to==planner` → bump `planner`; if `<3` invoke **planner-escalation** injecting `{escalate_reason}` (once the planner re-plans, invoke coder again), else `ask_user`. `certainty!=sure` → `ask_user` (go-back-to-planner / proceed-anyway / clarify). else → invoke **qa-reviewer**. |
| **qa-reviewer** | `status==escalate, escalate_to==coder` → bump `coder`; if `<3` invoke **coder-fix-review** (then back to qa-reviewer), else `ask_user`. Otherwise emit the **review approval gate** `ask_user` (`Approve` / `Fix` / `Abort`); fold an `unsure` high-risk note into the question. `Approve` → invoke **test-writer**. `Fix`+instruction → bump `coder`; if `<3` invoke **coder-fix-user** injecting `{instruction}` (then back to qa-reviewer), else `ask_user`. `Abort` → `abort`. |
| **test-writer** | `status==escalate` (source bug → coder) or `test_result==fail` with a source bug → bump `coder`; if `<3` invoke **coder-fix-testbug** (then back to qa-reviewer), else `ask_user`. `certainty!=sure` → `ask_user`. else (`test_result==pass`) → invoke **docs-writer**. |
| **docs-writer** | → `done` (driver composes the final summary). |

- `ask_user` resolutions that route back to an agent are re-entries and **count** toward the cap
  (R6). The driver renders the re-invocation `task_prompt` with the injected context.

### R6 — Escalation counting (driver-side, count-both, cap 3)
- Per-stage counters in `state.escalations`. Increment on **every** re-entry of a stage —
  dispatcher-style escalation *or* a user Revise/Fix bounce.
- At count `>= 3` for a stage, the driver returns `ask_user` (surface regardless of certainty)
  rather than auto-looping. No LLM counting remains anywhere.

### R7 — State file `{run_dir}/.forge-state.json`
Driver-owned; dot-prefixed → excluded from the summary logs listing.
```json
{
  "ts": "20260723-135841",
  "run_dir": "{workflow-dir}/run-20260723-135841",
  "created": "<ISO-8601>",
  "mode": "idea-first | doc-first | resume",
  "args": "<original $ARGUMENTS>",
  "current_stage": "planner | coder | qa-reviewer | test-writer | docs-writer",
  "awaiting": "agent_handoff | user_response | null",
  "expected_handoff": "coder.md | null",
  "escalations": { "planner": 0, "coder": 0, "qa-reviewer": 0, "test-writer": 0 },
  "history": [ { "stage": "planner", "result": "done", "at": "<ISO-8601>" } ]
}
```
- Stores **no rendered prompts** — the driver re-renders from `scripts/prompts/<agent>.md` on each
  call. `history` supports resume + the final summary. `start` seeds it (idempotent no-clobber on
  resume).

### R8 — Prompt templates (`scripts/prompts/*.md`, driver-rendered)
The driver reads these, interpolates `{placeholder}` tokens (`{run_dir}`, `{ts}`, `{args}`,
`{escalate_reason}`, `{correction}`, `{instruction}`, derived paths), and returns the result as
`task_prompt`. Content mirrors the current per-stage task prompts in `commands/forge.md`. Required
templates (variants may be consolidated to a base + injected block at the coder's discretion, as
long as rendered output matches):

- `planner-idea-first.md` — idea-first planning: run grill-me, invoke researcher, write plan.md +
  handoff. Injects `{args}`, `{run_dir}`.
- `planner-doc-first.md` — read the existing plan doc at `{args}`, invoke researcher to verify
  paths/symbols, write structured plan.md + handoff.
- `planner-escalation.md` — coder escalated back: revise the plan to resolve `{escalate_reason}`;
  existing plan at `{run_dir}/plan.md`; write updated plan.md + handoff.
- `planner-revise.md` — user requested a plan revision: apply `{correction}`; write updated
  plan.md + handoff.
- `coder-implement.md` — implement the plan; read plan.md + planner handoff; write coder handoff.
- `coder-fix-review.md` — qa-reviewer found issues: fix per `{run_dir}/review-findings.md`; write
  updated coder handoff.
- `coder-fix-user.md` — user-requested fix before testing: apply `{instruction}`; write updated
  coder handoff.
- `coder-fix-testbug.md` — test-writer found a source bug: fix it; do not modify test files; write
  updated coder handoff.
- `qa-reviewer.md` — review touched files; write review-findings.md + handoff.
- `test-writer.md` — read review-findings.md first, then only flagged files; write + run tests;
  write handoff.
- `docs-writer.md` — write the changelog to `{changelog-dir}`; write handoff.

### R9 — `commands/forge.md`: gutted to the executor loop
Replace the body with the executor loop below and the new ORCHESTRATOR IDENTITY (R10). Frontmatter
keeps `name`/`description`/`model`; **no** `allowed-tools` field is added (host Bash permission is
documented in README/bootstrap instead, to avoid over-restricting Task/AskUserQuestion).

Executor loop (the entire operative prose):
1. Run `node {driver-script} start --args "$ARGUMENTS"`. Read the JSON. Note `run_dir`.
2. Loop on the action's `action` field:
   - `invoke_agent` → output one line `→ invoking {agent}`; invoke Task with `subagent_type={agent}`
     and `prompt={task_prompt}` **verbatim** (no edits, no additions). When the subagent returns
     (it has written its own handoff), run `node {driver-script} next --run {run_dir}` and read the
     JSON.
   - `ask_user` → present `{header}` / `{question}` / `{options}` using the first available tool:
     `AskUserQuestion` (Claude) → `ask_questions` (Copilot) → plain-text fallback. If the chosen
     option triggers `{follow_up}`, ask it and capture the typed text. Run
     `node {driver-script} next --run {run_dir} --user-response "<choice + any typed text>"`; read
     the JSON.
   - `done` → print `{summary}`; stop.
   - `abort` / `error` → print `reason` / `error`; stop.
- If step 1's driver call fails to execute (Node missing / cannot shell out), abort with:
  `forge requires Node and {driver-script}; the orchestrator cannot run without it.` (No
  LLM-routing fallback — locked #9.)

### R10 — New ORCHESTRATOR IDENTITY (`commands/forge.md`)
```
> **ORCHESTRATOR IDENTITY — enforce at every step:**
> You are a thin executor. You do NOT decide routing, author or edit prompts, parse handoff
> logs, count escalations, or determine stages — all of that is owned by the driver script.
> Your only permitted actions are:
>   1. Run the driver via Bash: `node {driver-script} …` — the ONLY use of Bash; never to
>      implement, read, edit, or inspect files.
>   2. Read the driver's JSON output and branch on its `action` field.
>   3. Invoke the single named subagent via Task, passing the driver's `task_prompt` VERBATIM.
>   4. Present `ask_user` prompts and relay the user's answer back to the driver.
> If you catch yourself constructing a task prompt, choosing which agent runs next, interpreting
> a handoff, or counting loops — STOP and call `node {driver-script} next` instead.
```

### R11 — `bootstrap.md` updates
- Add a `### {driver-script}` project-level placeholder: what it represents (path to
  `forge-driver.mjs`), guidance (`.claude/scripts/forge-driver.mjs` for Claude,
  `.github/scripts/forge-driver.mjs` for Copilot), and a host-permission note (the host must allow
  Bash to run `node {driver-script}`; forge cannot run otherwise).
- Extend the search-replace step (workflow point 3) to cover `scripts/` in addition to `agents/`
  and `commands/` — the driver and prompt templates carry the same `{...}` tokens
  (`{workflow-dir}`, `{changelog-dir}`, etc.).
- Remove references to the dispatcher (retired).

### R12 — `README.md` updates
- **Requirements:** add *"Node.js — required. The orchestration driver
  (`scripts/forge-driver.mjs`) runs the pipeline; forge does not fall back to LLM-driven routing."*
  Drop the "zero-dependency" framing accordingly (the *target project* remains language-agnostic;
  the harness now requires Node).
- **Installation → Claude:** add `scripts/forge-driver.mjs` + `scripts/prompts/` to the `.claude/`
  tree and copy step; remove `dispatcher.md` from the tree.
- **Installation → CoPilot:** add copying `scripts/` → `.github/scripts/`; remove `dispatcher.md`.
- **Placeholders table:** add `{driver-script}`.
- **Pipeline table + "Routing and certainty grades":** rewrite — the dispatcher is retired;
  routing/certainty handling now happens in the driver (`sure` auto-routes; `unsure`/`dont-know`
  surface via `ask_user`; max 3 re-entries per stage).
- **Repository layout:** add `scripts/forge-driver.mjs` and `scripts/prompts/`; remove
  `dispatcher.md`.

### R13 — Delete `agents/dispatcher.md`
Remove the file. Its only references are `commands/forge.md` (being rewritten) and
`README.md`/`bootstrap.md` (being edited).

## Implementation steps (ordered)

1. **Create `scripts/prompts/*.md`** (R8) by lifting the current per-stage task-prompt text out of
   `commands/forge.md` and parameterizing the run-specific bits as `{placeholder}` tokens.
2. **Create `scripts/forge-driver.mjs`** (R1–R7): argv/verb parsing (`start`/`next`); mode
   detection; run-dir/`ts`/state seed; handoff front-matter extraction (`JSON.parse` of the first
   fenced ```json block); the stage machine (R5) and counters (R6); template loading +
   interpolation (resolve `prompts/` via `import.meta.url`); the final-summary composer; strict
   single-JSON-object stdout with the 5 action types.
3. **Delete `agents/dispatcher.md`** (R13).
4. **Rewrite `commands/forge.md`** (R9, R10): new ORCHESTRATOR IDENTITY + the executor loop; remove
   all stage prose, dispatcher invocations, inline task prompts, and the old approval-gate prose
   (now driver-owned). Keep the Bash carve-out wording (locked #11).
5. **Edit `bootstrap.md`** (R11) and **`README.md`** (R12).
6. Do **not** add a `package.json`. Do **not** modify anything under `.claude/`. Leave the six
   unchanged agents untouched.

## Existing patterns to reuse

- `commands/forge.md` (pre-change) Stages 1–5, the two approval gates, resume scan, and the
  "Maximum 3 escalation loops" rule — the **authoritative behavior spec** the driver's stage
  machine (R5) must reproduce in code. (The file is being replaced, but its current content is the
  source of truth for the transitions.)
- Handoff-log front-matter shape (`agents/planner.md` ~L113–125, and each agent's Part-1 JSON) —
  the `status`/`certainty`/`escalate`/`escalate_to`/`escalate_reason` fields the driver parses.
- `agents/dispatcher.md` (pre-deletion) certainty→action table — the exact lookup the driver
  hardcodes.
- `bootstrap.md` placeholder sections and the search-replace workflow — extend, don't restructure.
- README install trees (`.claude/` and `.github/` layouts) — extend for `scripts/`, remove
  dispatcher.

## Out of scope

- No standalone terminal CLI that shells out headlessly (C1); no Claude-Agent-SDK / Anthropic-API
  app (C2); no external LLM API calls, no API keys, no `@anthropic-ai/*` dependency.
- No `package.json`, no build step, no third-party npm dependencies.
- No changes to `.claude/` or any runtime artifacts.
- No changes to the six unchanged agent files (`planner`, `coder`, `qa-reviewer`, `test-writer`,
  `researcher`, `docs-writer`).
- No LLM-driven routing fallback — the driver is mandatory (locked #9).
- The driver performs orchestration only; it never writes handoff files, never edits source, and
  never performs the creative per-stage work.

## Open questions

None — all interview questions are resolved and confirmed by the user.
