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
import { drive, hostCwd, readState, startRun, workflowDirFor, writeHandoff } from '../fake-host.mjs';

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

  // Outward: the stage that owns the slot is re-invoked, routing does not move.
  const cwd = hostCwd();
  const started = startRun(cwd, 'build a widget');
  writeHandoff(started.runDir, 'planner', { certainty: 'sure' }, {});
  drive('next', { run: started.runDir, cwd });
  drive('next', { run: started.runDir, cwd, stdin: 'Approve' });
  writeHandoff(started.runDir, 'coder', { agent: 'planner', certainty: 'sure' }, {});
  const r = drive('next', { run: started.runDir, cwd });
  assert.equal(r.json.action, 'invoke_agent', 'a mismatched handoff must not advance the pipeline');
  assert.equal(r.json.agent, 'coder');
  assert.equal(readState(started.runDir).current_stage, 'coder');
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

// Drive a fresh run to the plan_approval gate with a `sure` planner handoff.
function atPlanGate(cwd = hostCwd(), payload = { certainty: 'sure' }) {
  const started = startRun(cwd, 'build a widget');
  writeHandoff(started.runDir, 'planner', { status: 'done', ...payload }, { summary: 'plan v1' });
  const ask = drive('next', { run: started.runDir, cwd });
  return { cwd, runDir: started.runDir, ts: started.ts, ask, state: readState(started.runDir) };
}

/** Replace state in place, keeping it a legal file — tests must not corrupt it by accident. */
function patchState(runDir, patch) {
  const state = readState(runDir);
  fs.writeFileSync(path.join(runDir, '.forge-state.json'), JSON.stringify({ ...state, ...patch }, null, 2));
  return readState(runDir);
}

function p1_missing_handoff() {
  const cwd = hostCwd();
  const started = startRun(cwd, 'build a widget');
  // Nothing written: the previous driver called this a fatal error and the run
  // was over. Now it is one retry with the defect named.
  const r = drive('next', { run: started.runDir, cwd });
  assert.equal(r.status, 0, `exit 0 required: ${r.stdout}${r.stderr}`);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'planner', 'the same stage is re-invoked');
  assert.match(r.json.task_prompt, /Correction required/);
  assert.match(r.json.task_prompt, /planner\.md was not written/);
  assert.ok(r.json.note, 'the action carries a note about the rejection');

  const state = readState(started.runDir);
  assert.equal(state.retries.planner, 1, 'retries incremented for the stage that failed');
  assert.equal(state.retries.coder, undefined, 'retry counts are per stage');
  assert.equal(state.awaiting, 'agent_handoff');
}

function p1_stale_handoff() {
  const run = atPlanGate();
  assert.equal(run.ask.json.action, 'ask_user');
  const answered = drive('next', { run: run.runDir, cwd: run.cwd, stdin: 'Revise: split the parser out of the loader' });
  assert.equal(answered.json.action, 'invoke_agent');
  assert.equal(answered.json.agent, 'planner');

  // The host calls `next` before the planner rewrote anything. The file on disk
  // is the artifact the previous round already consumed.
  const r = drive('next', { run: run.runDir, cwd: run.cwd });
  assert.equal(r.status, 0);
  assert.equal(r.json.action, 'invoke_agent', 'a stale handoff re-invokes the planner');
  assert.equal(r.json.agent, 'planner');
  assert.match(r.json.task_prompt, /unchanged since the previous round/);
  assert.notEqual(r.json.action, 'ask_user', 'the plan gate must not be re-emitted from stale bytes');

  const state = readState(run.runDir);
  assert.equal(state.gate, null, 'the answered gate stays closed');
  assert.equal(state.retries.planner, 1);

  // And the stale plan never reaches the coder: routing only happens on new bytes.
  assert.equal(state.current_stage, 'planner');
}

function p1_double_next() {
  const run = atPlanGate();
  const before = readState(run.runDir);
  const historyBefore = before.history.length;

  const first = drive('next', { run: run.runDir, cwd: run.cwd });
  assert.equal(first.json.action, 'ask_user', 'first slip re-emits');

  const second = drive('next', { run: run.runDir, cwd: run.cwd });
  assert.equal(second.status, 0);
  assert.equal(second.json.action, 'wait', 'repeating the slip returns wait');
  assert.ok(second.json.waiting_for, 'wait says what it is waiting for');

  const after = readState(run.runDir);
  assert.equal(after.history.length, historyBefore, 'neither slip added a ledger entry');
  const { history: _ignored, ...stableBefore } = before;
  const { history: _ignored2, ...stableAfter } = after;
  assert.equal(stableAfter.repeat_count, 1, 'wait does not keep counting');
  assert.equal(JSON.stringify(stableAfter.gate), JSON.stringify(stableBefore.gate));
  assert.equal(JSON.stringify(stableAfter.pending_action), JSON.stringify(stableBefore.pending_action));
}

function p1_protocol_slip() {
  const run = atPlanGate();
  const r = drive('next', { run: run.runDir, cwd: run.cwd });
  assert.equal(r.json.action, 'ask_user');
  assert.ok(r.json.note, 'the re-emitted action explains the slip');

  const { note: _drop, ...again } = r.json;
  const { note: _drop2, ...original } = run.ask.json;
  assert.equal(JSON.stringify(again), JSON.stringify(original), 'the question is re-emitted byte-identically');

  // Answering the re-emitted gate still works, so the note is not a dead end.
  const answered = drive('next', { run: run.runDir, cwd: run.cwd, stdin: 'Approve' });
  assert.equal(answered.json.action, 'invoke_agent');
  assert.equal(answered.json.agent, 'coder');
}

function p1_free_text_gate() {
  const run = atPlanGate();
  const r = drive('next', { run: run.runDir, cwd: run.cwd, stdin: 'looks good, go ahead' });
  assert.equal(r.status, 0);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder', '"looks good, go ahead" resolves to Approve');
  assert.ok(r.json.interpretation, 'the action carries the interpretation');
  assert.match(r.json.interpretation, /looks good, go ahead/);
  assert.match(r.json.interpretation, /Approve/);

  // Free feedback takes the gate's rework branch, and says so.
  const run2 = atPlanGate(hostCwd());
  const feedback = drive('next', { run: run2.runDir, cwd: run2.cwd, stdin: 'the data layer is missing entirely' });
  assert.equal(feedback.json.action, 'invoke_agent');
  assert.equal(feedback.json.agent, 'planner', 'unmatched feedback takes the Revise branch');
  assert.match(feedback.json.task_prompt, /data layer is missing entirely/);
  assert.match(feedback.json.interpretation, /Revise/);
}

/**
 * A refusal that happens to contain an approval word must not approve (OPEN-2).
 *
 * Every string here matched Approve once: "ok" inside "not ok" and inside
 * "br-ok-en", "proceed" inside "do not proceed", and "one" as the first option —
 * which at this gate is Approve. Each now takes the gate's rework branch with the
 * text kept verbatim, so the worst reading costs a planner round rather than
 * sending an unapproved plan to the coder.
 */
function p1_negation_never_approves() {
  const refusals = ['not ok', 'do not proceed', 'the build is broken', 'one more time'];
  for (const reply of refusals) {
    const run = atPlanGate();
    const r = drive('next', { run: run.runDir, cwd: run.cwd, stdin: reply });
    assert.equal(r.status, 0, `"${reply}" is answered, not an error`);
    assert.equal(r.json.action, 'invoke_agent');
    assert.equal(r.json.agent, 'planner', `"${reply}" must never resolve to Approve`);
    assert.ok(
      r.json.task_prompt.includes(reply),
      `"${reply}" reaches the planner verbatim, got: ${r.json.task_prompt}`,
    );
    assert.match(r.json.interpretation, /matched no option label/, 'the judgment call is reported');
  }

  // The guard is a veto on refusal cues, not on plain language: praise still works,
  // so a user who approves with words is not sent into a rework round.
  for (const praise of ['ok', 'looks good', 'lgtm', 'good to go']) {
    const run = atPlanGate();
    const r = drive('next', { run: run.runDir, cwd: run.cwd, stdin: praise });
    assert.equal(r.json.agent, 'coder', `"${praise}" still approves`);
  }
}

function p1_ordinal_and_prefix() {
  // "2" is the second option of plan_approval → Revise.
  const ordinal = atPlanGate();
  const r2 = drive('next', { run: ordinal.runDir, cwd: ordinal.cwd, stdin: '2' });
  assert.equal(r2.json.action, 'invoke_agent');
  assert.equal(r2.json.agent, 'planner');
  assert.match(r2.json.interpretation, /option 2 of 3/);

  // "proceed anyway" at coder_unsure → Proceed anyway (prefix, not free text).
  const cwd = hostCwd();
  const started = startRun(cwd, 'build a widget');
  writeHandoff(started.runDir, 'planner', { certainty: 'sure' }, {});
  drive('next', { run: started.runDir, cwd });
  drive('next', { run: started.runDir, cwd, stdin: 'Approve' });
  writeHandoff(started.runDir, 'coder', { certainty: 'unsure' }, { 'why-handover': 'unsure about the cache' });
  const unsure = drive('next', { run: started.runDir, cwd });
  assert.equal(unsure.json.header, 'Coder uncertain');
  const proceed = drive('next', { run: started.runDir, cwd, stdin: 'proceed anyway' });
  assert.equal(proceed.json.action, 'invoke_agent');
  assert.equal(proceed.json.agent, 'qa-reviewer');
  assert.equal(proceed.json.interpretation, undefined, 'a prefix match needs no interpretation');

  // "abort" at review_approval aborts.
  writeHandoff(started.runDir, 'qa-reviewer', { certainty: 'sure' }, {});
  const review = drive('next', { run: started.runDir, cwd });
  assert.equal(review.json.header, 'Review approval');
  const aborted = drive('next', { run: started.runDir, cwd, stdin: 'abort' });
  assert.equal(aborted.json.action, 'abort');
}

function p1_stdin_verbatim() {
  const pwned = '/tmp/PWNED_p1';
  try {
    fs.rmSync(pwned);
  } catch {
    /* absent is the expected state */
  }

  const needle = 'keep "quotes", `backticks`, $(touch /tmp/PWNED_p1) and 100% of the\nsecond line';
  const run = atPlanGate();
  const r = drive('next', { run: run.runDir, cwd: run.cwd, stdin: `Revise: ${needle}` });
  assert.equal(r.json.action, 'invoke_agent');
  assert.ok(
    r.json.task_prompt.includes(needle),
    `the prompt must carry the answer verbatim, got: ${JSON.stringify(r.json.task_prompt)} `
  );
  assert.ok(r.json.task_prompt.includes('\nsecond line'), 'the newline survives');
  assert.equal(fs.existsSync(pwned), false, '$(touch) must not execute: answers are data, not a shell');
}

function p1_retry_cap() {
  const cwd = hostCwd();
  const started = startRun(cwd, 'build a widget');
  let last = null;
  // Three rejections, each a different payload so the fingerprint moves and the
  // driver is testing the schema, not staleness.
  for (const [i, certainty] of ['maybe', 'perhaps', 'undecided'].entries()) {
    writeHandoff(started.runDir, 'planner', { status: 'done', certainty, summary: `attempt ${i + 1}` }, {});
    last = drive('next', { run: started.runDir, cwd });
  }
  assert.equal(last.status, 0);
  assert.equal(last.json.action, 'ask_user', 'the third rejection opens the gate instead of retrying again');
  assert.equal(last.json.header, 'Agent output invalid');
  assert.deepEqual(last.json.options, ['Retry', 'Proceed anyway', 'Abort']);
  for (const word of ['maybe', 'perhaps', 'undecided']) {
    assert.match(last.json.question, new RegExp(word), 'the gate lists every defect it accumulated');
  }

  const state = readState(started.runDir);
  assert.equal(state.retries.planner, 3);
  assert.equal(state.awaiting, 'user_response');

  // "Proceed anyway" advances on the best payload available; the user outranks
  // the contract.
  const proceed = drive('next', { run: started.runDir, cwd, stdin: 'Proceed anyway' });
  assert.equal(proceed.json.action, 'ask_user');
  assert.equal(proceed.json.header, 'Plan review');
}

function p1_mode_detection_fs() {
  const cwd = hostCwd();

  // Plain text → idea-first.
  const idea = drive('start', { args: 'add a login page', cwd });
  assert.equal(idea.json.action, 'invoke_agent');
  assert.match(idea.json.task_prompt, /idea-first mode/);

  // An existing .md → doc-first.
  const cwd2 = hostCwd();
  const spec = path.join(cwd2, 'spec.md');
  fs.writeFileSync(spec, '# spec\n', 'utf8');
  const doc = drive('start', { args: spec, cwd: cwd2 });
  assert.equal(doc.json.action, 'invoke_agent');
  assert.match(doc.json.task_prompt, /doc-first mode/);

  // An existing directory → resume. Two shapes, because a run can be resumed
  // with state (re-emit what it was waiting for) or with artifacts alone (rebuild
  // state from the newest handoff). Neither one starts a new run.
  const cwd4 = hostCwd();
  const fromArtifacts = path.join(cwd4, 'run-20260101-000000');
  fs.mkdirSync(fromArtifacts, { recursive: true });
  fs.writeFileSync(path.join(fromArtifacts, 'plan.md'), '# plan\n', 'utf8');
  writeHandoff(fromArtifacts, 'planner', { certainty: 'sure' }, { summary: 'a plan' });
  const rebuilt = drive('start', { args: fromArtifacts, cwd: cwd4 });
  assert.equal(rebuilt.json.action, 'ask_user', 'the newest handoff is routed on, here into the plan gate');
  assert.equal(rebuilt.json.header, 'Plan review');
  assert.equal(readState(fromArtifacts).mode, 'resume');
  assert.equal(readState(fromArtifacts).current_stage, 'planner');

  const live = startRun(cwd2, 'build a widget');
  const before = fs.readdirSync(workflowDirFor(cwd2)).length;
  const reEmitted = drive('start', { args: live.runDir, cwd: cwd2 });
  assert.equal(reEmitted.json.action, 'invoke_agent');
  assert.equal(reEmitted.json.ts, live.ts, 'the existing run is continued, not replaced');
  assert.equal(fs.readdirSync(workflowDirFor(cwd2)).length, before, 'no second run directory');

  // A path that does not exist → a question, and nothing created.
  const cwd3 = hostCwd();
  const bogus = drive('start', { args: '/no/such/thing.md', cwd: cwd3 });
  assert.equal(bogus.status, 0);
  assert.equal(bogus.json.action, 'ask_user');
  assert.equal(bogus.json.gate, 'mode_ambiguous');
  assert.equal(fs.existsSync(workflowDirFor(cwd3)), false, 'no run directory for an undecided input');

  // Answering with the same start command: Abort stops, Treat as an idea runs.
  const abort = drive('start', { args: '/no/such/thing.md', cwd: cwd3, stdin: 'Abort' });
  assert.equal(abort.json.action, 'abort');
  const idea2 = drive('start', { args: '/no/such/thing.md', cwd: cwd3, stdin: 'Treat as an idea' });
  assert.equal(idea2.json.action, 'invoke_agent');
  assert.match(idea2.json.task_prompt, /idea-first mode/);
}

function p1_no_fatal_protocol() {
  const ALLOWED = ['invoke_agent', 'ask_user', 'wait', 'done'];
  const cases = [];

  // 1-2: awaiting an agent handoff.
  {
    const cwd = hostCwd();
    const started = startRun(cwd, 'build a widget');
    cases.push(['next with no handoff written', drive('next', { run: started.runDir, cwd })]);
    cases.push(['next with an answer where a handoff is due', drive('next', { run: started.runDir, cwd, stdin: 'Approve' })]);

    // 3-6: awaiting a user answer.
    writeHandoff(started.runDir, 'planner', { certainty: 'sure' }, { summary: 'a plan' });
    drive('next', { run: started.runDir, cwd });
    cases.push(['next with no stdin at a gate', drive('next', { run: started.runDir, cwd })]);
    cases.push(['next with empty stdin at a gate', drive('next', { run: started.runDir, cwd, stdin: '' })]);
    cases.push(['next with whitespace-only stdin', drive('next', { run: started.runDir, cwd, stdin: '   \n' })]);

    // 6: an answer a gate cannot honour at all (a cap gate has no free-text branch).
    // P3 renamed the five per-loop cap gates to one `rework_cap` carrying a cause
    // (R-P3-3); the parked cause is what makes the re-emitted question specific.
    patchState(started.runDir, {
      gate: 'rework_cap',
      pending_action: null,
      rework_gate: { cause: 'planner_revise', count: 3, cap: 3, vars: { correction: 'one more thing' } },
    });
    cases.push(['unmatchable answer at a cap gate', drive('next', { run: started.runDir, cwd, stdin: 'banana' })]);

    // 7: an answer given after the run finished.
    patchState(started.runDir, { awaiting: null, gate: null, expected_handoff: null });
    cases.push(['an answer after done', drive('next', { run: started.runDir, cwd, stdin: 'hello?' })]);

    // 8: a handoff with no JSON at all.
    patchState(started.runDir, { awaiting: 'agent_handoff', expected_handoff: 'planner.md', gate: null });
    fs.writeFileSync(path.join(started.runDir, 'planner.md'), '# planner\n\nfront matter only, no payload\n');
    cases.push(['handoff with no JSON anywhere', drive('next', { run: started.runDir, cwd })]);
  }

  // 9-10: mode_ambiguous, then an answer that is neither option.
  {
    const cwd = hostCwd();
    cases.push(['start on a non-existent path', drive('start', { args: 'docs/gone.md', cwd })]);
    cases.push(['a non-answer at mode_ambiguous', drive('start', { args: 'docs/gone.md', cwd, stdin: 'hmm' })]);
  }

  for (const [label, res] of cases) {
    assert.equal(res.status, 0, `${label}: exit 0 required, got ${res.status} — ${res.stdout}${res.stderr}`);
    assert.ok(res.json, `${label}: printed no JSON: ${res.stdout}`);
    assert.notEqual(res.json.action, 'error', `${label}: returned an error action: ${res.json.error}`);
    assert.ok(ALLOWED.includes(res.json.action), `${label}: action "${res.json.action}" is outside ${ALLOWED.join('|')}`);
    assert.equal(res.stdout.trim().split('\n').length, 1, `${label}: must print exactly one JSON line`);
  }
}

const LAND = [
  ['AC-P1-1', 'p1_handoff_bare_form', p1_handoff_bare_form],
  ['AC-P1-2', 'p1_handoff_agent_mismatch', p1_handoff_agent_mismatch],
  ['AC-P1-3', 'p1_handoff_enums', p1_handoff_enums],
  ['AC-P1-4', 'p1_missing_handoff', p1_missing_handoff],
  ['AC-P1-5', 'p1_stale_handoff', p1_stale_handoff],
  ['AC-P1-6', 'p1_double_next', p1_double_next],
  ['AC-P1-7', 'p1_protocol_slip', p1_protocol_slip],
  ['AC-P1-8', 'p1_free_text_gate', p1_free_text_gate],
  ['AC-P1-8', 'p1_negation_never_approves', p1_negation_never_approves],
  ['AC-P1-9', 'p1_ordinal_and_prefix', p1_ordinal_and_prefix],
  ['AC-P1-10', 'p1_stdin_verbatim', p1_stdin_verbatim],
  ['AC-P1-11', 'p1_retry_cap', p1_retry_cap],
  ['AC-P1-12', 'p1_mode_detection_fs', p1_mode_detection_fs],
  ['AC-P1-13', 'p1_state_atomic', p1_state_atomic],
  ['AC-P1-14', 'p1_no_fatal_protocol', p1_no_fatal_protocol],
];

// ---- pending -----------------------------------------------------------------

// [AC id, harness scenario name] — from the AC table of docs/todo/phases/phase-1-never-die.md
const PENDING = [];

for (const [, scenario, fn] of LAND) test(scenario, fn);

for (const [id, scenario] of PENDING) {
  test(scenario, { skip: `${id} pending — phase P1 not complete` }, () => {});
}
