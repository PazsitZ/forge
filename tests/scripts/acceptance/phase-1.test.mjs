// acceptance/phase-1.test.mjs — AC-P1-1..14 (docs/todo/phases/phase-1-never-die.md)
//
// Landed scenarios are real checks; the rest stay skipped carrying their id, so a
// phase begins by unskipping and ends with none skipped (R-P0-6).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FORM, parseHandoff, validateHandoff } from '../../../scripts/forge/handoff.mjs';
import { drive, hostCwd, startRun } from '../fake-host.mjs';

function tmpHandoff(name, contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, contents);
  return file;
}

// The canonical form is generated from what the agents are told to write, not invented here:
// agents/planner.md — "the `## handoff-payload` JSON below plus "agent": "planner" and
// "ts": ..., then `---`, then:" <narrative>". Keys mirror agents/planner.md's payload block.
function barePlannerHandoff({ agent = 'planner', status = 'done', certainty = 'sure' } = {}) {
  const payload = {
    agent,
    ts: '2026-10-30T14:00:00Z',
    status,
    certainty,
    escalate: false,
    escalate_to: null,
    escalate_reason: null,
    plan_path: '/run/plan.md',
    source_doc: null,
    log_path: '/run/planner.md',
  };
  return `${JSON.stringify(payload, null, 2)}\n---\n\n# planner @ 2026-10-30T14:00:00Z\n\n## did\n- read the brief\n`;
}

// ---- landed ------------------------------------------------------------------

function p1_handoff_bare_form() {
  const bare = parseHandoff(tmpHandoff('planner.md', barePlannerHandoff()));
  assert.ok(bare.ok, `bare form must parse: ${bare.error}`);
  assert.equal(bare.form, FORM.BARE);
  assert.equal(bare.payload.status, 'done');

  // The fenced shape from master's template text still parses.
  const fenced = parseHandoff(
    tmpHandoff('planner.md', `## handoff-payload\n\`\`\`json\n${JSON.stringify({ agent: 'planner', status: 'done', certainty: 'sure', plan_path: 'p', log_path: 'l' })}\n\`\`\`\n`)
  );
  assert.ok(fenced.ok, `fenced form must parse: ${fenced.error}`);
  assert.equal(fenced.form, FORM.FENCED_BEFORE_DIVIDER);

  // A fenced block after the divider is the pre-v2 shape: accepted, reported distinctly.
  const late = parseHandoff(
    tmpHandoff('planner.md', `---\nnarrative first\n\n\`\`\`json\n${JSON.stringify({ agent: 'planner', status: 'done', certainty: 'sure', plan_path: 'p', log_path: 'l' })}\n\`\`\`\n`)
  );
  assert.ok(late.ok, `late fenced form must still parse: ${late.error}`);
  assert.equal(late.form, FORM.FENCED_ANYWHERE);

  // A brace inside a string must not end the scan early.
  const tricky = parseHandoff(
    tmpHandoff('planner.md', `${JSON.stringify({ agent: 'planner', status: 'done', certainty: 'sure', plan_path: 'a}b.md', log_path: 'l' })}\n---\nnarrative\n`)
  );
  assert.ok(tricky.ok, `a brace inside a value must not break parsing: ${tricky.error}`);
  assert.equal(tricky.payload.plan_path, 'a}b.md');

  // Unreadable and JSON-less files are reported, never thrown.
  const missing = parseHandoff(path.join(os.tmpdir(), 'p1-definitely-absent', 'planner.md'));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /unreadable/);

  const noJson = parseHandoff(tmpHandoff('planner.md', '# planner\n\nno payload here\n'));
  assert.equal(noJson.ok, false);
  assert.match(noJson.error, /no handoff JSON/);

  const broken = parseHandoff(tmpHandoff('planner.md', '{ not json at all }\n---\nnarrative\n'));
  assert.equal(broken.ok, false);
  assert.match(broken.error, /not valid JSON/);
}

function p1_handoff_agent_mismatch() {
  const parsed = parseHandoff(tmpHandoff('planner.md', barePlannerHandoff({ agent: 'coder' })));
  assert.ok(parsed.ok);
  const result = validateHandoff(parsed.payload, 'planner');
  assert.equal(result.ok, false, 'a handoff written by another stage must not validate');
  assert.ok(
    result.defects.some((d) => /written by "coder".*stage "planner"/.test(d)),
    `defect must name both the writer and the stage read for: ${JSON.stringify(result.defects)}`
  );
}

function p1_handoff_enums() {
  const base = {
    agent: 'coder',
    ts: '2026-10-30T14:00:00Z',
    status: 'done',
    certainty: 'sure',
    files_touched: [],
    files_added: [],
    followups: [],
    summary: 's',
    log_path: 'l',
  };

  // test_result folding (SC-test-1)
  for (const raw of ['PASSED', 'passed', 'Passed', 'ok']) {
    const r = validateHandoff({ ...base, test_result: raw }, 'coder');
    assert.equal(r.ok, true, `${raw} should fold, not defect: ${JSON.stringify(r.defects)}`);
    assert.equal(r.normalized.test_result, 'pass', `${raw} must fold to pass`);
  }
  for (const raw of ['FAILED', 'failed']) {
    assert.equal(validateHandoff({ ...base, test_result: raw }, 'coder').normalized.test_result, 'fail');
  }

  // An unknown enum value is a defect, never a silent default.
  const badTest = validateHandoff({ ...base, test_result: 'mostly' }, 'coder');
  assert.equal(badTest.ok, false);
  assert.ok(badTest.defects.some((d) => d.includes('test_result')));

  const badStatus = validateHandoff({ ...base, status: 'finished' }, 'coder');
  assert.equal(badStatus.ok, false);
  assert.ok(badStatus.defects.some((d) => d.includes('status')));

  const badCertainty = validateHandoff({ ...base, certainty: 'maybe' }, 'coder');
  assert.equal(badCertainty.ok, false, 'certainty: maybe must be a defect, not coerced to sure');
  assert.ok(badCertainty.defects.some((d) => d.includes('certainty')));

  // A missing certainty normalises to unsure so the stage gate opens instead of advancing.
  const { certainty, ...noCertainty } = base;
  const missing = validateHandoff(noCertainty, 'coder');
  assert.equal(missing.ok, true, `a missing certainty is normalised, not a defect: ${JSON.stringify(missing.defects)}`);
  assert.equal(missing.normalized.certainty, 'unsure', 'missing certainty must read as unsure');

  // escalate consistency
  const esc = validateHandoff({ ...base, escalate: true }, 'coder');
  assert.equal(esc.ok, false);
  assert.ok(esc.defects.some((d) => d.includes('escalate_to')));
  assert.ok(esc.defects.some((d) => d.includes('escalate_reason')));

  // missing required field
  const { log_path, ...noLog } = base;
  const noLogResult = validateHandoff(noLog, 'coder');
  assert.equal(noLogResult.ok, false);
  assert.ok(noLogResult.defects.some((d) => d.includes('log_path')));
}

function p1_state_atomic() {
  const cwd = hostCwd();
  const started = startRun(cwd, 'build a widget');
  assert.ok(started.res.json, `start produced no JSON: ${started.res.stdout}`);
  const runDir = started.runDir;
  const stateFile = path.join(runDir, '.forge-state.json');

  // A state file truncated mid-write is the failure mode atomic writes prevent;
  // when it happens anyway (external damage), the report must be actionable.
  fs.writeFileSync(stateFile, '{"ts": "2026-10-30", "current_st');
  const r = drive('next', { run: runDir });
  assert.equal(r.json.action, 'error', 'a corrupt state file must report an error action');
  assert.match(r.json.error, /\.forge-state\.json/, 'the error must name the state file');
  assert.ok(
    r.json.error.includes(runDir),
    `the error must name the run directory ${runDir}: ${r.json.error}`
  );
  assert.ok(!/\n/.test(r.json.error.trim()), `the error must be one line, not a stack trace: ${r.json.error}`);
  assert.equal(r.stdout.trim().split('\n').length, 1, 'the driver must still print exactly one JSON line');

  // Normal operation leaves no temp files behind.
  const clean = startRun(hostCwd(), 'build a widget');
  const cleanDir = clean.runDir;
  drive('next', { run: cleanDir });
  const temps = fs.readdirSync(cleanDir).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(temps, [], 'saveState must not leave .tmp files behind');

  // And the published file is valid JSON after every write.
  const state = JSON.parse(fs.readFileSync(path.join(cleanDir, '.forge-state.json'), 'utf8'));
  assert.equal(state.current_stage, 'planner');
}

const LAND = [
  ['AC-P1-1', 'p1_handoff_bare_form', p1_handoff_bare_form],
  ['AC-P1-2', 'p1_handoff_agent_mismatch', p1_handoff_agent_mismatch],
  ['AC-P1-3', 'p1_handoff_enums', p1_handoff_enums],
  ['AC-P1-13', 'p1_state_atomic', p1_state_atomic],
];

// ---- pending -----------------------------------------------------------------

// [AC id, harness scenario name] — from the AC table of docs/todo/phases/phase-1-never-die.md
const PENDING = [
  ['AC-P1-4', 'p1_missing_handoff'],
  ['AC-P1-5', 'p1_stale_handoff'],
  ['AC-P1-6', 'p1_double_next'],
  ['AC-P1-7', 'p1_protocol_slip'],
  ['AC-P1-8', 'p1_free_text_gate'],
  ['AC-P1-9', 'p1_ordinal_and_prefix'],
  ['AC-P1-10', 'p1_stdin_verbatim'],
  ['AC-P1-11', 'p1_retry_cap'],
  ['AC-P1-12', 'p1_mode_detection_fs'],
  ['AC-P1-14', 'p1_no_fatal_protocol'],
];

for (const [, scenario, fn] of LAND) test(scenario, fn);

for (const [id, scenario] of PENDING) {
  test(scenario, { skip: `${id} pending — phase P1 not complete` }, () => {});
}
