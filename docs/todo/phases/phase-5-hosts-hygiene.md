---
status: design
date: 2026-10-19
phase: P5
tags: [plan, forge-driver, phase]
source_doc: docs/todo/forge-driver-v2-design.md
plan: docs/todo/forge-driver-v2-plan.md
branch: forge-v2/p5-hosts-hygiene (from forge-v2/p4-unattended)
vehicle: /forge run on the P4 branch
---

# P5 — Second host, honest documentation, a repository that ships what it says

## Goal

Prove the driver is host-neutral by running it on a second harness (pi), make the
documentation match the shipped machine, and commit the material the repository currently
documents but does not track. After this phase the pipeline diagram has no dispatcher box,
the README's commands exist, every referenced skill is discoverable, and one redacted run sits
in `examples/` showing what a run leaves behind.

## Scope

- files to create: `scripts/prompts/executors/claude.md`, `scripts/prompts/executors/pi.md`,
  `examples/workflow/run-<ts>/` (one redacted run), `docs/todo/phases/` entries already exist
- files to modify: `commands/forge.md`, `README.md`, `bootstrap.md`, `assets/pipeline.py`,
  `assets/*.svg`, `.gitignore`, `docs/pi-agentic-pipeline-guide.md`,
  `docs/todo/script-driven-orchestrator.md`, `docs/todo.md`, `docs/workflow-template.md`,
  `tests/scripts/acceptance/phase-5.test.mjs`
- files to move: `docs/workflow/run-20260723-135841/` → `examples/workflow/` (redacted, per
  the index's open question), `docs/lessons/*.md` and `docs/pi-agentic-pipeline-guide.md` into
  tracked status
- files to read for context: `docs/todo/forge-driver-v2-design.md` D12/D14,
  `docs/pi-agentic-pipeline-guide.md` (its "what was not ported" section is what this phase
  answers), `master:skills/*/SKILL.md`, `bootstrap.md` placeholder table

## Requirements

- **R-P5-1** — Two executor templates, `scripts/prompts/executors/claude.md` and
  `scripts/prompts/executors/pi.md`, covering the same mechanics: which verbs to call, the
  four action shapes, verbatim subagent dispatch, printing `present_first.path` before asking,
  piping answers to stdin, and never stopping on `wait` or `note`. They may differ only in host
  tool vocabulary.
- **R-P5-2** — The driver emits no host vocabulary: action payloads name agents and paths, and
  the executor templates translate. The templates are checked against each other, and against
  `contract.mjs`'s action list, so a new action cannot ship documented for one host only.
- **R-P5-3** — `commands/forge.md` gains an appendix checklist for hosts without a template
  (CoPilot is the known candidate): the verbs, the payload shapes, the answers-back mechanics,
  what the host may read (one path), and the `doctor` command to verify the install. The
  checklist items correspond 1:1 to `doctor` checks.
- **R-P5-4** — One real run on pi, with its transcript and artifacts committed as evidence, and
  the verified dispatch mechanics written into `docs/pi-agentic-pipeline-guide.md` — replacing
  the section that currently declines to port the driver because it was "mid-development and
  had bugs".
- **R-P5-5** — `assets/pipeline.py` generates the diagram from `scripts/forge/contract.mjs`
  (stages, gate ids, policies) rather than hard-coded labels; the committed SVGs are the output
  of the committed script, and the dispatcher box is gone.
- **R-P5-6** — Documentation is a checked surface: every command line, verb, flag, path and
  placeholder mentioned in `README.md`, `commands/forge.md` and `bootstrap.md` exists in
  `contract.mjs` or in the tree, and no document references `dispatcher`, `grill-me`,
  `forge-autopilot`, `gate.sh` or `{changelog-dir}` outside `docs/changelog/`.
- **R-P5-7** — `.gitignore` ignores `docs/workflow/` and `docs/nightly/` while keeping `docs/`
  itself tracked, so lessons, guides and plans are versioned and run artifacts are not.
- **R-P5-8** — Exactly one example run is tracked under `examples/workflow/run-<ts>/` with
  `plan.md`, the stage handoffs, `events.jsonl` and a state file at `version: 2`, with no
  consumer-project content in it.
- **R-P5-9** — Every skill referenced by a template or command resolves at
  `skills/<name>/SKILL.md` in this repository and appears in `bootstrap.md`'s install list with
  that exact case (the lowercase-`skill.md` bug class must not recur).

## Acceptance criteria

| id | criterion | harness scenario | stage criteria |
|---|---|---|---|
| AC-P5-1 | The two executor templates declare the same verbs, the same action shapes and the same answer mechanics; a contract action documented for one host and not the other fails | `p5_executor_parity` | — |
| AC-P5-2 | A real run on pi reaches `done` (or a deliberate gate stop) using the pi template; its transcript and run directory are committed and its action set matches `contract.mjs` | `p5_pi_smoke_evidence` | SC-handoff-1..5 |
| AC-P5-3 | Every verb, flag and placeholder in `README.md`, `commands/forge.md` and `bootstrap.md` resolves against `contract.mjs` or the working tree | `p5_docs_commands_exist` | — |
| AC-P5-4 | No tracked file outside `docs/changelog/` references `dispatcher`, `grill-me`, `forge-autopilot`, `gate.sh` or `{changelog-dir}` | `p5_no_dead_references` | — |
| AC-P5-5 | The committed `assets/*.svg` are byte-identical to a fresh render of `assets/pipeline.py` reading `contract.mjs`, and contain no dispatcher node | `p5_diagram_matches_contract` | — |
| AC-P5-6 | After an ideal harness run inside the repo, `git status --porcelain docs/` is empty; `docs/lessons/`, `docs/pi-agentic-pipeline-guide.md` and `assets/` are tracked | `p5_tracked_hygiene` | — |
| AC-P5-7 | Exactly one example run is tracked, contains `plan.md`, stage handoffs and `events.jsonl`, its state reports `version: 2`, and a scan for consumer-project paths finds none | `p5_single_example` | SC-docs-1..3 |
| AC-P5-8 | Every skill referenced anywhere in `scripts/prompts/` or `commands/` exists at `skills/<name>/SKILL.md` with that exact case, and `bootstrap.md` installs it | `p5_skills_discoverable` | — |
| AC-P5-9 | The `commands/forge.md` host checklist has one item per `doctor` check, and `doctor --json` names each of them | `p5_host_checklist_matches_doctor` | — |

## Implementation steps

1. Write `scripts/prompts/executors/pi.md` against the pi primitives recorded in
   `docs/pi-agentic-pipeline-guide.md` (subagent dispatch with project-level agents, `ask_user`
   for gates), then `scripts/prompts/executors/pi`-side check `p5_executor_parity` comparing it
   to `commands/forge.md`. Resolve the P1 open question about heredocs here and reflect the
   answer in both templates.
2. Run the pipeline on pi with a deliberately small task ("document the `doctor` verb"), capture
   the transcript, and write the verified mechanics into
   `docs/pi-agentic-pipeline-guide.md`. Any driver change this forces is a defect in the
   driver's host-neutrality, not a special case for pi — fix the driver, not the template
   (AC-P5-2).
3. Add the host checklist appendix to `commands/forge.md`, item-for-item with `doctor`'s checks
   (AC-P5-9).
4. `[parallel]` Rewrite `README.md`: the thin-executor flow, the four actions, `--policy`,
   `status`, `doctor`, per-host install (Claude Code and pi), a troubleshooting section indexed
   by fault class (F1–F18 in short form), and the "where the judgment lives" section (D2). The
   placeholder-count sentence is fixed against the actual table. AC-P5-3.
5. `[parallel]` Repository hygiene: `.gitignore` (`docs/workflow/`, `docs/nightly/`), track
   `docs/lessons/`, `docs/pi-agentic-pipeline-guide.md`, `docs/todo/*`, `assets/`; move the
   committed run into `examples/workflow/`, redact it, add its `events.jsonl` (re-recorded from
   the P3/P4 dogfood runs if the old one cannot be extended honestly). AC-P5-6, AC-P5-7.
6. Rewrite `assets/pipeline.py` to read `scripts/forge/contract.mjs` (parse the exported tables
   rather than duplicating them), regenerate the SVGs, and delete the dispatcher box. AC-P5-5.
7. Skills pass: confirm `skills/interview-me/SKILL.md` and the others are uppercase and
   installed; make templates reference `interview-me`; remove any residual
   `commands/grill-me` reference from docs. AC-P5-8, AC-P5-4.
8. Run `p5_docs_commands_exist` and `p5_no_dead_references` and fix every hit — including in
   `docs/todo/script-driven-orchestrator.md`, which gets a superseded header pointing at the
   design doc and this plan. AC-P5-3, AC-P5-4.
9. Full suite plus parity golden; commit the pi smoke-run evidence; merge
   `forge-v2/p5-hosts-hygiene` and consider the v2 work complete.

## Phase hazards

- **A second host tempts host-specific driver code.** The pi run will surface friction
  (`ask_user` shapes, stdin behavior, where the agent writes its log). The rule in step 2 is
  the mitigation: host differences live in the executor template; if the driver must change, it
  changes for every host.
- **Untracked documentation is documentation that can vanish.** While this plan was being
  written (2026-10-19) `docs/todo.md` reverted to a three-month-old version, losing roughly
  thirty lines of entries; the lost text exists in no git object, so nothing could recover it.
  That is R-P5-7 and R-P5-6 paying for themselves, and it is why this phase tracks `docs/`
  rather than merely tidying it.
- **Docs tests can be satisfied by deleting the docs.** AC-P5-3 and AC-P5-4 are grep-grade; they
  pass trivially if documentation shrinks to nothing. Review the README diff for substance, and
  keep the troubleshooting section (the fault classes) as the thing worth protecting.
- **The example run can leak.** It comes from real dogfood runs on this repository; redact
  absolute paths and any consumer content, and assert the scan (AC-P5-7) rather than trusting
  the manual pass.
- **Diagram-from-contract can silently rot the other direction.** Once `pipeline.py` reads the
  contract, a contract edit changes the diagram without anyone looking at it; AC-P5-5 keeps the
  committed SVGs honest, so the failure mode is a noisy test rather than a stale picture.

## Out of scope

- Copilot implementation — the `doctor` checklist is its only deliverable (D12).
- New pipeline features (parallel coders, multi-run orchestration, nightly analytics).
- Further validator rules beyond the SC criteria.
- Packaging the driver for distribution outside `bootstrap.md`.

## Open questions

- **[RESOLVED]** Settled by step 2 as planned. Tool: the example extension's `subagent`; scope
  `agentScope: "both"` so project agents win; `cwd` when the session directory differs; task prompt
  verbatim — `docs/pi-agentic-pipeline-guide.md:75`. The **subagent** writes its own handoff log
  (`scripts/prompts/executors/pi.md:95`); the executor never writes it on the agent's behalf.
- **[RESOLVED]** Re-recorded, as the preference said. The shipped example is
  `examples/workflow/run-20261031-125958/` with a real trail; `run-20260723-135841/` was not extended.
  A synthesized `events.jsonl` would have taught exactly the wrong shape — an example readers trust
  showing a trail nobody produced.
- **[ premise wrong — restated as a follow-up]** There is no regex read to make robust:
  `assets/pipeline.py` never opens `contract.mjs` (no `.mjs` reference anywhere in it). The stage table
  is hand-authored at `pipeline.py:102-108`. So `p5_*`'s byte-identical regeneration check proves the
  renderer is deterministic, **not** that the diagram agrees with the driver — a stage renamed in
  `contract.mjs` would leave the SVG green. Cheap closing move, not done here: one assertion in
  `phase-5.test.mjs` that the names in `pipeline.py`'s table are exactly `Object.values(STAGES)`.
  Recorded in the tracker's follow-ups.
