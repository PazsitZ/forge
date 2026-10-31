---
status: design
date: 2026-10-19
tags: [plan, workflow, orchestrator, forge-driver]
source_doc: docs/todo/forge-driver-v2-design.md
---

# Plan: Script-driven orchestrator v2 — phased execution

## Context

`docs/todo/forge-driver-v2-design.md` settled 15 decisions (D1–D15) for rebuilding the
script-driven orchestrator on top of current `master`. That document deliberately carries
no ordering; this one supplies it. The work is split into six phases because the total is
one driver rewrite plus a prompt re-derivation plus an install/docs catch-up, and a single
run of that size cannot be reviewed, reverted, or verified against anything.

The ordering principle is **risk-first, not layer-first**: the faults that ended the first
attempt (F1 fatal errors, F2 rejected answers, F3 skipped rework, and above all F17 — the
driver cannot parse the handoffs its agents write) retire before anything that makes the
pipeline nicer. The stage machine is repaired before it is asked to run unattended.

Execution model: **P0–P2 are implemented by hand** with the test harness as the arbiter —
the driver is not trustworthy enough to orchestrate its own repair. **From P3 the phases
are themselves `/forge` runs** on the previous phase's output, which doubles as the
smoke-run evidence D15 demands. Each phase is a stacked branch merged to `master` when its
acceptance criteria are green.

Acceptance is written before implementation. Two kinds of criterion exist and both are
numbered: **SC-<stage>-n** — what a conforming artifact and handoff looks like per pipeline
stage, which is what D5's validators encode — and **AC-Pn-m** — what must be observably
true when a phase merges. Every AC maps 1:1 to a named fake-host scenario, so "the
implementation matches" is a test result, not an argument.

## Exploration findings

Three axes were investigated independently: the driver's internals, the agent/prompt
contract against `master`, and the install/unattended surface.

**The driver and the agents disagree about the one file that connects them.**
`readHandoffJson` (`scripts/forge-driver.mjs:66-72`) requires a fenced ` ```json ` block.
`master:agents/planner.md:248` instructs the agent to write the payload *bare*, then `---`,
then narrative. `scripts/nightly/report.py`'s `read_handoff` searches for
`{…}\n---` — the bare shape — because that is what nightly runs actually produced. So the
driver was written against the fenced illustration in the pre-fork agent file, and cannot
read the format the pipeline really emits. F1 is not merely brittle error handling; it is
what you see when every handoff hits this parser.

**Everything the branch appears to have deleted is pre-fork staleness.** The fork point is
`ff0e8e3`; `master` has 16 later commits (planner identity v2–v4, `interview-me`, the
`design-doc` skill, docs-writer's living-docs sync and design-doc close-out,
`[BLOCKING]`/`[VERIFY]` intake, `{docs-dir}`/`{living-docs-dir}`). The 12 templates in
`scripts/prompts/` were derived from the older prose, so re-deriving them is a P0 task in
its own right, not a mechanical copy.

**The control-flow code is one 636-line file with the contract smeared across it.** Gate
ids, option labels and escalation caps live in `GATES` (`:187-308`); the stage graph in
`processAfterPlanner:310` … `processAfterTestWriter:361` and `routeAfterStage:385`; resume
in `doResume:494` with a hard-coded `scanOrder:524` that omits `docs-writer`; state shape
in `seedState:451` with the conflated `escalations` map initialised at `:461`; argv in
`parseArgv:593`. Nine call sites mutate `state.escalations.<agent>` against a literal `<3`.

**The unattended half points at a command that does not exist.**
`scripts/nightly/nightly-forge.sh:176` invokes `/forge-legacy-autopilot` (as does
`gate.sh:2`); neither this branch nor `master` defines it. Its `nightly-settings.json` wires
a `PreToolUse` guard to `.claude/hooks/tool_guard.py`, which exists nowhere in the repo and
is not installed by `bootstrap.md`.

**The install story is a per-file path table, not a tree copy.** `bootstrap.md:92-110`
defines `{driver-script}` as a single path (`.claude/scripts/forge-driver.mjs`). A module
tree therefore needs an explicit bootstrap entry — the design doc's claim that copying
`scripts/` wholesale makes modularity free is wrong, and D11's cost is one bootstrap row
plus a `doctor` check that the directory arrived.

**The test suite is only reachable by naming the file.** 81 tests pass
(`node --test 'tests/scripts/*.mjs'`), but `node --test tests/scripts/` fails with `Cannot
find module` because `test_forge-driver.mjs` does not match Node 22's directory-mode
pattern. Eight of the passing tests assert the faults (lines 177, 190, 306, 709, 725, 738,
747, 757).

## Scope

- files to create: `scripts/forge/contract.mjs`, `scripts/forge/state.mjs`,
  `scripts/forge/machine.mjs`, `scripts/forge/gates.mjs`, `scripts/forge/validators.mjs`,
  `scripts/forge/handoff.mjs`, `scripts/forge/interpret.mjs`, `scripts/forge/ledger.mjs`,
  `scripts/forge/log.mjs`, `scripts/forge/config.mjs`, `scripts/forge/policy-human.mjs`,
  `scripts/forge/policy-auto.mjs`, `scripts/forge/doctor.mjs`, `scripts/forge.json`,
  `hooks/tool_guard.py`, `tests/scripts/fake-host.mjs`,
  `tests/scripts/acceptance/phase-0.test.mjs` … `phase-5.test.mjs`,
  `examples/workflow/run-<ts>/`
- files to modify: `scripts/forge-driver.mjs`, `scripts/prompts/*.md` (12),
  `commands/forge.md`, `agents/docs-writer.md` (handoff fields only), `bootstrap.md`,
  `README.md`, `.gitignore`, `docs/workflow-template.md`,
  `scripts/nightly/nightly-forge.sh`, `scripts/nightly/nightly-settings.json`,
  `scripts/nightly/report.py`, `docs/pi-agentic-pipeline-guide.md`,
  `docs/todo/script-version_strict-gating.md`, `docs/todo.md`, `assets/pipeline.py`,
  `assets/*.svg`, `tests/scripts/test_forge-driver.mjs` (renamed to
  `forge-driver.test.mjs`)
- files to delete: `agents/dispatcher.md`, `commands/forge-autopilot.md`,
  `scripts/nightly/gate.sh`, `commands/grill-me/`
- files to read for context: `master:commands/forge.md`, `master:agents/*.md`,
  `master:skills/interview-me/SKILL.md`, `master:skills/design-doc/SKILL.md`,
  `docs/todo/forge-driver-v2-design.md`, `docs/changelog/20260723-script-driven-orchestrator.md`,
  `docs/lessons/*.md`, `docs/workflow/run-20260723-135841/`

## Reachability

Every symbol this plan changes, with what reads it today. `In scope` covers the new module
that takes the responsibility; `**NO — add**` means the plan extends scope to reach it.

| Symbol | Read / called at | In scope? |
|---|---|---|
| `readHandoffJson` | `scripts/forge-driver.mjs:66`; called from `routeAfterStage:385`, `resumeGateQuestion:115`, `doResume:494` | yes — replaced by `handoff.mjs` (F17) |
| `GATES` | `doNext:553`, `resumeGateQuestion:115` | yes — ids/options move to `contract.mjs`, rendering to `gates.mjs` |
| `matchOption` | `GATES` handlers (`:187-308`) | yes — replaced by `interpret.answer` |
| `processAfterPlanner` … `processAfterTestWriter` | `routeAfterStage:385` | yes — `machine.mjs` |
| `processAfterDocsWriter` | `routeAfterStage:385` | yes — gains validator read + `docs_sync` gate |
| `composeSummary` | `processAfterDocsWriter:377` | yes — living docs, design doc, audit log lines |
| `seedState` | `doStart:470`, `doResume:494` | yes — `version: 2`, fingerprints, ledger |
| `state.escalations.<agent>` | 9 sites: `:196,231,240,264,298,324,344,363` + init `:461` | yes — `ledger.mjs` per-cause keys |
| `scanOrder` | `doResume:524` | yes — gains `docs-writer` + completed state |
| `errorAction` | `parseArgv:593`, `doNext:553`, `doResume:494`, handoff failures | yes — reserved for fatal only |
| `WORKFLOW_DIR` (`'{workflow-dir}'`) | `doStart:470`, `doResume:494` | yes — `config.mjs` + `forge.json` |
| mode detection | `doStart:474-476` | yes — existence-checked, ambiguous → gate |
| `parseArgv` `--user-response` | `commands/forge.md` call sites, 81 tests | yes — stdin canonical, flag kept |
| `renderTemplate` | `invokeAgent:149`, `reRenderPendingInvoke:444` | yes — vars from `config.mjs` |
| `saveState` | every mutation path | yes — atomic write (see Hazards H2) |
| `{driver-script}` | `bootstrap.md:92-110`, `commands/forge.md`, `README.md` | yes — module dir + config path added |
| `/forge-legacy-autopilot` | `scripts/nightly/nightly-forge.sh:176`, `gate.sh:2` | yes — retargeted (F12) |
| `read_handoff` | `scripts/nightly/report.py:104-120` | **NO — add**: second parser of the same artifact; P4 aligns it with `contract.mjs` |
| `tool_guard.py` | `scripts/nightly/nightly-settings.json` (PreToolUse) | **NO — add**: file does not exist; P4 ships it |
| `test_forge-driver.mjs` | invoked by explicit path only | yes — renamed for directory discovery |

## Hazards

| Obstacle | Where | Naive approach fails because | Resolution | Cost |
|---|---|---|---|---|
| H1 module split changes behavior | `scripts/forge-driver.mjs:187-444` | Moving `GATES`/`processAfter*` into modules while "improving" them silently rewrites the contract the 81 tests describe, and the phase that "just refactors" is indistinguishable from the phase that fixes | P0 moves code **verbatim**; a golden-transcript parity scenario (`p0_parity_golden_run`) records the pre-refactor action sequence and must match byte-for-byte after | One extra phase; golden file to maintain |
| H2 state write is not atomic | `scripts/forge-driver.mjs:62` | A host killed mid-`next` leaves truncated JSON; P1's recovery ladder then reads an unreadable state file and the run is unrecoverable — the exact failure P1 exists to remove | `writeFileSync(temp)` + `renameSync` in `state.mjs`, landed in P1 with the recovery ladder | 1 file, trivial |
| H3 handoff format is not what the driver parses | `scripts/forge-driver.mjs:68` vs `master:agents/planner.md:248`, `scripts/nightly/report.py:104` | Rebasing onto `master` in P0 without fixing the parser produces a pipeline that errors on the first handoff — worse than the branch, because master's agents are stricter about the bare form | Canonical form = **bare JSON object, then a line containing only `---`, then narrative**, pinned as SC-handoff-1; fenced block accepted as fallback; lands early in P1 (`p1_handoff_bare_form`) | None; it unblocks everything |
| H4 docs-writer template restored before its gate exists | `scripts/prompts/docs-writer.md`, `machine.mjs` | P0 restores master's full docs-writer prompt; its `docs_pending` signal is read by nothing until P2, so the window between the two phases still ends `done` without the docs gate | Accepted and bounded: no regression (status quo), and AC-P2-4 closes it; called out so the gap is not read as a new bug | Known gap for one phase |
| H5 `dispatcher.md` deleted while the autopilot still dispatches it | `commands/forge-autopilot.md`, `agents/dispatcher.md` | P0 removes the dispatcher (the thin executor does not use it); the unattended command still names it, so nightly breaks silently in the P0→P4 window | P0 deletes the file and stamps a deprecation warning at the top of `forge-autopilot.md` (`p0_autopilot_marked_dead`); P4 deletes the command when the policy lands | One phase of a warned-broken nightly |
| H6 acceptance scenarios could sit silently undiscovered | `tests/scripts/` naming, Node 22 | `node --test tests/scripts/` currently fails on the existing file name; a suite nobody discovers reports success forever | Rename to `*.test.mjs`, assert directory-mode discovery in `p0_suite_discovery`, print scenario count | Rename churn in git history |
| H7 unsubstituted placeholders at runtime | `scripts/forge-driver.mjs:6`, installed copies | A copy that missed a token makes the driver write into a literal `{workflow-dir}` directory — a bug that looks like a stage-machine fault | `config.mjs` refuses any value containing `{`/`}` at load, before `start` creates anything; full `doctor` in P4 | None |
| H8 two policies, one stage machine | `machine.mjs`, `policy-*.mjs` | Implementing auto mode as a parallel copy of the routing re-creates the two-pipeline divergence D9 exists to end | Policy exposes exactly `resolve(gate) → decision`; a P4 scenario asserts both policies produce identical action sequences for identical inputs, differing only at gate resolution | Discipline in review |
| H9 12 templates re-derived by hand | `scripts/prompts/*.md` | Hand-copying master's stage prose invites paraphrase, and a paraphrased section name breaks the validator that greps for it | Copy, don't summarise; `contract.mjs` names every section; `p0_contract_agents` and `p0_contract_templates` fail on any section the contract does not know | Fan-out review burden |

## Stage acceptance criteria

These are the per-pipeline-stage contracts. `enforced by` names the validator in
`scripts/forge/validators.mjs`; a criterion with no enforcement yet is a `[VERIFY]` item in
the phase that introduces it. Phase ACs cite these by id.

### SC-handoff (all stages)

| id | criterion | enforced by |
|---|---|---|
| SC-handoff-1 | The log's first non-blank content is a JSON object, then a line containing only `---`, then narrative; a fenced ` ```json ` block is accepted as fallback | `handoff.parse` |
| SC-handoff-2 | `agent` names the stage that was invoked; a mismatch is a defect, not a routing input | `handoff.parse` |
| SC-handoff-3 | `status` ∈ `done|escalate`, `certainty` ∈ `sure|unsure|dont-know`; absent `certainty` is `unsure`; a value outside the enum is a defect | `handoff.parse` |
| SC-handoff-4 | `escalate: true` carries `escalate_to` and a non-empty `escalate_reason` | `handoff.parse` |
| SC-handoff-5 | The handoff is fresh: its fingerprint differs from the one recorded at invoke time | `machine.acceptsHandoff` |

### SC-planner

| id | criterion | enforced by |
|---|---|---|
| SC-planner-1 | `plan.md` exists in the run directory and holds `## Context`, `## Scope`, `## Reachability`, `## Hazards`, `## Requirements`, `## Implementation steps`, `## Out of scope`, `## Open questions` | `validatePlan` |
| SC-planner-2 | Every `## Reachability` row carries a `yes` / `no` verdict; any `no` blocks `sure` | `validatePlan` |
| SC-planner-3 | `## Hazards` has rows naming a file:line and a resolution, or reads `none` | `validatePlan` |
| SC-planner-4 | `## Open questions` items are tagged `[BLOCKING]` or `[VERIFY]`; any `[BLOCKING]` blocks auto-approval | `validatePlan` |
| SC-planner-5 | `planner.md ## did` records at least one `- researcher: "<question>" → "<finding>"` bullet | `validatePlan` |
| SC-planner-6 | `## Out of scope` is non-empty | `validatePlan` |

### SC-coder

| id | criterion | enforced by |
|---|---|---|
| SC-coder-1 | `coder.md` carries a conforming handoff (SC-handoff-1..5) | `handoff.parse` |
| SC-coder-2 | `files_touched` is a non-empty array unless the handoff escalates | `validateCoder` |
| SC-coder-3 | Escalation to the planner names the plan section that cannot be implemented | `validateCoder` |
| SC-coder-4 | The coder states whether it touched test or documentation files | `validateCoder` |

### SC-qa-reviewer

| id | criterion | enforced by |
|---|---|---|
| SC-qa-1 | `review-findings.md` exists and contains `## Verdict` | `validateReview` |
| SC-qa-2 | It lists at least one finding with a file:line, or an explicit clean verdict | `validateReview` |
| SC-qa-3 | `certainty: sure` with an empty findings list is a defect, not an approval | `validateReview` |
| SC-qa-4 | Escalation to the coder carries per-finding fixes the coder prompt can carry verbatim | `validateReview` |

### SC-test-writer

| id | criterion | enforced by |
|---|---|---|
| SC-test-1 | `test_result` ∈ `pass|fail`, normalising case and synonyms; anything else is a defect | `validateTests` |
| SC-test-2 | `tests_updated` lists the files written or states `none` with a reason | `validateTests` |
| SC-test-3 | `fail` names the failing test and whether the cause is the source or the test | `validateTests` |
| SC-test-4 | A source-bug verdict escalates to the coder with the reason | `validateTests` |

### SC-docs-writer

| id | criterion | enforced by |
|---|---|---|
| SC-docs-1 | Changelog written under `{docs-dir}/changes` with the run date and feature slug | `validateDocs` |
| SC-docs-2 | Living-doc candidates graded; `docs_updated` and `docs_pending` both present (empty arrays allowed) | `validateDocs` |
| SC-docs-3 | `docs-updates.md` written to the run directory as the audit record | `validateDocs` |
| SC-docs-4 | `source_doc` reported, with `design_doc_status` and `design_doc_archived` when set | `validateDocs` |
| SC-docs-5 | `certainty: dont-know` or a non-empty `docs_pending` opens the `docs_sync` gate rather than `done` | `machine.routeAfterDocsWriter` |

## Phase index

| phase | goal | decisions | faults closed | depends on | ACs | vehicle |
|---|---|---|---|---|---|---|
| [P0](phases/phase-0-rebase-and-contract.md) | Rebase onto `master`, contract module, module skeleton (verbatim move), harness skeleton | D1, D2, D11, D15(partial) | F18, template drift, H1 | — | AC-P0-1..8 | manual |
| [P1](phases/phase-1-never-die.md) | Never die: bare-JSON handoffs, recovery ladder, fingerprints, stdin answers, free-text interpretation, filesystem mode detection | D3, D4, D6, D13 | **F17**, F1, F2, F3, F8, F9, F10, H2, H7 | P0 | AC-P1-1..14 | manual |
| [P2](phases/phase-2-correctness.md) | Correct: validators, certainty override, plan validation, docs-writer A–D + `docs_sync`, artifacts at gates, resume | D5, D7 | F4, F5, F6, F14, H4 | P1 | AC-P2-1..15 | manual |
| [P3](phases/phase-3-legibility.md) | Legible & bounded: per-cause ledger, `events.jsonl`, state v2, `status` verb | D8 | F7, F11 | P2 | AC-P3-1..11 | `/forge` run |
| [P4](phases/phase-4-unattended-config.md) | Unattended + config: `--policy auto`, nightly retarget, `tool_guard.py`, `forge.json`, `doctor` | D9, D10 | F12, F13, F15, F16, H5, H8 | P3 | AC-P4-1..12 | `/forge` run |
| [P5](phases/phase-5-hosts-hygiene.md) | Second host + hygiene: pi template, README/diagram/skills, `examples/`, `.gitignore` | D12, D14 | F13 remainder | P4 | AC-P5-1..9 | `/forge` run |

## Requirements

Cross-phase requirements; the per-phase detail and ordered steps live in the phase docs.

- **R1** — `scripts/forge/contract.mjs` is the single declaration of stages, gate ids and
  options, handoff fields and enums, artifact section names, run-file names and rework
  causes. Nothing else in the driver holds a gate id or an enum literal. (P0)
- **R2** — `scripts/forge-driver.mjs` is a thin CLI (`start | next | status | doctor`) over
  `scripts/forge/*`, zero runtime dependencies, ESM, Node ≥ 20, importable and runnable by
  absolute path. (P0)
- **R3** — The handoff canonical form is bare JSON then `---` then narrative (SC-handoff-1),
  parsed once in `handoff.mjs` and validated against `contract.mjs`. (P1)
- **R4** — No host or agent misbehavior is fatal. Recovery is bounded, logged, and
  self-describing; `error` remains only for unreadable state, unwritable runs, and driver
  contract violations. (P1)
- **R5** — Every invoke records a handoff fingerprint; a handoff is accepted only when it
  differs. (P1)
- **R6** — User answers arrive on stdin verbatim; interpretation is total and always echoed
  back in the emitted action. `--user-response` stays accepted (identical handling, one
  code path) because hosts already scripted it and dropping it would break the executor
  template mid-migration. (P1)
- **R7** — Every stage has a validator whose output is data: gate digest, revise/fix prompt
  input, event-log line. Validators never edit artifacts. (P2)
- **R8** — A gate question carries `present_first` and `digest`; the thin executor reads
  exactly that path and nothing else. (P2)
- **R9** — `docs-writer` is a real stage: full A–D contract, `docs_sync` gate, master-shaped
  summary, correct resume ordering. (P2)
- **R10** — Escalation budget is per rework cause, cap 3, and the cap gate names the cause.
  (P3)
- **R11** — Each run keeps an append-only `events.jsonl`; `status` reports where a run is and
  what the next command is. (P3)
- **R12** — State is `version: 2`; v1 state is refused with a message naming the run
  directory and the resume path, never migrated. (P3)
- **R13** — `human` and `auto` are gate policies over one stage machine; `auto` honors one
  send-back per gate and aborts on `[BLOCKING]`. (P4)
- **R14** — Paths come from `scripts/forge.json` resolved against the driver's own location,
  overridable by `FORGE_*` env and `--root`; `doctor` preflights the install and `start`
  refuses to create a run directory when it fails. (P4)
- **R15** — Two executor templates (Claude Code, pi) render the same payload fields; the
  driver emits no host vocabulary. (P5)
- **R16** — The repository ships what it documents: lessons, guide, diagram script tracked;
  run artifacts ignored with one tracked example; README, bootstrap and placeholder set
  agree. (P5)
- **R17** — Acceptance is defined before implementation: SC-* in this index, AC-Pn-m in the
  phase docs, each AC mirrored by a named harness scenario that lands skipped and is
  unskipped when its behavior is implemented. (P0, every phase)

## Implementation steps

Ordered at phase level; each phase doc holds its own ordered steps with exact paths.

1. P0 — rebase onto `master`, import the driver, re-derive templates, land `contract.mjs`
   and the verbatim module split, land the fake-host harness and the golden parity test.
2. P1 — handoff parser and validator, atomic state, recovery ladder, fingerprints, stdin and
   interpretation, mode detection; unskip AC-P1-1..14.
3. P2 — validators per stage, certainty override, gate digests and `present_first`,
   docs-writer routing + `docs_sync` + summary, resume fixes; unskip AC-P2-1..15.
4. P3 — ledger, event log, state v2 + v1 refusal, `status`; run the phase itself through
   `/forge`; unskip AC-P3-1..11.
5. P4 — `policy-auto`, `config.mjs`, `doctor`, nightly retarget, `tool_guard.py`, delete
   `gate.sh` and `forge-autopilot.md`; unskip AC-P4-1..12.
6. P5 — pi executor template, README/diagram/skills/docs catch-up, `examples/`, `.gitignore`;
   unskip AC-P5-1..9; commit the real smoke run.

## Existing patterns to reuse

- `scripts/forge-driver.mjs:40` `renderTemplate` — keep as the sole placeholder substitution
  point; `config.mjs` supplies values, no template touches the filesystem for paths.
- `scripts/forge-driver.mjs:115` `resumeGateQuestion` — the resume-parity idea is sound (a
  resumed gate question is byte-identical to the live one); `gates.mjs` keeps one question
  builder per gate called from both paths, and the existing resume-parity tests are the
  regression net.
- `scripts/nightly/gate.sh` policy prose and counting rule — becomes
  `policy-auto.mjs`; its header is the clearest statement of why counting must not live in
  an LLM, and its `[BLOCKING]`/`[VERIFY]` abort rule carries over verbatim.
- `scripts/nightly/story.py` — a dependency-free flat `key: value` front-matter reader with
  the schema declared as `FIELD_ORDER`; same shape for `contract.mjs`'s enum tables.
- `scripts/nightly/report.py:104` `read_handoff` — evidence of the real artifact format, and
  the second parser P4 replaces with `contract.mjs`'s definition.
- `tests/scripts/test_forge-driver.mjs` — the subprocess-per-test style (spawn the CLI,
  assert on the JSON action) is exactly what the harness needs; `fake-host.mjs` generalises
  it with fault injection rather than replacing it.
- `master:commands/forge.md` — the gate wording, the "present it in full" requirement and
  the summary block are copied into `gates.mjs` and the templates rather than rewritten.

## Out of scope

- Copilot host support, and any Copilot-specific payload shaping (D12 defers it; the
  `doctor` checklist is its precondition).
- Running the project's real test command or `git diff` as ground truth inside the driver
  (D5 rejected; the nightly wrapper keeps that job).
- Making `contract.mjs` a public extension API for consumer-defined stages.
- The parallel-coder pipeline feature from `docs/todo/paralell-coder.md`; this plan only
  tags `[parallel]` slices inside its own phases.
- Changing what the agents *think* — prompt content moves only as far as master's prose and
  the handoff format say it must.
- Migrating v1 `.forge-state.json` files.
- New runtime dependencies, a build step, or npm packaging.
- Anything in a consumer project (the nightly's Raz-pAI worktrees and stories).

## Open questions

- **[BLOCKING]** none — every fork is settled by the design document or the interview
  recorded alongside it.
- **[RESOLVED]** Node floor: **20**, recorded in `bootstrap.md` and enforced by
  `contract.mjs` `NODE_FLOOR_MAJOR` with a `doctor` check against the running interpreter.
  Measured here: driver and all scenarios pass on 20.19.2 and 22.23.2. Caveat on the command,
  not the driver — `node --test "tests/scripts/**/*.test.mjs"` needs Node 22's own glob
  expansion; on 20 the quoted pattern reaches `--test` literally and the run dies with
  `Could not find …`. Use the `find` form or an unquoted pattern there.
- **[RESOLVED]** pi's subagent dispatch payload: recorded in `docs/pi-agentic-pipeline-guide.md:75`
  — the example extension's `subagent` tool, `agentScope: "both"` so project agents win, `cwd`
  passed when the session directory differs, and the task prompt forwarded verbatim. The subagent
  writes its own handoff log; the executor never writes it for it (`scripts/prompts/executors/claude.md:87`,
  same rule in `pi.md`).
- **[RESOLVED]** `scripts/nightly/report.py` is aligned with `contract.mjs`: it reads handoffs
  through the driver's own adapter (`handoff_json.mjs`) and the `events.jsonl` trail
  (`report.py:78`), so a renamed field surfaces as a parse failure rather than a silent blank.
- **[POST-MERGE]** How many send-backs the `auto` policy should allow per gate (one today). Needs
  a week of real nights: in each run's `events.jsonl`, count the events carrying a `gate` field
  (`verb: "next"`, `action: "invoke_agent"`) whose `answer` is not an exact option label — the
  `interpretation` text says so — split by `gate` and by `policy`. That is the send-back ledger.
  Decide against it before touching `AUTO_SEND_CAP` (`contract.mjs:486`, one today) or `maxRework`;
  impressions do not count.
- **[RESOLVED]** The pre-`events.jsonl` run was **not** reused: the shipped example is the
  re-recorded pi run at `examples/workflow/run-20261031-125958/`, which carries a real decision
  trail. `docs/workflow/run-20260723-135841/` stays out of `examples/` for exactly the reason the
  phase gave — an example predating the trail teaches the wrong shape.

## Related docs

- `docs/todo/forge-driver-v2-design.md` — the binding decisions this plan orders
- `docs/todo/phases/` — the six phase documents
- `docs/todo/script-driven-orchestrator.md` — take 1's rationale
- `docs/todo/script-version_strict-gating.md` — superseded by P2
- `docs/pi-agentic-pipeline-guide.md` — the pi port P5 extends
- `docs/lessons/` — the two lessons P0 and P5 exist to honor
