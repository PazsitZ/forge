// acceptance/phase-1.test.mjs — AC-P1-* (docs/todo/phases/phase-1-never-die.md)
//
// Stub by design (R-P0-6): the naming convention and this phase's scenario list are
// visible in the tree before the work starts. P1 begins by replacing these skips
// with real checks and ends with none skipped.

import { test } from 'node:test';

// [AC id, harness scenario name] — from the AC table of docs/todo/phases/phase-1-never-die.md
const PENDING = [
  ['AC-P1-1', 'p1_handoff_bare_form'],
  ['AC-P1-2', 'p1_handoff_agent_mismatch'],
  ['AC-P1-3', 'p1_handoff_enums'],
  ['AC-P1-4', 'p1_missing_handoff'],
  ['AC-P1-5', 'p1_stale_handoff'],
  ['AC-P1-6', 'p1_double_next'],
  ['AC-P1-7', 'p1_protocol_slip'],
  ['AC-P1-8', 'p1_free_text_gate'],
  ['AC-P1-9', 'p1_ordinal_and_prefix'],
  ['AC-P1-10', 'p1_stdin_verbatim'],
  ['AC-P1-11', 'p1_retry_cap'],
  ['AC-P1-12', 'p1_mode_detection_fs'],
  ['AC-P1-13', 'p1_state_atomic'],
  ['AC-P1-14', 'p1_no_fatal_protocol'],
];

for (const [id, scenario] of PENDING) {
  test(scenario, { skip: `${id} pending — phase P1 not begun` }, () => {});
}
