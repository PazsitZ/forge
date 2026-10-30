// acceptance/phase-3.test.mjs — AC-P3-* (docs/todo/phases/phase-3-legibility.md)
//
// Stub by design (R-P0-6): the naming convention and this phase's scenario list are
// visible in the tree before the work starts. P3 begins by replacing these skips
// with real checks and ends with none skipped.

import { test } from 'node:test';

// [AC id, harness scenario name] — from the AC table of docs/todo/phases/phase-3-legibility.md
const PENDING = [
  ['AC-P3-1', 'p3_ledger_independent'],
  ['AC-P3-2', 'p3_ledger_cap_per_cause'],
  ['AC-P3-3', 'p3_cap_gate_options'],
  ['AC-P3-4', 'p3_events_trail'],
  ['AC-P3-5', 'p3_events_answer_recorded'],
  ['AC-P3-6', 'p3_events_defects_recorded'],
  ['AC-P3-7', 'p3_status_running'],
  ['AC-P3-8', 'p3_status_completed'],
  ['AC-P3-9', 'p3_v1_refused'],
  ['AC-P3-10', 'p3_resume_cap_gate_parity'],
  ['AC-P3-11', 'p3_events_append_only'],
];

for (const [id, scenario] of PENDING) {
  test(scenario, { skip: `${id} pending — phase P3 not begun` }, () => {});
}
