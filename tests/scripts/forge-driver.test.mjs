// Unit tests for scripts/forge-driver.mjs.
//
// The driver module runs main() unconditionally at load time (no
// import.meta.url entry-point guard, no exports — see review-findings.md).
// It must therefore be exercised as a subprocess (node:child_process), never
// imported directly. All assertions go through spawnSync against the real
// CLI, driving state via seeded run directories on disk (temp dirs only).
//
// Run: node --test tests/scripts/test_forge-driver.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handoffPayload, writeStageArtifacts } from './fake-host.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..');
const DRIVER = path.join(ROOT, 'scripts', 'forge-driver.mjs');

// ---- test infrastructure -------------------------------------------------

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-driver-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {
    /* best effort cleanup */
  }
});

// Default prefix is "run-" (not just any temp name): several tests invoke the
// "start" verb against an already-seeded directory to exercise the resume
// path, and doStart's mode detection requires the literal substring "/run-"
// in --args to select resume mode (R2). Tests that don't go through "start"
// (i.e. call "next" directly) are unaffected by the prefix.
function freshDir(prefix = 'run-') {
  return fs.mkdtempSync(path.join(TMP_ROOT, prefix));
}

/** Run the driver as a subprocess. Returns parsed stdout JSON (or null on parse failure). */
function drive(args, opts = {}) {
  const res = spawnSync(process.execPath, [DRIVER, ...args], {
    cwd: opts.cwd || TMP_ROOT,
    encoding: 'utf8',
  });
  let json = null;
  try {
    json = JSON.parse((res.stdout || '').trim());
  } catch {
    /* leave json null; callers assert on raw stdout when this happens */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

function readState(runDir) {
  return JSON.parse(fs.readFileSync(path.join(runDir, '.forge-state.json'), 'utf8'));
}

function writeState(runDir, overrides = {}) {
  const state = {
    ts: '20260723-120000',
    run_dir: runDir,
    created: '2026-07-23T12:00:00.000Z',
    mode: 'idea-first',
    args: 'test task',
    current_stage: 'planner',
    awaiting: 'agent_handoff',
    expected_handoff: 'planner.md',
    escalations: { planner: 0, coder: 0, 'qa-reviewer': 0, 'test-writer': 0 },
    gate: null,
    after_planner: 'gate',
    pending_template: null,
    pending_vars: {},
    history: [],
    ...overrides,
    escalations: { planner: 0, coder: 0, 'qa-reviewer': 0, 'test-writer': 0, ...(overrides.escalations || {}) },
  };
  fs.writeFileSync(path.join(runDir, '.forge-state.json'), JSON.stringify(state, null, 2) + '\n', 'utf8');
  return state;
}

/**
 * Writes `<runDir>/<stage>.md` with a fenced ```json block plus optional
 * `## heading` sections, and the stage's other contract artifacts (plan file,
 * review findings, docs audit) in a conforming shape.
 *
 * The artifacts come along because P2 checks them: a test about gate wording that
 * left `plan.md` out would be a test about a missing plan file. Pass
 * `{ artifacts: false }` (or write a defective artifact afterwards) when the
 * artifact itself is the case under test.
 */
function writeHandoff(runDir, stage, frontMatter, sections = {}, { artifacts = true } = {}) {
  // Fixtures carry only what each test is about; the rest of the contract-
  // required fields come from handoffPayload so that P1's schema validation
  // rejects the thing under test and nothing else. `certainty` is never filled.
  if (artifacts) writeStageArtifacts(runDir, stage);
  const fm = '```json\n' + JSON.stringify(handoffPayload(stage, frontMatter || {}), null, 2) + '\n```';
  let body = fm + '\n\n---\n\n';
  const all = {
    state: '- files-touched: src/fixture.mjs\n- tests: not-run\n- open-issues: none',
    ...(stage === 'planner' ? { did: '- performed the stage\n- researcher: how is this built? → contract.mjs, machine.mjs, run.mjs' } : {}),
    ...sections,
  };
  for (const [heading, text] of Object.entries(all)) {
    body += `## ${heading}\n${text}\n\n`;
  }
  fs.writeFileSync(path.join(runDir, `${stage}.md`), body, 'utf8');
}

function writeMalformedHandoff(runDir, stage, { noFence = false, badJson = false } = {}) {
  let body;
  if (noFence) {
    body = '# handoff\n\nno json block here at all.\n';
  } else if (badJson) {
    body = '```json\n{ this is not valid json,,, }\n```\n';
  } else {
    body = '```json\n{}\n```\n';
  }
  fs.writeFileSync(path.join(runDir, `${stage}.md`), body, 'utf8');
}

function assertNoRawPlaceholders(text, allowed = []) {
  const found = [...text.matchAll(/\{[a-zA-Z0-9_-]+\}/g)].map((m) => m[0]).filter((t) => !allowed.includes(t));
  assert.deepEqual(found, [], `unexpected leftover placeholders in rendered text: ${found.join(', ')}\n---\n${text}`);
}

// ===========================================================================
// CLI / argv boundary
// ===========================================================================

test('unknown verb -> error action, exit 1', () => {
  const r = drive(['bogus']);
  assert.equal(r.status, 1);
  assert.equal(r.json.action, 'error');
  assert.match(r.json.error, /unknown verb "bogus"/);
});

test('start without --args -> error action', () => {
  const r = drive(['start']);
  assert.equal(r.status, 1);
  assert.equal(r.json.action, 'error');
  assert.match(r.json.error, /start requires --args/);
});

test('next without --run -> error action', () => {
  const r = drive(['next']);
  assert.equal(r.status, 1);
  assert.equal(r.json.action, 'error');
  assert.match(r.json.error, /next requires --run/);
});

test('next --run pointing at a dir with no state file -> error action', () => {
  const runDir = freshDir();
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.status, 1);
  assert.equal(r.json.action, 'error');
  assert.match(r.json.error, /no state file found/);
});

// Deleted: four tests that pinned gate slips as fatal — "explicit empty string
// still counts as provided", "bare --user-response flag ... graceful error",
// "--user-response omitted -> error", "unrecognized response ... error listing
// valid options". R-P1-5 and R-P1-7 (AC-P1-5, AC-P1-8) make every one of those
// a re-emit instead of an `error`, which is the difference between a nightly run
// finishing and a nightly run dying on a malformed answer. The replacement keeps
// the CLI-level coverage the four existed to provide.
test('a slip at an open gate never dies: missing, empty, bare-flag and unmatchable answers all re-emit the gate', () => {
  const slips = [
    [],
    ['--user-response', ''],
    ['--user-response'],
    ['--user-response', '   '],
  ];
  for (const slip of slips) {
    const runDir = freshDir();
    writeState(runDir, {
      current_stage: 'coder',
      awaiting: 'user_response',
      gate: 'coder_unsure',
      expected_handoff: null,
    });
    const r = drive(['next', ...slip, '--run', runDir]);
    assert.equal(r.status, 0, `slip ${JSON.stringify(slip)} must exit 0, got: ${r.stdout}`);
    assert.equal(r.json.action, 'ask_user', `slip ${JSON.stringify(slip)} must re-emit, got: ${r.stdout}`);
    assert.deepEqual(r.json.options, ['Go back to planner', 'Proceed anyway', 'Clarify']);
    assert.ok(r.json.note, `a re-emitted gate says why (${JSON.stringify(slip)})`);
  }

  // Free text is not a slip: R-P1-7 sends it down the gate's rework branch and
  // says so in `interpretation`.
  const typed = freshDir();
  writeState(typed, { current_stage: 'coder', awaiting: 'user_response', gate: 'coder_unsure', expected_handoff: null });
  const r2 = drive(['next', '--user-response', 'Do a barrel roll', '--run', typed]);
  assert.equal(r2.status, 0);
  assert.equal(r2.json.action, 'invoke_agent');
  assert.match(r2.json.task_prompt, /Do a barrel roll/);
  assert.match(r2.json.interpretation, /Clarify/);
});

test('unknown gate recorded in state (doNext path) -> error "unknown gate ... in state"', () => {
  const runDir = freshDir();
  writeState(runDir, {
    current_stage: 'coder',
    awaiting: 'user_response',
    gate: 'not_a_real_gate',
    expected_handoff: null,
  });
  const r = drive(['next', '--run', runDir, '--user-response', 'Approve']);
  assert.equal(r.status, 1);
  assert.match(r.json.error, /unknown gate "not_a_real_gate" in state/);
});

// ===========================================================================
// Mode detection (doStart)
// ===========================================================================

test('idea-first mode: plain task text, no run dir, no leading slash, no .md suffix', () => {
  const cwd = freshDir();
  const r = drive(['start', '--args', 'add a login page'], { cwd });
  assert.equal(r.status, 0);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'planner');
  assert.match(r.json.task_prompt, /idea-first mode/);
  assert.match(r.json.task_prompt, /add a login page/);
  // {workflow-dir} is a bootstrap-time placeholder (search-replaced at install,
  // not by the driver) baked directly into WORKFLOW_DIR; it's expected to
  // survive un-rendered here since we're running pre-bootstrap.
  assertNoRawPlaceholders(r.json.task_prompt, ['{workflow-dir}']);

  const runDir = path.join(cwd, '{workflow-dir}', `run-${r.json.ts}`);
  const state = readState(runDir);
  assert.equal(state.mode, 'idea-first');
  assert.equal(state.current_stage, 'planner');
  assert.equal(state.expected_handoff, 'planner.md');
  assert.equal(state.awaiting, 'agent_handoff');
  assert.deepEqual(state.escalations, { planner: 0, coder: 0, 'qa-reviewer': 0, 'test-writer': 0 });
});

// R-P1-9 (AC-P1-12) replaced three string-heuristic mode tests — ".md suffix",
// "leading separator", "/run- substring wins" — with filesystem checks. A path
// that does not exist is no longer doc-first: it is a question. The three
// replacements create what they name.
test('doc-first mode: a .md file that exists, named by relative path', () => {
  const cwd = freshDir();
  fs.mkdirSync(path.join(cwd, 'docs/todo'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'docs/todo/some-plan.md'), '# plan\n', 'utf8');
  const r = drive(['start', '--args', 'docs/todo/some-plan.md'], { cwd });
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'planner');
  assert.match(r.json.task_prompt, /doc-first mode/);
  const runDir = path.join(cwd, '{workflow-dir}', `run-${r.json.ts}`);
  assert.equal(readState(runDir).mode, 'doc-first');
});

test('a non-existent path opens mode_ambiguous instead of inventing a doc-first run', () => {
  const cwd = freshDir();
  const r = drive(['start', '--args', '/abs/path/to/notes'], { cwd });
  assert.equal(r.status, 0);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.gate, 'mode_ambiguous');
  assert.deepEqual(r.json.options, ['Treat as an idea', 'Abort']);
  // The whole point: nothing was created to be wrong.
  assert.equal(fs.existsSync(path.join(cwd, '{workflow-dir}')), false, 'mode_ambiguous creates no run directory');
});

test('doc-first mode: an existing .md named by absolute path', () => {
  const cwd = freshDir();
  const spec = path.join(cwd, 'notes.md');
  fs.writeFileSync(spec, '# notes\n', 'utf8');
  const r = drive(['start', '--args', spec], { cwd });
  assert.equal(r.json.action, 'invoke_agent');
  assert.match(r.json.task_prompt, /doc-first mode/);
});

test('mode ordering: an existing directory wins as resume even when its name ends in .md', () => {
  const cwd = freshDir();
  const runDirLike = path.join(cwd, 'somewhere', 'run-20260101-120000.md');
  fs.mkdirSync(runDirLike, { recursive: true });
  const r = drive(['start', '--args', runDirLike], { cwd });
  assert.equal(r.json.action, 'abort');
  assert.match(r.json.reason, /no completed steps found/);
  // Resume, not doc-first: the directory check runs before the extension check,
  // and an empty directory has no artifacts to route on.
  assert.ok(r.json.reason.includes(runDirLike));
  assert.equal(fs.existsSync(path.join(cwd, '{workflow-dir}')), false);
});

// ===========================================================================
// Escalation-cap arithmetic & shared budget
// ===========================================================================

test('coder_unsure Clarify loop: 3rd re-entry (not 4th) surfaces coder_clarify_cap', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'Unsure about retry logic.' });

  let r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Coder uncertain');

  for (let i = 1; i <= 2; i++) {
    r = drive(['next', '--run', runDir, '--user-response', `Clarify: round ${i}`]);
    assert.equal(r.json.action, 'invoke_agent');
    assert.equal(r.json.agent, 'coder');
    assert.equal(readState(runDir).escalations.coder, i);
    writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, { 'why-handover': `Still unsure, round ${i}.` });
    r = drive(['next', '--run', runDir]);
    assert.equal(r.json.action, 'ask_user');
    assert.equal(r.json.header, 'Coder uncertain');
  }

  r = drive(['next', '--run', runDir, '--user-response', 'Clarify: round 3']);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Clarify limit reached');
  assert.equal(readState(runDir).escalations.coder, 3);

  r = drive(['next', '--run', runDir, '--user-response', 'Proceed anyway']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'qa-reviewer', 'coder_clarify_cap proceeds to qa-reviewer, not test-writer');
});

test('shared escalations.coder budget: one Clarify bounce + two Fix bounces exhaust the cap at review_approval (coder_fix_cap, not coder_clarify_cap)', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'unsure #1' });

  drive(['next', '--run', runDir]); // -> coder_unsure ask_user
  let r = drive(['next', '--run', runDir, '--user-response', 'Clarify: fix a']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(readState(runDir).escalations.coder, 1);

  // Coder resolves the clarification, now certain -> qa-reviewer.
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'sure' }, {});
  r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'qa-reviewer');

  // qa-reviewer flags an unsure/high-risk concern -> review_approval gate.
  writeHandoff(runDir, 'qa-reviewer', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'risk #1' });
  r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Review approval');

  r = drive(['next', '--run', runDir, '--user-response', 'Fix: address findings 1']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder');
  assert.equal(readState(runDir).escalations.coder, 2);

  // Coder applies the fix and is certain again -> qa-reviewer -> unsure again -> review_approval.
  // The narrative differs from the first certain handoff on purpose: identical
  // bytes would be the artifact the previous round already consumed (R-P1-4).
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'sure' }, { 'why-handover': 'fix #1 applied' });
  r = drive(['next', '--run', runDir]);
  assert.equal(r.json.agent, 'qa-reviewer');
  writeHandoff(runDir, 'qa-reviewer', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'risk #2' });
  r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Review approval');

  r = drive(['next', '--run', runDir, '--user-response', 'Fix: address findings 2']);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Fix limit reached', 'cap gate matches the triggering context (review_approval -> coder_fix_cap)');
  assert.equal(readState(runDir).escalations.coder, 3);
});

// ===========================================================================
// Stage machine: planner
// ===========================================================================

test('processAfterPlanner: certainty sure -> plan_approval ask_user, no Note suffix', () => {
  const runDir = freshDir();
  writeState(runDir);
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'sure' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Plan review');
  assert.equal(r.json.question, 'Plan ready for review — how would you like to proceed?');
  assert.equal(r.json.follow_up, 'What corrections should the planner make?');
  assert.deepEqual(r.json.options, ['Approve', 'Revise', 'Abort']);
  // P2: no contract findings, but the plan's open questions still reach the human,
  // and the gate points at the plan file rather than pasting it in.
  assert.deepEqual(r.json.digest, ['open question: [VERIFY] the fixture stays aligned with the contract']);
  assert.equal(r.json.present_first.path, path.join(runDir, 'plan.md'));
});

test('processAfterPlanner: certainty unsure -> plan_approval naming the concern, no enum names shown', () => {
  const runDir = freshDir();
  writeState(runDir);
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'Ambiguous requirement about auth scope.' });
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(
    r.json.question,
    'The planner is not fully confident: Ambiguous requirement about auth scope. How would you like to proceed?'
  );
  assert.doesNotMatch(r.json.question, /certainty|unsure/);
});

test('plan_approval Approve -> invoke coder-implement, run_dir/args rendered, no leftover placeholders', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'planner', awaiting: 'user_response', gate: 'plan_approval', expected_handoff: null });
  const r = drive(['next', '--run', runDir, '--user-response', 'Approve']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder');
  assert.match(r.json.task_prompt, /Implement the plan/);
  assert.ok(r.json.task_prompt.includes(runDir));
  assertNoRawPlaceholders(r.json.task_prompt);
});

test('plan_approval Revise -> bumps planner escalations, injects {correction}, returns to plan_approval gate on next planner completion (not skip)', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'planner', awaiting: 'user_response', gate: 'plan_approval', expected_handoff: null });
  const r = drive(['next', '--run', runDir, '--user-response', 'Revise: use OAuth instead of sessions']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'planner');
  assert.match(r.json.task_prompt, /use OAuth instead of sessions/);
  assertNoRawPlaceholders(r.json.task_prompt);
  assert.equal(readState(runDir).escalations.planner, 1);
  assert.equal(readState(runDir).after_planner, 'gate');

  // Planner revises and hands off again -> re-approval gate (contrast with the
  // after_planner=='coder' skip-gate path tested below).
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'sure' }, {});
  const r2 = drive(['next', '--run', runDir]);
  assert.equal(r2.json.action, 'ask_user');
  assert.equal(r2.json.header, 'Plan review');
});

test('Revise with empty follow-up text renders {correction} as empty string, not the literal string "undefined"', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'planner', awaiting: 'user_response', gate: 'plan_approval', expected_handoff: null });
  const r = drive(['next', '--run', runDir, '--user-response', 'Revise']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.match(r.json.task_prompt, /Correction: ``\./);
  assert.doesNotMatch(r.json.task_prompt, /undefined/);
});

test('plan_approval Revise x3 -> plan_revise_cap ask_user on the 3rd re-entry (not 4th)', () => {
  const runDir = freshDir();
  writeState(runDir, {
    current_stage: 'planner',
    awaiting: 'user_response',
    gate: 'plan_approval',
    expected_handoff: null,
    escalations: { planner: 2 },
  });
  const r = drive(['next', '--run', runDir, '--user-response', 'Revise: one more time']);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Plan revision limit reached');
  assert.equal(r.json.question, 'The plan revision limit (3) has been reached. How would you like to proceed?');
  assert.equal(readState(runDir).escalations.planner, 3);

  const r2 = drive(['next', '--run', runDir, '--user-response', 'Proceed anyway']);
  assert.equal(r2.json.action, 'invoke_agent');
  assert.equal(r2.json.agent, 'coder');
});

test('plan_approval Abort -> abort action', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'planner', awaiting: 'user_response', gate: 'plan_approval', expected_handoff: null });
  const r = drive(['next', '--run', runDir, '--user-response', 'Abort']);
  assert.deepEqual(r.json, { action: 'abort', reason: 'pipeline aborted at plan approval.' });
});

test('after_planner=="coder" (return from planner-escalation): skips the plan_approval gate, goes straight to coder', () => {
  const runDir = freshDir();
  writeState(runDir, {
    current_stage: 'planner',
    awaiting: 'agent_handoff',
    expected_handoff: 'planner.md',
    after_planner: 'coder',
  });
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'irrelevant on this leg' });
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder');
  assert.equal(readState(runDir).after_planner, 'gate', 'reset after the skip so a future normal completion re-gates');
});

// ===========================================================================
// Stage machine: coder
// ===========================================================================

test('processAfterCoder: escalate to planner -> bumps planner escalations, injects handoff.escalate_reason verbatim', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'escalate', escalate_to: 'planner', escalate_reason: 'plan omits rate limiting', certainty: 'sure' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'planner');
  assert.match(r.json.task_prompt, /plan omits rate limiting/);
  assert.equal(readState(runDir).escalations.planner, 1);
  assert.equal(readState(runDir).after_planner, 'coder');
});

test('processAfterCoder: escalate-to-planner cap reached -> ask_user with dynamic count+reason text (distinct from the gate-handler generic path)', () => {
  const runDir = freshDir();
  writeState(runDir, {
    current_stage: 'coder',
    awaiting: 'agent_handoff',
    expected_handoff: 'coder.md',
    escalations: { planner: 2 },
  });
  writeHandoff(runDir, 'coder', { status: 'escalate', escalate_to: 'planner', escalate_reason: 'still missing auth spec', certainty: 'sure' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Escalation limit reached');
  assert.equal(
    r.json.question,
    'The coder has escalated to the planner 3 times over: still missing auth spec. How would you like to proceed?'
  );
  assert.equal(readState(runDir).escalations.planner, 3);
});

test('processAfterCoder: certainty missing entirely is treated as not-sure -> coder_unsure ask_user', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done' }, { 'why-handover': 'forgot to set certainty' });
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Coder uncertain');
});

test('processAfterCoder: certainty unsure (not escalating) -> coder_unsure with narrative-derived concern', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'Unsure whether retry logic handles the edge case.' });
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(
    r.json.question,
    'The coder finished without full certainty: Unsure whether retry logic handles the edge case. How would you like to proceed?'
  );
  assert.equal(r.json.follow_up, 'What clarification should the coder receive?');
});

test('processAfterCoder: certainty sure, no escalation -> invoke qa-reviewer', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'sure' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'qa-reviewer');
});

test('coder_unsure "Go back to planner" derives escalate_reason from coder narrative (via deriveConcernFromHandoff), distinct from processAfterCoder\'s direct JSON field use', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'user_response', gate: 'coder_unsure', expected_handoff: null });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'Narrative-derived reason for going back to planner.' });
  const r = drive(['next', '--run', runDir, '--user-response', 'Go back to planner']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'planner');
  assert.match(r.json.task_prompt, /Narrative-derived reason for going back to planner\./);
  assert.equal(readState(runDir).after_planner, 'coder');
});

test('coder_unsure "Proceed anyway" -> invoke qa-reviewer', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'user_response', gate: 'coder_unsure', expected_handoff: null });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'x' });
  const r = drive(['next', '--run', runDir, '--user-response', 'Proceed anyway']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'qa-reviewer');
});

test('coder_unsure "Go back to planner" cap reached (3rd) -> generic planner_escalation_cap text (gate-handler path, not the dynamic count+reason variant)', () => {
  const runDir = freshDir();
  writeState(runDir, {
    current_stage: 'coder',
    awaiting: 'user_response',
    gate: 'coder_unsure',
    expected_handoff: null,
    escalations: { planner: 2 },
  });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'x' });
  const r = drive(['next', '--run', runDir, '--user-response', 'Go back to planner']);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Escalation limit reached');
  assert.equal(r.json.question, 'The planner escalation limit (3) has been reached. How would you like to proceed?');
});

// ===========================================================================
// Stage machine: qa-reviewer
// ===========================================================================

test('processAfterQaReviewer: escalate to coder -> invoke coder-fix-review', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'qa-reviewer', awaiting: 'agent_handoff', expected_handoff: 'qa-reviewer.md' });
  writeHandoff(runDir, 'qa-reviewer', { status: 'escalate', escalate_to: 'coder', escalate_reason: 'security issue found', certainty: 'sure' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder');
  assert.match(r.json.task_prompt, /qa-reviewer found issues/);
  assert.equal(readState(runDir).escalations.coder, 1);
});

test('processAfterQaReviewer: escalate-to-coder cap reached -> dynamic count+reason ask_user (coder_fix_cap)', () => {
  const runDir = freshDir();
  writeState(runDir, {
    current_stage: 'qa-reviewer',
    awaiting: 'agent_handoff',
    expected_handoff: 'qa-reviewer.md',
    escalations: { coder: 2 },
  });
  writeHandoff(runDir, 'qa-reviewer', { status: 'escalate', escalate_to: 'coder', escalate_reason: 'still broken', certainty: 'sure' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Fix limit reached');
  assert.equal(r.json.question, 'The qa-reviewer has sent this back to the coder 3 times over: still broken. How would you like to proceed?');
});

test('processAfterQaReviewer: certainty sure -> review_approval carrying the findings verdict', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'qa-reviewer', awaiting: 'agent_handoff', expected_handoff: 'qa-reviewer.md' });
  writeHandoff(runDir, 'qa-reviewer', { status: 'done', certainty: 'sure' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.question, 'The review is in (clean). How would you like to proceed?');
  assert.deepEqual(r.json.digest, ['review verdict: clean']);
});

test('processAfterQaReviewer: certainty unsure -> review_approval naming the reviewer concern', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'qa-reviewer', awaiting: 'agent_handoff', expected_handoff: 'qa-reviewer.md' });
  writeHandoff(runDir, 'qa-reviewer', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'unclear blast radius of change X' });
  const r = drive(['next', '--run', runDir]);
  assert.equal(
    r.json.question,
    'The review is in (clean) but the reviewer is not fully confident: unclear blast radius of change X. How would you like to proceed?'
  );
});

test('review_approval Approve -> invoke test-writer', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'qa-reviewer', awaiting: 'user_response', gate: 'review_approval', expected_handoff: null });
  const r = drive(['next', '--run', runDir, '--user-response', 'Approve']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'test-writer');
});

test('review_approval Abort -> abort action', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'qa-reviewer', awaiting: 'user_response', gate: 'review_approval', expected_handoff: null });
  const r = drive(['next', '--run', runDir, '--user-response', 'Abort']);
  assert.deepEqual(r.json, { action: 'abort', reason: 'pipeline aborted at review approval.' });
});

// ===========================================================================
// Stage machine: test-writer / docs-writer
// ===========================================================================

test('processAfterTestWriter: status escalate -> invoke coder-fix-testbug using handoff.escalate_reason', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'test-writer', awaiting: 'agent_handoff', expected_handoff: 'test-writer.md' });
  writeHandoff(runDir, 'test-writer', { status: 'escalate', escalate_reason: 'off-by-one in pagination', certainty: 'sure', test_result: 'fail' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder');
  assert.match(r.json.task_prompt, /off-by-one in pagination/);
  assert.match(r.json.task_prompt, /Do not modify test files/);
});

test('processAfterTestWriter: test_result fail without escalate_reason field falls back to narrative-derived concern', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'test-writer', awaiting: 'agent_handoff', expected_handoff: 'test-writer.md' });
  writeHandoff(runDir, 'test-writer', { status: 'done', certainty: 'sure', test_result: 'fail' }, { 'why-handover': 'assertion mismatch on line 42' });
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.match(r.json.task_prompt, /assertion mismatch on line 42/);
});

test('processAfterTestWriter: cap reached -> dynamic count-only text (no reason interpolated, unlike the other two cap gates)', () => {
  const runDir = freshDir();
  writeState(runDir, {
    current_stage: 'test-writer',
    awaiting: 'agent_handoff',
    expected_handoff: 'test-writer.md',
    escalations: { coder: 2 },
  });
  writeHandoff(runDir, 'test-writer', { status: 'escalate', escalate_reason: 'still broken', certainty: 'sure', test_result: 'fail' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Fix limit reached');
  assert.equal(r.json.question, 'The test-writer has sent this back to the coder 3 times. How would you like to proceed?');
});

test('processAfterTestWriter: certainty unsure (pass, no escalate) -> testwriter_unsure', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'test-writer', awaiting: 'agent_handoff', expected_handoff: 'test-writer.md' });
  writeHandoff(runDir, 'test-writer', { status: 'done', certainty: 'unsure', test_result: 'pass' }, { 'why-handover': 'coverage feels thin' });
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(
    r.json.question,
    'The test-writer finished without full certainty: coverage feels thin. How would you like to proceed?'
  );
});

test('processAfterTestWriter: certainty sure, test_result pass -> invoke docs-writer', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'test-writer', awaiting: 'agent_handoff', expected_handoff: 'test-writer.md' });
  writeHandoff(runDir, 'test-writer', { status: 'done', certainty: 'sure', test_result: 'pass' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'docs-writer');
  assert.match(r.json.task_prompt, /\{docs-dir\}\/changes/, 'changelog path is bootstrap-resolved via {docs-dir}/changes, not a driver var');
  assert.doesNotMatch(r.json.task_prompt, /\{changelog-dir\}/, 'the removed {changelog-dir} placeholder must not reappear');
});

test('testwriter_unsure "Fix issue" always derives escalate_reason from narrative (not from a JSON field)', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'test-writer', awaiting: 'user_response', gate: 'testwriter_unsure', expected_handoff: null });
  writeHandoff(runDir, 'test-writer', { status: 'done', certainty: 'unsure', test_result: 'pass' }, { 'why-handover': 'flaky assertion under load' });
  const r = drive(['next', '--run', runDir, '--user-response', 'Fix issue']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder');
  assert.match(r.json.task_prompt, /flaky assertion under load/);
});

test('testwriter_unsure "Proceed anyway" -> invoke docs-writer', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'test-writer', awaiting: 'user_response', gate: 'testwriter_unsure', expected_handoff: null });
  const r = drive(['next', '--run', runDir, '--user-response', 'Proceed anyway']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'docs-writer');
});

test('testwriter_unsure Abort -> abort action', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'test-writer', awaiting: 'user_response', gate: 'testwriter_unsure', expected_handoff: null });
  const r = drive(['next', '--run', runDir, '--user-response', 'Abort']);
  assert.deepEqual(r.json, { action: 'abort', reason: 'pipeline aborted at test review.' });
});

test('docs-writer handoff -> done with a composed summary (files, test result, changelog, log listing)', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'docs-writer', awaiting: 'agent_handoff', expected_handoff: 'docs-writer.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'sure', files_touched: ['src/a.js', 'src/b.js'] }, {});
  writeHandoff(runDir, 'test-writer', { status: 'done', certainty: 'sure', test_result: 'pass', test_files: ['tests/a.test.js'] }, {});
  writeHandoff(runDir, 'docs-writer', { status: 'done', certainty: 'sure', changelog: 'docs/CHANGELOG.md' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'done');
  assert.match(r.json.summary, /src\/a\.js/);
  assert.match(r.json.summary, /tests\/a\.test\.js/);
  assert.match(r.json.summary, /test result: pass/);
  assert.match(r.json.summary, /changelog: docs\/CHANGELOG\.md/);
  assert.match(r.json.summary, /coder\.md/);
  assert.match(r.json.summary, /test-writer\.md/);
});

test('docs-writer handoff with no upstream handoffs present -> graceful defaults, no crash', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'docs-writer', awaiting: 'agent_handoff', expected_handoff: 'docs-writer.md' });
  writeHandoff(runDir, 'docs-writer', { status: 'done', certainty: 'sure' }, {});
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.json.action, 'done');
  assert.match(r.json.summary, /test result: unknown/);
});

// ===========================================================================
// Malformed / missing handoffs (doNext agent_handoff path)
// ===========================================================================

// Deleted: "expected handoff file missing -> error action". R-P1-4 (AC-P1-4)
// replaces it: an absent handoff re-invokes the stage with a correction instead
// of ending the run. Covered by p1_handoff_absent_recovers.
test('expected handoff file missing -> re-invoke the same stage, exit 0, no error action', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.status, 0);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder');
  assert.match(r.json.task_prompt, /Correction required/);
  assert.match(r.json.task_prompt, /was not written/);
});

// Deleted: "expected handoff file has no fenced json block -> error action".
// It pinned F17 — a handoff with no fenced block was fatal. Replaced by
// p1_handoff_bare_form (AC-P1-1), which asserts that exact shape parses.

// Deleted: "unparsable json in the fenced block -> error action". AC-P1-3 makes
// an unparsable handoff a defect reported to the agent, not a fatal error.
// Covered by p1_handoff_unparsable_reports_defect.
test('expected handoff file has unparsable json -> defect back to the same agent, exit 0', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeMalformedHandoff(runDir, 'coder', { badJson: true });
  const r = drive(['next', '--run', runDir]);
  assert.equal(r.status, 0);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder');
  assert.match(r.json.task_prompt, /not valid JSON/);
});

// ===========================================================================
// Resume: state present
// ===========================================================================

test('resume with awaiting=="agent_handoff" and the handoff already present delegates to the normal doNext routing', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'sure' }, {});
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'qa-reviewer');
});

test('resume with awaiting=="agent_handoff" and the handoff still missing re-renders the identical pending task_prompt', () => {
  const runDir = freshDir();
  // Seed state as if a coder-clarify invocation had just been issued but interrupted
  // before the coder wrote its handoff.
  writeState(runDir, {
    current_stage: 'coder',
    awaiting: 'agent_handoff',
    expected_handoff: 'coder.md',
    pending_template: 'coder-clarify.md',
    pending_vars: { clarification: 'please double-check the retry path' },
  });
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'coder');
  assert.match(r.json.task_prompt, /please double-check the retry path/);
  assertNoRawPlaceholders(r.json.task_prompt);
});

test('resume with an unexpected state.awaiting value -> error action', () => {
  const runDir = freshDir();
  writeState(runDir, { awaiting: 'something_bogus' });
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.status, 1);
  assert.equal(r.json.action, 'error');
  assert.match(r.json.error, /unexpected awaiting value/);
});

// ---- Resume: awaiting=="user_response" — the fix under test -------------

test('resume parity: plan_approval, certainty sure -> resumed question byte-for-byte equals the live question', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'planner', awaiting: 'agent_handoff', expected_handoff: 'planner.md' });
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'sure' }, {});
  const live = drive(['next', '--run', runDir]);
  assert.equal(live.json.action, 'ask_user');

  const resumed = drive(['start', '--args', runDir]);
  assert.equal(resumed.json.action, 'ask_user');
  assert.equal(resumed.json.question, live.json.question);
  assert.equal(resumed.json.question, 'Plan ready for review — how would you like to proceed?');
  // P2: parity covers the whole view, not just the question line.
  assert.deepEqual(resumed.json.digest, live.json.digest);
  assert.deepEqual(resumed.json.present_first, live.json.present_first);
});

test('resume parity: plan_approval, certainty unsure -> resumed question byte-for-byte equals the live question (concern included)', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'planner', awaiting: 'agent_handoff', expected_handoff: 'planner.md' });
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'Scope of the auth change is ambiguous.' });
  const live = drive(['next', '--run', runDir]);
  const resumed = drive(['start', '--args', runDir]);
  assert.equal(resumed.json.question, live.json.question);
  assert.match(resumed.json.question, /not fully confident: Scope of the auth change is ambiguous\./);
});

test('resume parity: coder_unsure -> resumed question byte-for-byte equals the live question (always includes concern, no certainty gating)', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'dont-know' }, { 'why-handover': 'Not sure the cache invalidation is correct.' });
  const live = drive(['next', '--run', runDir]);
  const resumed = drive(['start', '--args', runDir]);
  assert.equal(resumed.json.question, live.json.question);
  assert.equal(
    resumed.json.question,
    'The coder finished without full certainty: Not sure the cache invalidation is correct. How would you like to proceed?'
  );
});

test('resume parity: review_approval, certainty sure -> verdict line, matches live', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'qa-reviewer', awaiting: 'agent_handoff', expected_handoff: 'qa-reviewer.md' });
  writeHandoff(runDir, 'qa-reviewer', { status: 'done', certainty: 'sure' }, {});
  const live = drive(['next', '--run', runDir]);
  const resumed = drive(['start', '--args', runDir]);
  assert.equal(resumed.json.question, live.json.question);
  assert.equal(resumed.json.question, 'The review is in (clean). How would you like to proceed?');
});

test('resume parity: review_approval, certainty unsure -> matches live, reviewer concern wording', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'qa-reviewer', awaiting: 'agent_handoff', expected_handoff: 'qa-reviewer.md' });
  writeHandoff(runDir, 'qa-reviewer', { status: 'done', certainty: 'unsure' }, { 'why-handover': 'Auth bypass risk not fully ruled out.' });
  const live = drive(['next', '--run', runDir]);
  const resumed = drive(['start', '--args', runDir]);
  assert.equal(resumed.json.question, live.json.question);
  assert.match(resumed.json.question, /not fully confident: Auth bypass risk not fully ruled out\./);
});

test('resume parity: testwriter_unsure -> matches live', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'test-writer', awaiting: 'agent_handoff', expected_handoff: 'test-writer.md' });
  writeHandoff(runDir, 'test-writer', { status: 'done', certainty: 'unsure', test_result: 'pass' }, { 'why-handover': 'Coverage of the retry branch is thin.' });
  const live = drive(['next', '--run', runDir]);
  const resumed = drive(['start', '--args', runDir]);
  assert.equal(resumed.json.question, live.json.question);
  assert.match(resumed.json.question, /Coverage of the retry branch is thin\./);
});

test('concern derivation precedence on a resumed coder_unsure question: why-handover present wins', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(
    runDir,
    'coder',
    { status: 'done', certainty: 'unsure' },
    { state: '- tests: not-run\n- open-issues: some other issue text', 'why-handover': 'The why-handover text wins.' }
  );
  drive(['next', '--run', runDir]);
  const resumed = drive(['start', '--args', runDir]);
  assert.match(resumed.json.question, /The why-handover text wins\./);
  assert.doesNotMatch(resumed.json.question, /some other issue text/);
});

test('concern derivation precedence on a resumed coder_unsure question: falls back to open-issues when why-handover is absent', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, { state: '- tests: not-run\n- open-issues: retry count is hardcoded' });
  drive(['next', '--run', runDir]);
  const resumed = drive(['start', '--args', runDir]);
  assert.match(resumed.json.question, /retry count is hardcoded/);
});

test('concern derivation: nothing to quote is left out of the question, not spelled out', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, {});
  drive(['next', '--run', runDir]);
  const resumed = drive(['start', '--args', runDir]);
  assert.equal(resumed.json.question, 'The coder finished without full certainty. How would you like to proceed?');
  assert.doesNotMatch(resumed.json.question, /no further detail/);
});

test('concern derivation: open-issues literally "none" does not count as a concern', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'agent_handoff', expected_handoff: 'coder.md' });
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'unsure' }, { state: '- tests: not-run\n- open-issues: None' });
  drive(['next', '--run', runDir]);
  const resumed = drive(['start', '--args', runDir]);
  assert.doesNotMatch(resumed.json.question, /none|no further detail/i);
});

test('resume: missing handoff file at resume time falls back to the gate\'s generic question (no crash)', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'user_response', gate: 'coder_unsure', expected_handoff: null });
  // Note: coder.md deliberately not written — simulates it having been removed/never written.
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.question, 'The coder finished without full certainty. How would you like to proceed?');
});

test('resume: malformed handoff json at resume time falls back to the gate\'s generic question (no crash)', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'user_response', gate: 'coder_unsure', expected_handoff: null });
  writeMalformedHandoff(runDir, 'coder', { badJson: true });
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.question, 'The coder finished without full certainty. How would you like to proceed?');
});

for (const gate of ['plan_revise_cap', 'planner_escalation_cap', 'coder_clarify_cap', 'coder_fix_cap', 'testwriter_cap']) {
  test(`resume: cap gate "${gate}" always renders its generic question (no handoff-narrative reconstruction attempted)`, () => {
    const runDir = freshDir();
    writeState(runDir, { current_stage: 'coder', awaiting: 'user_response', gate, expected_handoff: null });
    const r = drive(['start', '--args', runDir]);
    assert.equal(r.json.action, 'ask_user');
    assert.match(r.json.question, /has (been reached|the .* limit \(3\) has been reached)|limit \(3\) has been reached/);
  });
}

test('resume: cap gate with a dynamic reason — resumed question matches live (P2 closes the gap)', () => {
  const runDir = freshDir();
  writeState(runDir, {
    current_stage: 'coder',
    awaiting: 'agent_handoff',
    expected_handoff: 'coder.md',
    escalations: { planner: 2 },
  });
  writeHandoff(runDir, 'coder', { status: 'escalate', escalate_to: 'planner', escalate_reason: 'dynamic reason text', certainty: 'sure' }, {});
  const live = drive(['next', '--run', runDir]);
  assert.match(live.json.question, /dynamic reason text/);

  const resumed = drive(['start', '--args', runDir]);
  assert.equal(resumed.json.action, 'ask_user');
  assert.equal(resumed.json.question, live.json.question, 'the stored view is re-presented, so the reason the human already read survives');
  assert.match(resumed.json.question, /dynamic reason text/);
});

test('resume: unknown/null gate with awaiting=="user_response" -> error action, exit 1', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'coder', awaiting: 'user_response', gate: 'totally_unknown_gate', expected_handoff: null });
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.status, 1);
  assert.equal(r.json.action, 'error');
  assert.match(r.json.error, /unknown gate "totally_unknown_gate"/);
});

// ===========================================================================
// Resume: state absent (scan-and-reconstruct)
// ===========================================================================

test('resume with no state file: scans most-advanced-first and picks test-writer.md over everything else present', () => {
  const runDir = freshDir();
  fs.mkdirSync(runDir, { recursive: true });
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'sure' }, {});
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'sure' }, {});
  writeHandoff(runDir, 'qa-reviewer', { status: 'done', certainty: 'sure' }, {});
  writeHandoff(runDir, 'test-writer', { status: 'done', certainty: 'sure', test_result: 'pass' }, {});
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'docs-writer');
});

test('resume with no state file: picks coder.md when it is the most-advanced handoff present', () => {
  const runDir = freshDir();
  fs.mkdirSync(runDir, { recursive: true });
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'sure' }, {});
  writeHandoff(runDir, 'coder', { status: 'done', certainty: 'sure' }, {});
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.action, 'invoke_agent');
  assert.equal(r.json.agent, 'qa-reviewer');
});

test('resume with no state file and only planner.md present -> reconstructs the plan_approval gate', () => {
  const runDir = freshDir();
  fs.mkdirSync(runDir, { recursive: true });
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'sure' }, {});
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.action, 'ask_user');
  assert.equal(r.json.header, 'Plan review');
});

test('resume with no state file and no handoff logs at all -> abort', () => {
  const runDir = freshDir();
  fs.mkdirSync(runDir, { recursive: true });
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.action, 'abort');
  assert.match(r.json.reason, /no completed steps found/);
});

test('resume with no state file and a malformed most-advanced handoff -> error action', () => {
  const runDir = freshDir();
  fs.mkdirSync(runDir, { recursive: true });
  writeMalformedHandoff(runDir, 'coder', { badJson: true });
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.status, 1);
  assert.equal(r.json.action, 'error');
  assert.match(r.json.error, /could not read\/parse handoff/);
});

test('ts extraction on resume: run-YYYYMMDD-HHMMSS pattern in the path is captured into the seeded state and the returned action', () => {
  const base = freshDir();
  const runDir = path.join(base, 'run-20260101-093000');
  fs.mkdirSync(runDir, { recursive: true });
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'sure' }, {});
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.ts, '20260101-093000');
  assert.equal(readState(runDir).ts, '20260101-093000');
});

test('ts extraction on resume: a run dir path that does not match the run-YYYYMMDD-HHMMSS pattern yields an empty ts (unvalidated input, inert today)', () => {
  // Default freshDir() prefix is "run-" (needed to select resume mode) followed
  // by mkdtemp's random alphanumeric suffix — structurally never matches the
  // strict run-(\d{8}-\d{6}) pattern (no second "-digits" component).
  const runDir = freshDir();
  writeHandoff(runDir, 'planner', { status: 'done', certainty: 'sure' }, {});
  const r = drive(['start', '--args', runDir]);
  assert.equal(r.json.ts, '');
  assert.equal(readState(runDir).ts, '');
});

// ===========================================================================
// Template rendering spot checks
// ===========================================================================

test('planner-idea-first.md and planner-doc-first.md render with no leftover placeholders', () => {
  const cwd1 = freshDir();
  const r1 = drive(['start', '--args', 'build a widget'], { cwd: cwd1 });
  assertNoRawPlaceholders(r1.json.task_prompt, ['{workflow-dir}']);

  // R-P1-9: doc-first needs a file that exists, so make one.
  const cwd2 = freshDir();
  const spec = path.join(cwd2, 'widget.md');
  fs.writeFileSync(spec, '# widget\n', 'utf8');
  const r2 = drive(['start', '--args', spec], { cwd: cwd2 });
  assertNoRawPlaceholders(r2.json.task_prompt, ['{workflow-dir}']);
});

test('coder-fix-user.md with empty typed instruction renders {instruction} as empty string, not "undefined"', () => {
  const runDir = freshDir();
  writeState(runDir, { current_stage: 'qa-reviewer', awaiting: 'user_response', gate: 'review_approval', expected_handoff: null });
  const r = drive(['next', '--run', runDir, '--user-response', 'Fix']);
  assert.equal(r.json.action, 'invoke_agent');
  assert.match(r.json.task_prompt, /Instruction: ``\./);
  assert.doesNotMatch(r.json.task_prompt, /undefined/);
});
