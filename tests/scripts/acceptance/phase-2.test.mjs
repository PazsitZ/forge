// acceptance/phase-2.test.mjs — AC-P2-1..15 (docs/todo/phases/phase-2-correctness.md)
//
// Landed scenarios are real checks; the rest stay skipped carrying their id, so a
// phase begins by unskipping and ends with none skipped (R-P0-6).
//
// Every `drive()` is a fresh process, so where a check says "resume" it means a
// state file read off disk, not an object passed in memory.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  CERTAINTY,
  CERTAINTY_OVERRIDE,
  FINDINGS_HEADING,
  GATES,
  GATE_ID,
  HANDOFF_FILE,
  PENDING_DOCS_HEADING,
  RUN_FILES,
  STAGES,
  TEMPLATES,
  VALIDATOR_STRIKES,
} from '../../../scripts/forge/contract.mjs';
import { drive, handoffPayload, hostCwd, readState, runScenario, SCENARIOS, startRun, writeArtifact, writeHandoff } from '../fake-host.mjs';

const SURE = { status: 'done', certainty: CERTAINTY.SURE };

// ---- helpers ---------------------------------------------------------------

/** One host: a temp cwd, one run, and the verbs a host has. */
class Host {
  constructor() {
    this.cwd = hostCwd();
    const started = startRun(this.cwd, 'build a widget');
    this.runDir = started.runDir;
    assert.ok(this.runDir, 'start created no run directory');
  }

  next(response) {
    return drive('next', { run: this.runDir, response, cwd: this.cwd }).json;
  }

  handoff(stage, payload, opts) {
    writeHandoff(this.runDir, stage, payload, opts);
    return this.next();
  }

  artifact(name, text) {
    writeArtifact(this.runDir, name, text);
  }

  state() {
    return readState(this.runDir);
  }

  gate(action, expectedGate) {
    assert.equal(action?.action, 'ask_user', `expected the ${expectedGate} gate, got ${JSON.stringify(action)}`);
    assert.equal(action.gate, expectedGate);
    return action;
  }

  /** planner → plan_approval → Approve: the standing ground for later stages. */
  atCoder() {
    const gate = this.handoff(STAGES.PLANNER, { ...SURE });
    this.gate(gate, GATE_ID.plan_approval);
    const action = this.next('Approve');
    assert.equal(action?.agent, STAGES.CODER, `expected the coder to be invoked: ${JSON.stringify(action)}`);
    return action;
  }

  atReviewer() {
    this.atCoder();
    return this.handoff(STAGES.CODER, { ...SURE, files_touched: ['src/a.mjs'] });
  }

  /** Answer a review gate; `Approve` by default. */
  reviewGate(payload = { ...SURE }) {
    const gate = this.handoff(STAGES.QA_REVIEWER, payload);
    return this.gate(gate, GATE_ID.review_approval);
  }

  /** Drive to the point where the test-writer owes a handoff. */
  atTestWriter() {
    this.atReviewer();
    this.reviewGate();
    const action = this.next('Approve');
    assert.equal(action?.agent, STAGES.TEST_WRITER, `expected the test-writer to be invoked: ${JSON.stringify(action)}`);
  }

  /** Drive to the point where docs-writer owes a handoff. */
  atDocsWriter() {
    this.atTestWriter();
    const action = this.handoff(STAGES.TEST_WRITER, { ...SURE, test_result: 'pass' });
    assert.equal(action?.agent, STAGES.DOCS_WRITER, `expected docs-writer to be invoked: ${JSON.stringify(action)}`);
    return action;
  }
}

const digestHas = (action, needle) => (action.digest || []).some((line) => line.toLowerCase().includes(needle.toLowerCase()));

/** Rewrite state.json the way an older driver, or a human with an editor, would. */
function editState(runDir, mutate) {
  const p = path.join(runDir, '.forge-state.json');
  const state = JSON.parse(fs.readFileSync(p, 'utf8'));
  mutate(state);
  fs.writeFileSync(p, JSON.stringify(state, null, 2));
}

/**
 * A real plan file, with the parts a test cares about swapped out. `omitted`
 * drops sections outright — the point of SC-planner-1.
 */
function planFile({ omitted = [], openQuestions = '- [VERIFY] the fixture stays aligned with the contract', reachability = '| routeAfterStage | scripts/forge/machine.mjs:236 | yes |' } = {}) {
  // Every SC-planner-1 section, so a test that omits one means that one.
  const sections = {
    Context: 'A fixture plan for the acceptance scenarios.',
    Scope: 'Only the fixture.',
    Reachability: `| Symbol | Read / called at | In scope? |\n|---|---|---|\n${reachability}`,
    Hazards: 'none',
    Requirements: '1. Behave as the scenarios expect.',
    'Implementation steps': '1. No change — fixture only.',
    'Existing patterns to reuse': '- the fixture helpers in tests/scripts.',
    'Out of scope': 'everything else',
    'Open questions': openQuestions,
  };
  const kept = Object.entries(sections)
    .filter(([name]) => !omitted.includes(name))
    .map(([name, body]) => `## ${name}\n\n${body}\n`)
    .join('\n');
  return `# Plan

${kept}`;
}

const CLEAN_FINDINGS = `# review findings

## summary

overall: clean
files-reviewed: 2

## per-file

### scripts/forge/run.mjs

- status: clean
- needs-deeper-look: none
`;

const PENDING_AUDIT = `# docs-updates

## modified

### README.md

- grade: sure
- lines: 1 (replaced)
- change: fixture
- why: fixture

## pending — needs user decision

### docs/design.md

- grade: needs user input
- question: should the gate list block-seam decisions too?

## skipped

none
`;

/** Drive to the docs gate, which opens when a document is still the user's call. */
function atDocsGate() {
  const host = new Host();
  host.atDocsWriter();
  host.artifact(RUN_FILES.DOCS_UPDATES, PENDING_AUDIT);
  const gate = host.handoff(STAGES.DOCS_WRITER, { ...SURE, docs_pending: ['docs/design.md'] });
  return { host, gate };
}

// ---- the plan's own contract (AC-P2-1..5) ----------------------------------

function p2_plan_sections_missing() {
  const host = new Host();
  host.artifact(RUN_FILES.PLAN, planFile({ omitted: ['Reachability'] }));
  const gate = host.handoff(STAGES.PLANNER, { ...SURE });

  assert.equal(gate.action, 'ask_user', 'a plan that fails its contract must not advance silently');
  assert.equal(gate.certainty_override, CERTAINTY_OVERRIDE(CERTAINTY.SURE, CERTAINTY.UNSURE), 'a contract failure against a confident plan overrides the claim');
  assert.ok(digestHas(gate, 'reachability'), `the missing section must be named: ${JSON.stringify(gate.digest)}`);
}

function p2_plan_reachability_no() {
  const host = new Host();
  host.artifact(RUN_FILES.PLAN, planFile({ reachability: '| gateView | scripts/forge/gates.mjs:60 | no |' }));
  const gate = host.handoff(STAGES.PLANNER, { ...SURE });

  // The row is named, so the human can see which symbol the plan walks off.
  assert.ok(digestHas(gate, 'gateview'), `the defect must name the row: ${JSON.stringify(gate.digest)}`);
  // And it blocks `sure`: the plan cannot both reach "sure" and plan unreachable code.
  assert.equal(gate.certainty_override, CERTAINTY_OVERRIDE(CERTAINTY.SURE, CERTAINTY.UNSURE));
  // Blocking the claim is not blocking the run: Approve remains a decision.
  assert.equal(host.next('Approve').agent, STAGES.CODER);
}

function p2_plan_blocking() {
  const host = new Host();
  host.artifact(RUN_FILES.PLAN, planFile({ openQuestions: '- [BLOCKING] does the gate replace the ADR-7 fallback?' }));
  const gate = host.handoff(STAGES.PLANNER, { ...SURE });

  assert.ok(
    (gate.digest || []).some((line) => line.includes('[BLOCKING]') && line.includes('does the gate replace the ADR-7 fallback?')),
    `the blocking question must be shown in full: ${JSON.stringify(gate.digest)}`
  );
  // A digest, not the artifact: no table rows, no headings.
  assert.ok(!(gate.digest || []).some((line) => line.startsWith('#') || line.includes('|')), 'digest carried artifact body');

  // Advisory in effect, mandatory in visibility: Approve still works (R-P2-3).
  const action = host.next('Approve');
  assert.equal(action.agent, STAGES.CODER, 'a blocking question warns a human, it does not abort');

  // The trail says the plan was approved with it open, not that it was never raised.
  const trail = host.state().history.filter((entry) => /blocking/.test(entry.result));
  assert.equal(trail.length, 1, `approval of a blocking plan must be recorded: ${JSON.stringify(host.state().history)}`);
  assert.match(trail[0].result, /approved-with-1-blocking/);
}

function p2_plan_researcher_missing() {
  const host = new Host();
  host.artifact(RUN_FILES.PLAN, planFile({}));
  // The handoff log itself, written without the dispatch bullet the planner
  // contract requires — the plan was then unverified, and the driver says so.
  const payload = handoffPayload(STAGES.PLANNER, { ...SURE });
  fs.writeFileSync(path.join(host.runDir, HANDOFF_FILE[STAGES.PLANNER]), `${JSON.stringify(payload, null, 2)}\n---\n\n## did\n\n- wrote the plan from the brief\n`, 'utf8');
  const gate = host.next();

  assert.equal(gate.action, 'ask_user');
  assert.ok(digestHas(gate, 'researcher'), `a missing researcher dispatch must be reported: ${JSON.stringify(gate.digest)}`);
}

function p2_revise_carries_defects() {
  const host = new Host();
  host.artifact(RUN_FILES.PLAN, planFile({ omitted: ['Hazards'] }));
  const gate = host.handoff(STAGES.PLANNER, { ...SURE });
  assert.ok(digestHas(gate, 'hazards'), 'the finding has to be visible before it can be fixed');

  const action = host.next('Revise: add the failure modes for the resume path');
  assert.equal(action.action, 'invoke_agent');
  assert.equal(action.agent, STAGES.PLANNER);
  assert.ok(action.task_prompt.includes(FINDINGS_HEADING), 'the revise prompt must carry the findings under their own heading');
  // Verbatim, not paraphrased: the same string the gate showed the human.
  assert.ok(action.task_prompt.includes('- missing required section: ## Hazards'), `the defect itself is missing:
${action.task_prompt}`);
  // The user's own words travel with it: the agent is fixing the driver's list and
  // the human's request in one pass.
  assert.ok(action.task_prompt.includes('add the failure modes for the resume path'), 'the user correction was dropped');
}

// ---- review (AC-P2-6, AC-P2-7) --------------------------------------------

function p2_qa_empty_findings() {
  const host = new Host();
  host.atReviewer();
  host.artifact(RUN_FILES.REVIEW_FINDINGS, '# review findings\n\nnothing to report\n');
  const round = host.handoff(STAGES.QA_REVIEWER, { ...SURE });

  assert.equal(round.action, 'invoke_agent', 'an empty review behind "sure" must not reach the human as a clean verdict');
  assert.equal(round.agent, STAGES.QA_REVIEWER, 'the first strike goes back to the stage that produced the artifact');
  assert.ok(round.task_prompt.includes(FINDINGS_HEADING), 'the re-invoke must carry the defect list');
  assert.equal(host.state().finding_rounds[STAGES.QA_REVIEWER], 1);

  // Still nothing after the round: the human decides, with the defect in view.
  host.artifact(RUN_FILES.REVIEW_FINDINGS, '# review findings\n\nstill nothing to report\n');
  const gate = host.handoff(STAGES.QA_REVIEWER, { ...SURE, summary: 'second pass, still empty' });
  assert.equal(gate.action, 'ask_user');
  assert.equal(gate.gate, GATE_ID.review_approval);
  assert.ok(digestHas(gate, 'empty'), `the gate must say why it opened: ${JSON.stringify(gate.digest)}`);
  assert.equal(host.state().finding_rounds[STAGES.QA_REVIEWER], VALIDATOR_STRIKES, 'a second correction round was bought');

  // R-P2-8: the coder who picks this up gets the defect list and the human's words,
  // each under its own heading — one instruction is not allowed to swallow the other.
  const fix = host.next('Fix: guard the empty config case');
  assert.equal(fix.agent, STAGES.CODER);
  assert.ok(fix.task_prompt.includes(FINDINGS_HEADING), 'the fix prompt lost the validator findings');
  assert.ok(fix.task_prompt.includes('guard the empty config case'), 'the fix prompt lost the user instruction');
}

function p2_review_present_first() {
  const host = new Host();
  host.atReviewer();
  host.artifact(RUN_FILES.REVIEW_FINDINGS, CLEAN_FINDINGS);
  const gate = host.handoff(STAGES.QA_REVIEWER, { ...SURE });

  assert.equal(gate.action, 'ask_user');
  assert.equal(gate.gate, GATE_ID.review_approval);
  assert.equal(gate.present_first?.path, path.join(host.runDir, RUN_FILES.REVIEW_FINDINGS), 'the host must be pointed at the findings file, in full');
  assert.ok(path.isAbsolute(gate.present_first.path), 'present_first is a path the host can open, not a bare name');
  assert.ok(digestHas(gate, 'clean'), `the verdict belongs in the digest: ${JSON.stringify(gate.digest)}`);
}

// ---- D3: who owns a finding ------------------------------------------------

const TEST_ONLY_FINDINGS = `# review findings

## summary

overall: issues-found
files-reviewed: 1

## per-file

### tests/test_widget.py

- status: issues
- needs-deeper-look: none
- **issues**:
  - tests/test_widget.py:12 asserts the flag name before the rename, so the suite proves a claim nobody makes
`;

const MIXED_FINDINGS = `# review findings

## summary

overall: issues-found
files-reviewed: 2

## per-file

### src/widget.mjs

- status: issues
- needs-deeper-look: none
- **issues**:
  - src/widget.mjs:44 returns the default before reading the flag

### tests/test_widget.py

- status: issues
- needs-deeper-look: none
- **issues**:
  - tests/test_widget.py:12 asserts the flag name before the rename
`;

/**
 * D3: the coder's definition bars it from `tests/`, so a finding that names only test files
 * was a round that could return nothing — three of those and the run died at a cap gate. The
 * driver routes on the paths the findings name, and says so. Mixed findings still go to the
 * coder, because the source change is the blocking one.
 */
function p2_test_only_findings_route_to_test_writer() {
  const tests = new Host();
  tests.atReviewer();
  tests.artifact(RUN_FILES.REVIEW_FINDINGS, TEST_ONLY_FINDINGS);
  const toTests = tests.handoff(STAGES.QA_REVIEWER, {
    ...SURE,
    status: 'escalate',
    escalate_to: STAGES.CODER,
    escalate_reason: 'the suite asserts a flag name that no longer exists',
  });
  assert.equal(toTests.action, 'invoke_agent', JSON.stringify(toTests));
  assert.equal(toTests.agent, STAGES.TEST_WRITER, 'a finding naming only test files cannot be worked by the coder');
  assert.match(toTests.note || '', /barred from editing tests\//, 'the re-route has to be visible on the action');
  assert.equal(tests.state().ledger.testwriter_review_fix, 1, 'the loop is budgeted like every other send-back');

  const mixed = new Host();
  mixed.atReviewer();
  mixed.artifact(RUN_FILES.REVIEW_FINDINGS, MIXED_FINDINGS);
  const toSource = mixed.handoff(STAGES.QA_REVIEWER, {
    ...SURE,
    status: 'escalate',
    escalate_to: STAGES.CODER,
    escalate_reason: 'the flag is read too late, and the suite asserts the old name',
  });
  assert.equal(toSource.agent, STAGES.CODER, 'a finding naming source alongside tests goes to the coder');

  // The human's own words outrank the review's classification.
  const instructed = new Host();
  instructed.atReviewer();
  instructed.artifact(RUN_FILES.REVIEW_FINDINGS, TEST_ONLY_FINDINGS);
  instructed.handoff(STAGES.QA_REVIEWER, { ...SURE });
  const asked = instructed.next('Fix the findings: src/widget.mjs:44 reads the flag too late');
  assert.equal(asked.agent, STAGES.CODER, 'an instruction naming a source file is the user choosing the coder');
}

// ---- test failures (AC-P2-8) ----------------------------------------------

function p2_test_fail_routing() {
  // A failure with a cause: the cause reaches the coder, and it goes to the coder.
  const host = new Host();
  host.atTestWriter();
  const reason = 'source bug: parseConfig throws on an empty config (src/a.mjs:12)';
  const action = host.handoff(STAGES.TEST_WRITER, { ...SURE, status: 'escalate', escalate_to: STAGES.CODER, escalate_reason: reason, test_result: 'fail' });
  assert.equal(action.action, 'invoke_agent');
  assert.equal(action.agent, STAGES.CODER, 'a source-bug verdict goes to the coder');
  assert.ok(action.task_prompt.includes(reason), 'the reason must reach the coder verbatim');

  // A failure with nothing said at all: the coder still gets something to act on.
  const quiet = new Host();
  quiet.atTestWriter();
  const bare = quiet.handoff(STAGES.TEST_WRITER, { ...SURE, test_result: 'fail', why: 'none' });
  assert.equal(bare.agent, STAGES.CODER);
  const described = bare.task_prompt.split('\n').find((line) => /bug description/i.test(line));
  assert.ok(described, 'the coder prompt must still name what to fix');
  assert.ok(!/undefined|\bnull\b/.test(described), `the fallback must be prose, not a hole: "${described}"`);
  assert.ok(described.length > 40, `the fallback must say something usable: "${described}"`);

  // Never the planner, whatever the handoff asks for.
  const insist = new Host();
  insist.atTestWriter();
  const routed = insist.handoff(STAGES.TEST_WRITER, {
    ...SURE,
    test_result: 'fail',
    status: 'escalate',
    escalate_to: STAGES.PLANNER,
    escalate_reason: 'the plan itself looks wrong',
  });
  assert.equal(routed.agent, STAGES.CODER, 'a failing test is worked, not re-planned');
}

// ---- living docs (AC-P2-9..11) --------------------------------------------

function p2_docs_gate_opens() {
  const host = new Host();
  host.atDocsWriter();
  // No pending list, but a docs-writer that does not know: still a decision owed.
  const gate = host.handoff(STAGES.DOCS_WRITER, { status: 'done', certainty: CERTAINTY.DONT_KNOW, docs_pending: [] });

  assert.equal(gate.action, 'ask_user', 'a docs-writer that doesnt-know must not produce done');
  assert.equal(gate.gate, GATE_ID.docs_sync);
  assert.deepEqual(gate.options, GATES.docs_sync.options);
  for (const option of ['Apply', 'Skip', 'Abort']) {
    assert.ok(gate.options.includes(option), `docs_sync must offer ${option} (policy-auto maps these labels)`);
  }
}

function p2_docs_apply_reinvokes() {
  const { host, gate } = atDocsGate();
  assert.equal(gate.action, 'ask_user');
  assert.equal(gate.gate, GATE_ID.docs_sync);
  assert.ok(digestHas(gate, 'docs/design.md'), `the pending document must be named: ${JSON.stringify(gate.digest)}`);
  assert.equal(gate.present_first.path, path.join(host.runDir, RUN_FILES.DOCS_UPDATES));

  const apply = host.next('Apply');
  assert.equal(apply.action, 'invoke_agent');
  assert.equal(apply.agent, STAGES.DOCS_WRITER, 'Apply sends the documents back to docs-writer, not to another stage');
  assert.ok(apply.task_prompt.includes(PENDING_DOCS_HEADING), 'the pending list rides under its own heading');
  assert.ok(apply.task_prompt.includes('docs/design.md'), 'and names the document to resolve');

  // A clean second pass ends the run.
  host.artifact(RUN_FILES.DOCS_UPDATES, `${PENDING_AUDIT.replace('### docs/design.md', '### none')}\n`);
  const done = host.handoff(STAGES.DOCS_WRITER, { ...SURE, docs_pending: [], summary: 'pending document resolved' });
  assert.equal(done.action, 'done');
}

function p2_docs_skip() {
  const { host, gate } = atDocsGate();
  assert.ok(gate.options.includes('Skip'));
  const done = host.next('Skip');
  assert.equal(done.action, 'done');
  assert.ok(done.summary.includes('docs/design.md'), `the summary must list what was skipped:\n${done.summary}`);
  assert.deepEqual(done.details.living_docs.skipped, ['docs/design.md']);
  // Skipped is a decision, so it does not also shadow the run as pending debt.
  assert.deepEqual(done.details.living_docs.pending, []);
}

function p2_free_text_at_docs_gate() {
  const { host, gate } = atDocsGate();
  const answered = host.next('apply it to the design doc and close the question');
  assert.equal(answered.action, 'invoke_agent', `a typed answer must route to Apply, got ${JSON.stringify(answered)}`);
  assert.equal(answered.agent, STAGES.DOCS_WRITER, 'a typed answer must not re-ask the gate');
  assert.ok(answered.task_prompt.includes('docs/design.md'), 'the pending document still travels with it');
}

// ---- the summary and the completed run (AC-P2-12, AC-P2-13) ---------------

function p2_summary_full() {
  const run = runScenario(SCENARIOS.ideal);
  assert.equal(run.error, null, `ideal run errored: ${run.error}`);
  const done = run.steps.at(-1).action;
  assert.equal(done.action, 'done');

  const summary = done.summary;
  assert.ok(summary.includes('src/a.mjs'), 'files changed');
  assert.ok(summary.includes('pass'), 'test result');
  assert.ok(summary.includes('docs/changes/20260101-widget.md'), 'changelog path');
  assert.ok(summary.includes('README.md'), 'living docs applied');
  assert.match(summary, /pending/, 'living docs pending are listed even when empty');
  assert.ok(summary.includes('docs/design.md'), 'design doc with its status');
  assert.ok(summary.includes('docs/archive/design.md'), 'and its archive path');
  assert.ok(summary.includes(path.join(run.runDir, RUN_FILES.DOCS_UPDATES)), `the log listing must include ${RUN_FILES.DOCS_UPDATES}:\n${summary}`);
  assert.ok(summary.includes(path.join(run.runDir, RUN_FILES.PLAN)), 'and the plan it produced');

  // The machine-readable half agrees with the prose half.
  assert.equal(done.details.changelog, 'docs/changes/20260101-widget.md');
  assert.equal(done.details.tests.result, 'pass');
  assert.deepEqual(done.details.living_docs.applied, ['README.md']);
  assert.equal(done.details.design_doc.archived, 'docs/archive/design.md');

  // A clean run injects nothing: no findings, no overrides.
  for (const step of run.steps) {
    assert.ok(!String(step.action?.task_prompt || '').includes(FINDINGS_HEADING), `clean run injected findings at ${step.after}`);
    assert.equal(step.action?.certainty_override, undefined, `clean run overrode certainty at ${step.after}`);
  }
}

function p2_resume_completed_run() {
  const host = new Host();
  host.atDocsWriter();
  const done = host.handoff(STAGES.DOCS_WRITER, { ...SURE });
  assert.equal(done.action, 'done');

  // A fresh process, the same directory: the summary again, and no agent work.
  const again = host.next();
  assert.equal(again.action, 'done', `resuming a completed run must return the summary, got ${JSON.stringify(again)}`);
  assert.ok(again.summary.includes('pipeline complete'));
  assert.equal(host.state().completed, true);

  // Asking twice must not re-invoke anybody either.
  const third = host.next();
  assert.equal(third.action, 'done');
  assert.notEqual(third.action, 'invoke_agent');
}

function p2_resume_docs_writer_latest() {
  // A directory with no state file at all, whose newest artifact is a docs-writer
  // handoff with documents still pending. Before P2 the scan started at
  // test-writer and the run either re-planned or aborted outright.
  const dir = fs.mkdtempSync(path.join(hostCwd(), 'run-20260101-000000-'));
  writeHandoff(dir, STAGES.DOCS_WRITER, { ...SURE, docs_pending: ['docs/design.md'] });
  const res = drive('start', { args: dir, cwd: process.cwd() });

  assert.equal(res.json.action, 'ask_user', `resume must reconstruct the docs gate, got ${JSON.stringify(res.json)}`);
  assert.equal(res.json.gate, GATE_ID.docs_sync);
  assert.ok(!/no completed steps found/.test(JSON.stringify(res.json)), 'a docs handoff is a completed step');
}

// ---- resume parity (AC-P2-15) ---------------------------------------------

function p2_gate_digest_resume_parity() {
  const cases = [];

  // A plan gate with a validator override — the hardest case, because the digest
  // is recomputed from artifacts rather than remembered.
  const plan = new Host();
  plan.artifact(RUN_FILES.PLAN, planFile({ omitted: ['Reachability'] }));
  cases.push({ host: plan, live: plan.handoff(STAGES.PLANNER, { ...SURE }) });

  // A coder gate carrying a concern derived from the narrative.
  const coder = new Host();
  coder.atCoder();
  cases.push({ host: coder, live: coder.handoff(STAGES.CODER, { status: 'done', certainty: CERTAINTY.UNSURE, files_touched: ['src/a.mjs'] }) });

  // A docs gate with a pending list.
  const docs = atDocsGate();
  cases.push({ host: docs.host, live: docs.gate });

  for (const { host, live } of cases) {
    assert.equal(live.action, 'ask_user', 'the live gate must open before its resume can be judged');
    // Drop the snapshot: what comes back is rebuilt by a new process from artifacts.
    editState(host.runDir, (state) => {
      state.pending_action = null;
    });
    const resumed = host.next();
    assert.equal(resumed.gate, live.gate);
    for (const field of ['question', 'header', 'options', 'digest', 'present_first', 'certainty_override']) {
      assert.deepEqual(resumed[field], live[field], `${live.gate}: resumed gate differs from the live one in "${field}"`);
    }
    assert.ok(live.certainty_override === undefined || live.certainty_override === CERTAINTY_OVERRIDE(CERTAINTY.SURE, CERTAINTY.UNSURE));
  }

  // And if the artifact moves while the gate is open — the planner or a human
  // editing it — the next view is rebuilt from the file as it is now, not the
  // paraphrase the gate was first built from.
  const moved = cases[0];
  fs.writeFileSync(path.join(moved.host.runDir, RUN_FILES.PLAN), planFile({}), 'utf8');
  editState(moved.host.runDir, (state) => {
    state.pending_action = null;
  });
  const changed = moved.host.next();
  assert.equal(changed.action, 'ask_user');
  assert.equal(changed.gate, moved.live.gate);
  assert.notDeepEqual(changed.digest, moved.live.digest, 'the digest still reports a defect the file no longer has');
  assert.equal(changed.certainty_override, undefined, 'a repaired plan must not stay downgraded');
}

// ---- gate shape (R-P2-7, supporting AC-P2-15) -----------------------------

function p2_gate_fields_carriage() {
  const run = runScenario(SCENARIOS['docs-apply']);
  const gates = run.steps.map((s) => s.action).filter((a) => a?.action === 'ask_user');
  assert.ok(gates.length >= 2, 'the scenario produced no gates to check');

  for (const gate of gates) {
    assert.ok(GATES[gate.gate], `a gate action carried "${gate.gate}", which the contract does not define`);
    assert.ok(gate.question && gate.question.length > 0);
    assert.ok(gate.question.length < 400, `a question grew into an artifact: ${gate.question}`);
    assert.ok(!gate.question.includes('\n'), 'a question is one question');
    assert.deepEqual(gate.options, GATES[gate.gate].options, 'the action offered options the gate does not define');
    assert.ok(gate.run_dir, `${gate.gate} must name the run it belongs to`);
    assert.ok(gate.present_first?.path, `${gate.gate} must point the host at the artifact`);
    assert.ok(gate.present_first.path.startsWith(gate.run_dir), `${gate.gate} points outside its run directory`);
    for (const line of gate.digest || []) {
      assert.ok(!line.startsWith('#'), 'digest lines are not artifact headings');
      assert.ok(line.length <= 200, `digest line is a paragraph: "${line}"`);
    }
  }

  // Every gate the contract defines is complete, not only the ones a happy path
  // walks through.
  for (const [id, spec] of Object.entries(GATES)) {
    assert.ok(spec.header, `${id} has no header`);
    assert.ok(Array.isArray(spec.options) && spec.options.length >= 2, `${id} has no options`);
    assert.ok('free_text' in spec, `${id} does not say what a free-text answer means`);
    const route = spec.free_text;
    // `null` is a decision: refuse the answer and re-emit the gate (cap gates).
    assert.ok(route === null || route === 'error' || spec.options.includes(route), `${id} routes free text to "${route}"`);
  }
}

// ---- templates (R-P2-8, supporting AC-P2-5) -------------------------------

function p2_templates_render_clean() {
  // `{docs-dir}`, `{workflow-dir}` and `{living-docs-dir}` belong to install-time
  // search-replace (bootstrap.md). Anything else must be filled by the driver.
  const INSTALL_TIME = new Set(['docs-dir', 'workflow-dir', 'living-docs-dir']);
  const ALWAYS = new Set(['run_dir', 'ts', 'args']);
  const PER_TEMPLATE = {
    [TEMPLATES.PLANNER_REVISE]: ['correction'],
    [TEMPLATES.PLANNER_ESCALATION]: ['escalate_reason'],
    [TEMPLATES.CODER_CLARIFY]: ['clarification'],
    [TEMPLATES.CODER_FIX_USER]: ['instruction'],
    [TEMPLATES.CODER_FIX_TESTBUG]: ['escalate_reason'],
  };
  const promptsDir = path.join(import.meta.dirname, '..', '..', '..', 'scripts', 'prompts');

  for (const file of Object.values(TEMPLATES)) {
    const text = fs.readFileSync(path.join(promptsDir, file), 'utf8');
    const found = new Set([...text.matchAll(/\{([a-z][a-z0-9_-]*)\}/g)].map((m) => m[1]));
    const allowed = new Set([...ALWAYS, ...(PER_TEMPLATE[file] || []), ...INSTALL_TIME]);
    for (const placeholder of found) {
      assert.ok(allowed.has(placeholder), `${file} uses "{${placeholder}}", which no caller fills — the agent would read the braces`);
    }
    for (const expected of PER_TEMPLATE[file] || []) {
      assert.ok(found.has(expected), `${file} no longer uses "{${expected}}"; update the caller that fills it`);
    }
  }

  // No rendered prompt in a full run leaks a hole.
  for (const scenario of ['ideal', 'revise', 'coder-unsure', 'review-fix', 'test-bounce', 'docs-apply']) {
    const run = runScenario(SCENARIOS[scenario]);
    for (const step of run.steps) {
      const prompt = step.action?.task_prompt;
      if (!prompt) continue;
      const leaks = [...prompt.matchAll(/\{([a-z][a-z0-9_-]*)\}/g)].map((m) => m[1]).filter((p) => !INSTALL_TIME.has(p));
      assert.deepEqual(leaks, [], `${scenario} rendered a prompt with unresolved placeholders: ${leaks.join(', ')}`);
    }
  }
}

// ---- registration ----------------------------------------------------------

const LANDED = {
  p2_plan_sections_missing: ['AC-P2-1', p2_plan_sections_missing],
  p2_plan_reachability_no: ['AC-P2-2', p2_plan_reachability_no],
  p2_plan_blocking: ['AC-P2-3', p2_plan_blocking],
  p2_plan_researcher_missing: ['AC-P2-4', p2_plan_researcher_missing],
  p2_revise_carries_defects: ['AC-P2-5', p2_revise_carries_defects],
  p2_qa_empty_findings: ['AC-P2-6', p2_qa_empty_findings],
  p2_review_present_first: ['AC-P2-7', p2_review_present_first],
  p2_test_fail_routing: ['AC-P2-8', p2_test_fail_routing],
  p2_docs_gate_opens: ['AC-P2-9', p2_docs_gate_opens],
  p2_docs_apply_reinvokes: ['AC-P2-10', p2_docs_apply_reinvokes],
  p2_docs_skip: ['AC-P2-11', p2_docs_skip],
  p2_free_text_at_docs_gate: ['AC-P2-10', p2_free_text_at_docs_gate],
  p2_summary_full: ['AC-P2-12', p2_summary_full],
  p2_resume_completed_run: ['AC-P2-13', p2_resume_completed_run],
  p2_resume_docs_writer_latest: ['AC-P2-14', p2_resume_docs_writer_latest],
  p2_gate_digest_resume_parity: ['AC-P2-15', p2_gate_digest_resume_parity],
  p2_gate_fields_carriage: ['AC-P2-7/15', p2_gate_fields_carriage],
  p2_test_only_findings_route_to_test_writer: ['D3', p2_test_only_findings_route_to_test_writer],
  p2_templates_render_clean: ['AC-P2-5/14', p2_templates_render_clean],
};

for (const [name, [ac, fn]] of Object.entries(LANDED)) {
  test(`${name} [${ac}]`, fn);
}
