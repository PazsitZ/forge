---
status: design
date: 2026-10-19
phase: P4
tags: [plan, forge-driver, phase]
source_doc: docs/todo/forge-driver-v2-design.md
plan: docs/todo/forge-driver-v2-plan.md
branch: forge-v2/p4-unattended (from forge-v2/p3-legibility)
vehicle: /forge run on the P3 branch
---

# P4 — Unattended, configured, preflighted

## Goal

One machine, two gate policies. The nightly runner drives the same stage machine a human
drives, with policy deciding gate outcomes instead of a second pipeline; paths come from a
config file the driver finds next to itself; and `doctor` says whether an install is sound
before a run burns subagent calls. This closes the F12 hole — the nightly currently invokes
`/forge-legacy-autopilot`, a command that exists on neither branch nor `master`, and points a
`PreToolUse` guard at a hook file the repository does not contain.

## Scope

- files to create: `scripts/forge/policy-human.mjs`, `scripts/forge/policy-auto.mjs`,
  `scripts/forge/config.mjs` (real resolution), `scripts/forge/doctor.mjs`,
  `scripts/forge.json`, `hooks/tool_guard.py`
- files to modify: `scripts/forge/gates.mjs` (`policy`, `auto` preview fields),
  `scripts/forge/machine.mjs` (gate resolution through the policy),
  `scripts/forge-driver.mjs` (`--policy`, `--root`, `doctor` verb),
  `scripts/nightly/nightly-forge.sh`, `scripts/nightly/nightly-settings.json`,
  `scripts/nightly/report.py`, `bootstrap.md`, `README.md` (policy + doctor sections),
  `tests/scripts/acceptance/phase-4.test.mjs`
- files to delete: `scripts/nightly/gate.sh`, `commands/forge-autopilot.md`
- files to read for context: `scripts/nightly/gate.sh` (the rules being ported),
  `scripts/nightly/nightly-forge.sh:52-61,91,98-102,169-178`,
  `scripts/nightly/nightly-settings.json`, `docs/todo/forge-driver-v2-design.md` D9/D10,
  `master:bootstrap.md` (path table)

## Requirements

- **R-P4-1** — `--policy human|auto` (default `human`), recorded in state at `start` and
  honored on resume. Policies expose exactly `resolve(gateDescriptor) → {choice, reason}` and
  are the only code that decides a gate without a human. The stage machine is not duplicated
  (Hazard H8).
- **R-P4-2** — `auto` defaults: `plan_approval` → `Approve`; `review_approval` → `Approve`;
  `qa_reviewer_unsure` → `Proceed anyway`; `testwriter_unsure` → `Proceed anyway`;
  `docs_sync` → `Skip`; `mode_ambiguous` → `Abort`.
- **R-P4-3** — `auto` send-backs, one per gate per run, taken from `gate.sh`'s rule:
  `plan_approval` when the plan validator reports problems, `review_approval` when findings
  are present, `testwriter_unsure` when the test result is not `pass`. A second failure at the
  same gate aborts with the concrete reason in the abort message and the trail. A non-empty
  `docs_pending` is **not** a failure condition under `auto`: it is recorded and the run
  completes.
- **R-P4-4** — `auto` refuses to guess: any gate not in the table above — including
  `coder_unsure`, `coder_user_fix`, `agent_output_invalid`, `rework_cap` and any gate a future
  phase adds — aborts with its id, artifact path and reason. An unknown gate id must never
  fall through to a default choice.
- **R-P4-5** — A `[BLOCKING]` item in `plan.md ## Open questions` aborts an `auto` run before
  the coder is invoked; `[VERIFY]` items do not.
- **R-P4-6** — Every `ask_user` payload carries `policy` and the auto decision it would have
  made (`auto: {choice, reason}`), so a human run shows what unattended would have done. In
  an `auto` run no gate waits: the driver resolves and continues, and `events.jsonl` records
  the resolution.
- **R-P4-7** — `scripts/forge.json` holds `docsDir`, `workflowDir`, `agentsDir`,
  `commandsDir`, `promptsDir`, `skillsDir` and `maxRework`. Resolution order: `--root` →
  `FORGE_*` env → `scripts/forge.json` resolved relative to the driver's own file → the
  `master`-equivalent defaults. A value containing `{` or `}` is a startup error naming the
  key (H7), before any directory is created.
- **R-P4-8** — `doctor` verifies: config resolution, every template present and rendering with
  no leftover tokens, every agent file present in the install dir, the skills the templates
  reference discoverable at their install paths (`skills/*/SKILL.md`, correct case), the
  workflow dir writable and an example artifact path writable, and Node ≥ the documented
  floor. Exit 0 when all pass; exit 1 listing every failure when any fails. `start` runs the
  same checks and refuses to create a run directory when they fail.
- **R-P4-9** — `scripts/nightly/nightly-forge.sh` becomes a thin runner: it keeps worktree
  creation, settings generation, the guard, and the story/report steps, and replaces the
  wrapper invocation with the thin executor driving `--policy auto`. The `gate.sh`
  preflight (`:91`, `:98-102`) and its allowed-tools entry (`:58`) go with the file.
  `story.py`'s fields and `report.py`'s expectations stay satisfied.
- **R-P4-10** — `report.py` reads handoffs through the contract definition rather than its own
  regex: same report output for the same run directory, and it reports the run's `policy` and
  stage certainty overrides when present.
- **R-P4-11** — `hooks/tool_guard.py` is tracked in this repository, installed by
  `bootstrap.md`, and referenced by `nightly-settings.json` at its installed path. It blocks
  destructive git and filesystem operations (`push --force`, `reset --hard`, `clean -fd`,
  `rm -rf` outside the worktree) and allows ordinary work.

## Acceptance criteria

| id | criterion | harness scenario | stage criteria |
|---|---|---|---|
| AC-P4-1 | With no `--policy`, behavior is identical to P3: every gate reaches the human, and the payload shows `policy: "human"` plus the auto preview | `p4_policy_human_default` | — |
| AC-P4-2 | With `--policy auto` and all stages `sure` and validators clean, the run reaches `done` with zero `ask_user` actions and zero agent re-invokes | `p4_auto_ideal_run` | SC-planner-*, SC-coder-*, SC-qa-*, SC-test-*, SC-docs-* |
| AC-P4-3 | Findings present at `review_approval` → exactly one `Fix` send-back; findings again → `abort` naming the gate and the findings | `p4_auto_sendback_once` | SC-qa-2 |
| AC-P4-4 | A `plan.md` with `[BLOCKING]` aborts before any coder invoke, naming the item; `[VERIFY]` alone does not abort | `p4_auto_blocking_plan` | SC-planner-4 |
| AC-P4-5 | `coder_unsure`, `coder_user_fix`, `agent_output_invalid` and `rework_cap` each abort under `auto` with their id and artifact; an unrecognised gate id aborts rather than defaulting | `p4_auto_no_guessing` | — |
| AC-P4-6 | `docs_sync` resolves by policy and the resolution is recorded in `events.jsonl`; the chosen behavior matches R-P4-2 | `p4_auto_docs_sync` | SC-docs-5 |
| AC-P4-7 | The driver resolves config from its own location regardless of cwd; a `{placeholder}` value fails at startup naming the key; `FORGE_WORKFLOW_DIR` overrides; nothing is created before validation | `p4_config_resolution` | — |
| AC-P4-8 | `doctor` on a healthy install exits 0 and lists each check | `p4_doctor_pass` | — |
| AC-P4-9 | `doctor` on a broken install (module missing, agent missing, template with a leftover token, unwritable workflow dir) exits 1 and names every failure; `start` in the same tree refuses and creates no run directory | `p4_doctor_fail` | — |
| AC-P4-10 | No file in the repository references `forge-legacy-autopilot`, `gate.sh` or `forge-autopilot`; the nightly script drives `--policy auto`; `report.py` renders a run directory produced by the harness | `p4_nightly_thin_runner` | — |
| AC-P4-11 | `hooks/tool_guard.py` is tracked, is the path `nightly-settings.json` points at, blocks `git push --force` / `rm -rf /` / `git clean -fd` and allows `git status` / `git commit` | `p4_tool_guard` | — |
| AC-P4-12 | For identical stage responses and user answers, the `human` and `auto` action sequences are identical except at gate resolution points | `p4_single_machine_property` | — |

## Implementation steps

1. Run the phase through `/forge` on `forge-v2/p4-unattended`'s base with this document as
   input; the plan it produces must not reorder steps 2 and 3, which are strictly ordered.
2. Introduce `scripts/forge/policy-human.mjs` and `policy-auto.mjs` with the
   `resolve(gateDescriptor)` signature, wire gate resolution in `machine.mjs` through the
   selected policy, and add `policy` + `auto` preview to `gates.mjs`. Move `gate.sh`'s rules
   into `policy-auto.mjs` — port, do not re-invent; keep its send-back counting in state, not
   in the LLM. AC-P4-1..3.
3. Add the no-guessing default (`R-P4-4`) and the `[BLOCKING]` abort (`R-P4-5`), then the
   property scenario `p4_single_machine_property` before any further policy work — it is the
   guard against re-creating two pipelines. AC-P4-4, AC-P4-5, AC-P4-12.
4. `[parallel]` Config resolution and `doctor` (`config.mjs`, `doctor.mjs`, `scripts/forge.json`,
   `--root`) with AC-P4-7..9.
5. `[parallel]` `hooks/tool_guard.py` with its unit scenarios (AC-P4-11) — disjoint from the
   config work; the only shared surface is `bootstrap.md`, where the two steps add different
   rows, so sequence the `bootstrap.md` edits in commit order and keep the rows independent.
6. Retarget the nightly: delete the `gate.sh` preflight at
   `scripts/nightly/nightly-forge.sh:91,98-102` and the allowed-tools entry at `:58`, replace
   the wrapper invocation at `:176` with the thin executor driving `--policy auto`, point the
   guard at the installed hook path, and delete `scripts/nightly/gate.sh` and
   `commands/forge-autopilot.md`. AC-P4-10, AC-P4-11.
7. Align `scripts/nightly/report.py` with `contract.mjs` (drop its private `read_handoff`
   regex in favour of the contract's field list; add policy and override columns). Confirm
   `story.py` still parses every run the harness produces. AC-P4-10.
8. Add the `--policy` and `doctor` sections to `README.md` and `bootstrap.md`, including the
   hook copy row and the skill-case requirement.
9. Delete superseded legacy tests (the gate-option wording tests that the auto preview now
   shares, and any test asserting `ask_user` lacks `policy`) in the commits that add their AC
   scenarios; re-run the golden parity with `policy` and `auto` fields added to the golden
   `ask_user` actions. Merge `forge-v2/p4-unattended`.

## Phase hazards

- **`auto` inherits every P2 validator false positive as a send-back.** A plan validator that
  flags a hand-written plan costs a nightly re-invoke, and a second flag kills the run.
  Mitigation: run the first nights with `human` on a scratch branch, read the `auto` previews
  in the payloads (R-P4-6) before trusting the policy, and use `events.jsonl` counts to settle
  the send-back budget (the design doc's open question).
- **The nightly worktree must see the committed driver.** `gate.sh` existed because the
  autopilot ran inside a worktree; the module tree must therefore be committed before a
  nightly runs (the same preflight idea, retargeted at `scripts/forge/`). Keep a
  `git ls-files --error-unmatch` check on the module directory and `forge.json` in
  `nightly-forge.sh`.
- **`CLAUDE_PROJECT_DIR` is the consumer project, not this one.** The guard path resolves in
  Raz-pAI's checkout, so the hook must be installed there by `bootstrap.md`; a tracked-but-
  uninstalled hook fails silently as "no guard". AC-P4-11 asserts the tracked path and the
  settings path agree.
- **`abort` is the honest auto answer more often than it feels.** A policy with many aborts is
  correct when the gates genuinely need judgment; do not paper over it with defaults, because
  an unattended wrong guess is what D9 exists to prevent.

## Out of scope

- Second-host templates and repository hygiene (P5).
- Nightly scheduling, notification, or anything inside the consumer project beyond the
  installed files.
- Multi-run orchestration, parallel worktrees, cross-run reporting.
- Any gate that waits in `auto` — there is nobody to answer.

## Open questions

- ~~What should `auto` do with `docs_sync`?~~ **Settled 2026-10-19: `Skip`** — recorded in the
  dated addendum in `docs/todo/forge-driver-v2-design.md`. Unattended runs write the changelog
  and record `docs_pending`; living-doc edits and design-doc archives stay a human pass.
  R-P4-2, R-P4-3 and AC-P4-6 already state it; the nightly report's pending-docs column belongs
  to step 7.
- **[POST-MERGE — needs data]** Send-back allowance per gate under `auto`: one today, as `gate.sh` had
  it. Read seven mornings before changing it. Per run directory in `docs/nightly/`, in `events.jsonl`,
  take the events with a `gate` field and a `policy: "auto"`; the ones whose `answer` was not an exact
  label (the `interpretation` says so) are the send-backs. Group by gate: a gate where send-backs keep
  failing the same way wants zero and a human; a gate where the second attempt usually clears wants
  two. `report.py`'s gate rows already render most of this per story.
- **[RESOLVED]** The nightly must invoke the driver directly and loop in bash — it does not call
  `/forge`. `run_pipeline` calls `start --policy auto`, then loops on `next --run <dir>`, performing
  each action: it hands the host `task_prompt` from the action and nothing else. The slash-command
  form would put the orchestration back in the model's hands, which is what `p4_nightly_thin_runner`
  greps against (`-p "/`). See `scripts/nightly/nightly-forge.sh:326` (`start`) and `:347` (host
  invocation). The `CLAUDE_BIN` and `--output-format json` in that host call are the nightly's own
  Claude coupling, recorded as a known limit in D12's scope note, not driver behaviour.
