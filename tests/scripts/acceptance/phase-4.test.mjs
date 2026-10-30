// acceptance/phase-4.test.mjs — AC-P4-* (docs/todo/phases/phase-4-unattended-config.md)
//
// Stub by design (R-P0-6): the naming convention and this phase's scenario list are
// visible in the tree before the work starts. P4 begins by replacing these skips
// with real checks and ends with none skipped.

import { test } from 'node:test';

// [AC id, harness scenario name] — from the AC table of docs/todo/phases/phase-4-unattended-config.md
const PENDING = [
  ['AC-P4-1', 'p4_policy_human_default'],
  ['AC-P4-2', 'p4_auto_ideal_run'],
  ['AC-P4-3', 'p4_auto_sendback_once'],
  ['AC-P4-4', 'p4_auto_blocking_plan'],
  ['AC-P4-5', 'p4_auto_no_guessing'],
  ['AC-P4-6', 'p4_auto_docs_sync'],
  ['AC-P4-7', 'p4_config_resolution'],
  ['AC-P4-8', 'p4_doctor_pass'],
  ['AC-P4-9', 'p4_doctor_fail'],
  ['AC-P4-10', 'p4_nightly_thin_runner'],
  ['AC-P4-11', 'p4_tool_guard'],
  ['AC-P4-12', 'p4_single_machine_property'],
];

for (const [id, scenario] of PENDING) {
  test(scenario, { skip: `${id} pending — phase P4 not begun` }, () => {});
}
