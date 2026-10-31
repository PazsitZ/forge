---
status: in-progress
date: 2026-10-30
tags: [test-plan, workflow, orchestrator, forge-driver]
source_doc: docs/todo/forge-driver-v2-plan.md
---

# v2 Test Plan — script-driven orchestrator (take 2)

**Principle:** "the implementation matches" is a *test result*, not an argument. Every AC in
`forge-driver-v2-tracker.md` is mirrored by a named, reproducible scenario. If it is not
asserted by a scenario, it is not done.

## Why the old suite is part of the problem

The 81 passing legacy tests **assert the faults** (F1, F2, F6, F7): they encode take-1's
broken contract, not the intended one. They are not deleted — they are the *pre-refactor
baseline* for the golden-parity test (AC-P0-2), then the specific fault-asserting bodies are
rewritten to assert the new contract as each phase lands.

## Test layers

| layer | what it proves | where | introduced |
|---|---|---|---|
| **Golden parity** | the verbatim module split changed *zero* behavior | `tests/scripts/golden/` + `p0_parity_golden_run` | P0 |
| **Legacy suite** | existing contract, baseline; fault lines rewritten per phase | `tests/scripts/forge-driver.test.mjs` (renamed) | P0 |
| **Acceptance scenarios** | each AC, via a `fake-host` driving the real CLI | `tests/scripts/acceptance/phase-{0..5}.test.mjs` | P0–P5 |
| **Property test** | `human` vs `auto` diverge *only* at gate resolution | `p4_single_machine_property` | P4 |
| **Smoke run** | a real host (Claude, then pi) reaches `done` end-to-end | committed run dir + transcript | P3–P5 |

### The `fake-host` harness

`tests/scripts/fake-host.mjs` generalises the existing subprocess-per-test style: it spawns
the real CLI (`node scripts/forge-driver.mjs start|next …`), feeds synthetic run directories
and hand-written handoff logs, injects faults (missing handoff, bad enum, protocol slip,
killed-mid-write), and asserts on the single JSON action emitted on stdout. It is the arbiter
for P0–P2 and the driver of P3–P5 dogfood.

## How to run

```sh
# whole suite (must be discoverable in directory mode — AC-P0-6)
node --test tests/scripts/

# one layer
node --test tests/scripts/acceptance/phase-1.test.mjs

# driver verbs by hand (synthetic run dir)
node scripts/forge-driver.mjs start "build a rate limiter"
node scripts/forge-driver.mjs next .forge-runs/<dir>            # agent handoff
printf 'looks good, go ahead' | node scripts/forge-driver.mjs next <dir>   # stdin answer
node scripts/forge-driver.mjs status <dir>                       # P3+
node scripts/forge-driver.mjs doctor                             # P4+
```

**Canonical command:** `node --test tests/scripts/` exiting 0. If directory discovery fails,
the suite reports success to nobody (H6) — that is itself a P0 gate.

## Per-phase test gate

A phase merges to `master` only when its scenario file is fully un-skipped and green.
Scenarios land **skipped first** (R17) and are un-skipped when the behavior ships.

| phase | green means | merge |
|---|---|---|
| P0 | golden parity byte-identical; contract single-source; templates clean; discovery fixed | yes |
| P1 | 8 protocol slips never fatal; bare-JSON parses; stale handoff re-invoked | yes |
| P2 | validators emit data; gates carry `present_first`+digest; docs stage real; resume parity | yes |
| P3 | per-cause ledger; `events.jsonl` append-only; state v2; `status` | yes (via `/forge`) |
| P4 | auto policy = human except at gates; `doctor`; `tool_guard.py` | yes (via `/forge`) |
| P5 | pi smoke `done`; docs/diagram/skills agree with `contract.mjs` | yes (via `/forge`) |

## Ground-truth boundaries (do NOT do these)

- The driver does **not** run the project's real test command or `git diff` as ground truth
  (D5). Test-result correctness is the `test-writer` agent's job + the nightly wrapper.
- Validators never edit artifacts — their output is data (gate digest, revise input, event
  line) only (R7).
- Ground truth for the pipeline is the **committed smoke run** (D15) and the `fake-host`
  scenarios — not a human reading the driver source.

## Acceptance criteria = scenarios (69)

One row per AC. `phase-N.test.mjs` must implement and un-skip each. The tracker file holds
the descriptions; this is the test-side index.

| phase | scenario ids | count |
|---|---|---|
| P0 | `p0_agents_match_master`, `p0_parity_golden_run`, `p0_contract_single_source`, `p0_contract_agents`, `p0_contract_templates`, `p0_suite_discovery`, `p0_autopilot_marked_dead`, `p0_bootstrap_modules_documented` | 8 |
| P1 | `p1_handoff_bare_form`, `p1_handoff_agent_mismatch`, `p1_handoff_enums`, `p1_missing_handoff`, `p1_stale_handoff`, `p1_double_next`, `p1_protocol_slip`, `p1_free_text_gate`, `p1_ordinal_and_prefix`, `p1_stdin_verbatim`, `p1_retry_cap`, `p1_mode_detection_fs`, `p1_state_atomic`, `p1_no_fatal_protocol` | 14 |
| P2 | `p2_plan_sections_missing`, `p2_plan_reachability_no`, `p2_plan_blocking`, `p2_plan_researcher_missing`, `p2_revise_carries_defects`, `p2_qa_empty_findings`, `p2_review_present_first`, `p2_test_fail_routing`, `p2_docs_gate_opens`, `p2_docs_apply_reinvokes`, `p2_docs_skip`, `p2_summary_full`, `p2_resume_completed_run`, `p2_resume_docs_writer_latest`, `p2_gate_digest_resume_parity` | 15 |
| P3 | `p3_ledger_independent`, `p3_ledger_cap_per_cause`, `p3_cap_gate_options`, `p3_events_trail`, `p3_events_answer_recorded`, `p3_events_defects_recorded`, `p3_status_running`, `p3_status_completed`, `p3_v1_refused`, `p3_resume_cap_gate_parity`, `p3_events_append_only` | 11 |
| P4 | `p4_policy_human_default`, `p4_auto_ideal_run`, `p4_auto_sendback_once`, `p4_auto_blocking_plan`, `p4_auto_no_guessing`, `p4_auto_docs_sync`, `p4_config_resolution`, `p4_doctor_pass`, `p4_doctor_fail`, `p4_nightly_thin_runner`, `p4_tool_guard`, `p4_single_machine_property` | 12 |
| P5 | `p5_executor_parity`, `p5_pi_smoke_evidence`, `p5_docs_commands_exist`, `p5_no_dead_references`, `p5_diagram_matches_contract`, `p5_tracked_hygiene`, `p5_single_example`, `p5_skills_discoverable`, `p5_host_checklist_matches_doctor` | 9 |

**Total: 69 scenarios.**

## Fault-injection coverage map

The `fake-host` must be able to produce the take-1 fault classes and prove they no longer die:

| inject | proves | covered by |
|---|---|---|
| bare-JSON handoff (no fence) | F17 parsed | AC-P1-1 |
| handoff naming wrong `agent` | F9 defect, not route | AC-P1-2 |
| `test_result: "passed"` / `certainty: maybe` | F9 enum handling | AC-P1-3 |
| expected handoff missing | F1 not fatal | AC-P1-4 |
| `next` with unchanged rework artifact | F3 stale rework | AC-P1-5 |
| `next` with no stdin / empty / whitespace | F1/F10 not fatal | AC-P1-6,7,14 |
| free-text answer `looks good, go ahead` | F2 accepted | AC-P1-8 |
| ordinal `2`, prefix `proceed anyway`, `abort` | F2 accepted | AC-P1-9 |
| answer with `"` `` ` `` `$(` + newline, incl. `$(touch /tmp/PWNED)` | F10 verbatim, no exec | AC-P1-10 |
| 3 invalid handoffs in a row | F1/F9 bounded | AC-P1-11 |
| `.md` path / missing path / plain text arg | F8 mode detection | AC-P1-12 |
| state truncated mid-write | F11/H2 recovery, atomic | AC-P1-13 |
| all 8 slips in sequence | F1 no fatal anywhere | AC-P1-14 |
| `plan.md` missing sections / `no` verdict / `[BLOCKING]` / no researcher | F14 validation | AC-P2-1..4 |
| qa `sure` + empty findings | F4 artifact gate | AC-P2-6,7 |
| docs `dont-know` | F6 docs stage | AC-P2-9..11 |
| resume: completed / docs-latest / cap gate | F5 resume | AC-P2-13,14,15; AC-P3-10 |
| 2+2+2 rework loops then a 3rd on one cause | F7 per-cause cap | AC-P3-1..3 |
| `--policy auto` ideal / send-back / blocking / unknown gate | F12 auto policy | AC-P4-2..5 |

## Pre-flight (record before/while P0)

- [ ] **Node floor:** run the suite on 18, 20, 22. Confirm `fs.cpSync`, `node --test`
      directory discovery, and `structuredClone` all behave. Record the minimum in `bootstrap.md`.
- [ ] **Discovery smoke:** `node --test tests/scripts/` must exit 0 and print the scenario
      count (not silently pass on one file). This is AC-P0-6.

## Definition of done (whole v2)

1. All 69 scenarios un-skipped and green via `node --test tests/scripts/`.
2. All 18 take-1 faults closed (see tracker fault matrix).
3. A real pi smoke run committed reaching `done` (AC-P5-2), with transcript + run dir.
4. `doctor` passes on a clean install (AC-P4-8).
5. Tracker boxes all checked; branch merged to `master`.

## Related

- `docs/todo/forge-driver-v2-manual-test.md` — the human walkthrough this suite cannot replace
- `docs/todo/forge-driver-v2-tracker.md` — the AC checklist being driven by this plan
- `docs/todo/forge-driver-v2-plan.md` — hazards H1–H9, SC-* stage contracts, R1–R17
