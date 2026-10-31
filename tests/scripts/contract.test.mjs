// contract.test.mjs — internal consistency of the contract's own tables.
//
// These are not acceptance criteria: they check that the maps agree with each
// other, so a new gate or stage cannot be added to one table and forgotten in
// another. The AC-level checks (including the AC-P0-3 purity scan, which looks
// outward at scripts/ rather than inward at contract.mjs) live in
// acceptance/phase-0.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as C from '../../scripts/forge/contract.mjs';
import { GATE_HANDLERS } from '../../scripts/forge/machine.mjs';

const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts');

test('every gate has data, an id entry and a handler', () => {
  for (const id of C.GATE_IDS) {
    assert.ok(C.GATES[id], `gate "${id}" missing from GATES`);
    assert.ok(GATE_HANDLERS[id], `gate "${id}" missing from GATE_HANDLERS`);
    const gate = C.GATES[id];
    assert.ok(gate.header, `gate "${id}" has no header`);
    assert.ok(gate.genericQuestion, `gate "${id}" has no genericQuestion`);
    assert.ok(Array.isArray(gate.options) && gate.options.length >= 2, `gate "${id}" needs 2+ options`);
    for (const option of gate.options) {
      assert.ok(Object.values(C.OPTION).includes(option), `gate "${id}" option "${option}" is not in OPTION`);
    }
    if (gate.artifact) {
      const knownArtifacts = Object.values(C.ARTIFACTS).flat();
      assert.ok(knownArtifacts.includes(gate.artifact), `gate "${id}" names artifact "${gate.artifact}" which no stage produces`);
    }
  }
  for (const id of Object.keys(C.GATES)) {
    assert.ok(C.GATE_IDS.includes(id), `GATES has "${id}" but GATE_IDS does not`);
    assert.equal(C.GATE_ID[id], id, `GATE_ID.${id} must equal its own key`);
  }
});

test('gate stage links point at real stages and their handoffs', () => {
  for (const [id, stage] of Object.entries(C.GATE_HANDOFF_STAGE)) {
    assert.ok(C.GATE_ID[id] === id, `GATE_HANDOFF_STAGE key "${id}" is not a gate id`);
    assert.ok(C.STAGE_ORDER.includes(stage), `gate "${id}" links to unknown stage "${stage}"`);
    assert.ok(C.HANDOFF_FILE[stage], `stage "${stage}" has no handoff file`);
    assert.equal(C.HANDOFF_FILE[stage], `${stage}.md`, `handoff naming drifted for "${stage}"`);
  }
});

test('stage tables agree with each other', () => {
  for (const stage of C.STAGE_ORDER) {
    assert.equal(C.STAGES[Object.keys(C.STAGES).find((k) => C.STAGES[k] === stage)], stage, `stage "${stage}" missing from STAGES`);
    assert.ok(C.HANDOFF_FILE[stage], `stage "${stage}" missing from HANDOFF_FILE`);
    assert.ok(C.AWAITING, 'AWAITING missing');
  }
  // Resume scans most-recent-first so an interrupted run picks up where it
  // stopped; planner is last as the fallback when nothing later exists.
  //
  // Docs-writer leads even though it is the last stage, because a docs handoff
  // does not by itself mean the run finished: pending living docs reopen the
  // sync gate (R-P2-7). Scanning it after test-writer would route a resume past a
  // decision the human still owes.
  assert.deepEqual(C.RESUME_SCAN_ORDER, [
    C.STAGES.DOCS_WRITER,
    C.STAGES.TEST_WRITER,
    C.STAGES.QA_REVIEWER,
    C.STAGES.CODER,
    C.STAGES.PLANNER,
  ]);
  assert.equal(new Set(C.RESUME_SCAN_ORDER).size, C.RESUME_SCAN_ORDER.length, 'resume scan order lists a stage twice');
});

test('every stage that can fail its contract has a gate to fail into', () => {
  for (const [stage, gate] of Object.entries(C.GATE_FOR_STAGE)) {
    assert.ok(C.STAGE_ORDER.includes(stage), `GATE_FOR_STAGE has unknown stage "${stage}"`);
    assert.ok(C.GATES[gate], `stage "${stage}" routes to unknown gate "${gate}"`);
  }
  // The stages with an artifact to check are the stages the driver can complain about.
  for (const stage of [C.STAGES.PLANNER, C.STAGES.CODER, C.STAGES.QA_REVIEWER, C.STAGES.TEST_WRITER, C.STAGES.DOCS_WRITER]) {
    assert.ok(C.GATE_FOR_STAGE[stage], `stage "${stage}" has no gate for a failed contract`);
  }
});

// P3 replaced take-1's per-stage escalation counters with a ledger keyed by cause
// (R-P3-1): "the coder bounced three times" conflated clarification rounds, review
// fixes and test fixes, so a run could reach its cap with a loop it never ran.
test('every rework cause names a stage, a plain sentence, an artifact and an advance', () => {
  assert.ok(Object.keys(C.REWORK_CAUSES).length >= 5, 'the ledger is meant to cover every loop, not a subset');
  for (const [cause, spec] of Object.entries(C.REWORK_CAUSES)) {
    assert.ok(C.STAGE_ORDER.includes(spec.stage), `cause "${cause}" names unknown stage "${spec.stage}"`);
    assert.ok(spec.plain && spec.plain === spec.plain.trim(), `cause "${cause}" needs a plain-words description`);
    assert.ok(spec.advance_says, `cause "${cause}" must say what Proceed anyway would do`);
    // The file has to be one the run directory actually holds, named in the contract.
    const runFiles = [...Object.values(C.ARTIFACTS).flat(), ...Object.values(C.RUN_FILES)];
    assert.ok(runFiles.includes(spec.artifact), `cause "${cause}" points at "${spec.artifact}", which no stage produces`);
  }
  // Id handles derive from the table, and the ledger keys off them.
  assert.deepEqual(C.REWORK_CAUSE_IDS, Object.keys(C.REWORK_CAUSES));
  for (const cause of C.REWORK_CAUSE_IDS) {
    assert.equal(C.REWORK_CAUSE[cause.toUpperCase()], cause, `REWORK_CAUSE.${cause.toUpperCase()} must equal its own key`);
  }
  assert.equal(C.REWORK_CAP, 3, 'R-P3-1 fixes the budget at 3 rounds per cause');
  // The one gate every exhausted budget routes to.
  assert.ok(C.GATES.rework_cap, 'rework_cap gate missing');
  assert.deepEqual(C.GATES.rework_cap.options, [C.OPTION.RETRY, C.OPTION.PROCEED_ANYWAY, C.OPTION.ABORT]);
  assert.equal(C.GATES.rework_cap.free_text, null, 'free text at a cap gate has no branch to land in; it re-emits');
  // Take-1's per-loop cap gates are gone, not kept alongside as aliases.
  for (const retired of ['plan_revise_cap', 'planner_escalation_cap', 'coder_clarify_cap', 'coder_fix_cap', 'testwriter_cap']) {
    assert.ok(!C.GATES[retired], `the retired gate "${retired}" is still declared`);
  }
});

test('every prompt template the contract names exists on disk', () => {
  const promptsDir = path.join(SCRIPTS_DIR, 'prompts');
  for (const [key, name] of Object.entries(C.TEMPLATES)) {
    assert.ok(name.endsWith('.md'), `TEMPLATES.${key} is not a .md filename`);
    assert.ok(fs.existsSync(path.join(promptsDir, name)), `missing template scripts/prompts/${name}`);
  }
});

test('every handoff field is required by exactly one stage table entry', () => {
  const declared = new Set();
  for (const [stage, spec] of Object.entries(C.HANDOFF)) {
    assert.ok(C.STAGE_ORDER.includes(stage), `HANDOFF has unknown stage "${stage}"`);
    for (const field of spec.required) declared.add(field);
    for (const [field, allowed] of Object.entries(spec.enums || {})) {
      assert.ok(spec.required.includes(field), `enum field "${stage}.${field}" must also be required`);
      assert.ok(allowed.length > 0, `${stage}.${field} declares an enum with no values`);
      for (const value of allowed) {
        assert.equal(typeof value, 'string', `${stage}.${field} has a non-string enum value`);
      }
    }
    for (const field of spec.optional || []) {
      assert.ok(!spec.required.includes(field), `"${stage}.${field}" is declared both required and optional`);
    }
  }
  // Fields the machine reads must be declared, or validation cannot catch a
  // stage that omits them.
  for (const field of ['status', 'certainty']) {
    for (const stage of C.STAGE_ORDER) {
      if (stage === C.STAGES.RESEARCHER) continue;
      assert.ok(declared.has(field), `"${field}" is read by the machine but declared nowhere`);
    }
  }
});

test('summary log files are real run-directory artifacts', () => {
  // Two kinds of file a finished run can list: what the agents wrote, and what the
  // driver wrote (state and the decision trail).
  const driverWritten = [C.RUN_FILES.STATE, C.RUN_FILES.EVENTS];
  const known = [...Object.values(C.HANDOFF_FILE), ...Object.values(C.ARTIFACTS).flat(), ...driverWritten];
  for (const f of C.SUMMARY_LOG_FILES) {
    assert.ok(known.includes(f), `SUMMARY_LOG_FILES entry "${f}" is not a known artifact`);
  }
});
