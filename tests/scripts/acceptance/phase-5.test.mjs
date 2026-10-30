// acceptance/phase-5.test.mjs — AC-P5-* (docs/todo/phases/phase-5-hosts-hygiene.md)
//
// Stub by design (R-P0-6): the naming convention and this phase's scenario list are
// visible in the tree before the work starts. P5 begins by replacing these skips
// with real checks and ends with none skipped.

import { test } from 'node:test';

// [AC id, harness scenario name] — from the AC table of docs/todo/phases/phase-5-hosts-hygiene.md
const PENDING = [
  ['AC-P5-1', 'p5_executor_parity'],
  ['AC-P5-2', 'p5_pi_smoke_evidence'],
  ['AC-P5-3', 'p5_docs_commands_exist'],
  ['AC-P5-4', 'p5_no_dead_references'],
  ['AC-P5-5', 'p5_diagram_matches_contract'],
  ['AC-P5-6', 'p5_tracked_hygiene'],
  ['AC-P5-7', 'p5_single_example'],
  ['AC-P5-8', 'p5_skills_discoverable'],
  ['AC-P5-9', 'p5_host_checklist_matches_doctor'],
];

for (const [id, scenario] of PENDING) {
  test(scenario, { skip: `${id} pending — phase P5 not begun` }, () => {});
}
