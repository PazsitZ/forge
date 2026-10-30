// acceptance/phase-2.test.mjs — AC-P2-* (docs/todo/phases/phase-2-correctness.md)
//
// Stub by design (R-P0-6): the naming convention and this phase's scenario list are
// visible in the tree before the work starts. P2 begins by replacing these skips
// with real checks and ends with none skipped.

import { test } from 'node:test';

// [AC id, harness scenario name] — from the AC table of docs/todo/phases/phase-2-correctness.md
const PENDING = [
  ['AC-P2-1', 'p2_plan_sections_missing'],
  ['AC-P2-2', 'p2_plan_reachability_no'],
  ['AC-P2-3', 'p2_plan_blocking'],
  ['AC-P2-4', 'p2_plan_researcher_missing'],
  ['AC-P2-5', 'p2_revise_carries_defects'],
  ['AC-P2-6', 'p2_qa_empty_findings'],
  ['AC-P2-7', 'p2_review_present_first'],
  ['AC-P2-8', 'p2_test_fail_routing'],
  ['AC-P2-9', 'p2_docs_gate_opens'],
  ['AC-P2-10', 'p2_docs_apply_reinvokes'],
  ['AC-P2-11', 'p2_docs_skip'],
  ['AC-P2-12', 'p2_summary_full'],
  ['AC-P2-13', 'p2_resume_completed_run'],
  ['AC-P2-14', 'p2_resume_docs_writer_latest'],
  ['AC-P2-15', 'p2_gate_digest_resume_parity'],
];

for (const [id, scenario] of PENDING) {
  test(scenario, { skip: `${id} pending — phase P2 not begun` }, () => {});
}
