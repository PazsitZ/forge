// acceptance/phase-3.test.mjs — AC-P3-1..11 (docs/todo/phases/phase-3-legibility.md)
//
// P3 makes a run legible: budgets keyed by cause, an append-only trail of every
// decision, a state file that says which driver wrote it, and a `status` verb that
// answers "where did this get to?" without reading prose.
//
// Like the other phase suites these run the real CLI in a temp tree, because every
// P3 claim is about a file on disk — `events.jsonl`, `.forge-state.json` — and a
// claim about a file tested through an in-memory object proves nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ACTIONS,
  AMBIGUITY_GATE,
  FINDINGS_HEADING,
  GATES,
  GATE_ID,
  OPTION,
  REWORK_CAUSES,
  REWORK_CAUSE,
  REWORK_CAUSE_IDS,
  REWORK_CAP,
  RUN_FILES,
  RUN_STATUS,
  STATE_VERSION,
  STAGES,
  TEMPLATES,
} from '../../../scripts/forge/contract.mjs';
import { drive, hostCwd, readState, runScenario, SCENARIOS, startRun, writeArtifact, writeHandoff } from '../fake-host.mjs';

const SURE = { status: 'done', certainty: 'sure' };
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DRIVER = path.join(REPO, 'scripts', 'forge-driver.mjs');

// ---- helpers ---------------------------------------------------------------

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

  /** A file of our own making — used where the fixture artifact would be too clean. */
  artifact(name, text) {
    writeArtifact(this.runDir, name, text);
  }

  state() {
    return readState(this.runDir);
  }

  /** Rewrite the state file the way an older driver, or an editor, would. */
  edit(mutate) {
    const p = path.join(this.runDir, RUN_FILES.STATE);
    const state = JSON.parse(fs.readFileSync(p, 'utf8'));
    mutate(state);
    fs.writeFileSync(p, JSON.stringify(state, null, 2));
  }

  status() {
    return drive('status', { run: this.runDir, cwd: this.cwd });
  }

  eventsRaw() {
    const p = path.join(this.runDir, RUN_FILES.EVENTS);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  }

  events() {
    const raw = this.eventsRaw();
    if (!raw) return [];
    return raw
      .split('\n')
      .filter((line) => line.trim())
      .map((line, i) => {
        try {
          return JSON.parse(line);
        } catch {
          assert.fail(`events.jsonl line ${i + 1} is not JSON: ${line}`);
        }
      });
  }
}

/**
 * Where each rework loop is standing the moment it wants one more round, and the
 * answer or handoff that asks for it. `spent` is one below the cap, so the ask
 * below is the round that runs out.
 */
const TEST_ONLY_FINDINGS = `# review findings

## summary

overall: issues-found
files-reviewed: 1

## per-file

### tests/test_widget.py

- status: issues
- needs-deeper-look: none
- **issues**:
  - tests/test_widget.py:12 asserts the flag name before the rename
`;

const CAP_SETUPS = {
  [REWORK_CAUSE.PLANNER_REVISE]: {
    answer: 'Revise: tighten the scope',
    state: { current_stage: STAGES.PLANNER, awaiting: 'user_response', gate: GATE_ID.plan_approval, expected_handoff: null },
  },
  [REWORK_CAUSE.PLANNER_ESCALATION]: {
    handoff: {
      stage: STAGES.CODER,
      payload: { status: 'escalate', escalate_to: STAGES.PLANNER, escalate_reason: 'the plan still omits the auth contract', certainty: 'sure' },
    },
    state: { current_stage: STAGES.CODER, awaiting: 'agent_handoff', expected_handoff: 'coder.md' },
  },
  [REWORK_CAUSE.CODER_CLARIFY]: {
    answer: 'Clarify: guard the empty config case',
    state: { current_stage: STAGES.CODER, awaiting: 'user_response', gate: GATE_ID.coder_unsure, expected_handoff: null },
  },
  [REWORK_CAUSE.CODER_REVIEW_FIX]: {
    handoff: {
      stage: STAGES.QA_REVIEWER,
      payload: { status: 'escalate', escalate_to: STAGES.CODER, escalate_reason: 'the guard is still missing', certainty: 'sure' },
    },
    state: { current_stage: STAGES.QA_REVIEWER, awaiting: 'agent_handoff', expected_handoff: 'qa-reviewer.md' },
  },
  [REWORK_CAUSE.CODER_USER_FIX]: {
    answer: 'Fix: guard the empty config case',
    state: { current_stage: STAGES.QA_REVIEWER, awaiting: 'user_response', gate: GATE_ID.review_approval, expected_handoff: null },
  },
  [REWORK_CAUSE.CODER_TEST_FIX]: {
    handoff: {
      stage: STAGES.TEST_WRITER,
      payload: {
        status: 'escalate',
        escalate_to: STAGES.CODER,
        escalate_reason: 'parseConfig throws on an empty config',
        certainty: 'sure',
        test_result: 'fail',
      },
    },
    state: { current_stage: STAGES.TEST_WRITER, awaiting: 'agent_handoff', expected_handoff: 'test-writer.md' },
  },
  // D3: the review named only test files, so the send-back belongs to the test-writer.
  // The cause still has to run out at the same gate as every other loop.
  [REWORK_CAUSE.TESTWRITER_REVIEW_FIX]: {
    artifact: [RUN_FILES.REVIEW_FINDINGS, TEST_ONLY_FINDINGS],
    handoff: {
      stage: STAGES.QA_REVIEWER,
      payload: { status: 'escalate', escalate_to: STAGES.CODER, escalate_reason: 'the suite asserts a flag name nobody ships', certainty: 'sure' },
    },
    state: { current_stage: STAGES.QA_REVIEWER, awaiting: 'agent_handoff', expected_handoff: 'qa-reviewer.md' },
  },
};

/** Put a fresh run one round before the end of `cause`'s budget. */
function positionAtCap(host, cause) {
  const setup = CAP_SETUPS[cause];
  assert.ok(setup, `no setup for cause "${cause}" — every cause must be reachable in a test`);
  if (setup.artifact) host.artifact(...setup.artifact);
  host.edit((state) => {
    Object.assign(state, setup.state);
    state.gate_view = null;
    state.ledger = { ...state.ledger, [cause]: REWORK_CAP - 1 };
  });
  return setup;
}

/** Ask for the round that runs out, and return the action the driver answered with. */
function spendLastRound(host, cause) {
  const setup = positionAtCap(host, cause);
  if (setup.answer !== undefined) return host.next(setup.answer);
  return host.handoff(setup.handoff.stage, setup.handoff.payload);
}

/** One review round: coder finishes, reviewer is unsure, the user asks for a fix. */
function userFixRound(host, note) {
  // Each round writes its own bytes: R-P1-4 rejects a handoff identical to the one
  // the last invocation already consumed, and a fixture that reuses text is that bug.
  const reviewed = host.handoff(STAGES.CODER, { ...SURE, files_touched: ['src/a.mjs'] }, { why: `coder pass: ${note}` });
  assert.equal(reviewed?.agent, STAGES.QA_REVIEWER, `expected the reviewer, got ${JSON.stringify(reviewed)}`);
  const gate = host.handoff(STAGES.QA_REVIEWER, { status: 'done', certainty: 'unsure' }, { why: `review pass: ${note}` });
  if (gate?.gate === 'rework_cap') return gate;
  assert.equal(gate?.gate, GATE_ID.review_approval, `expected the review gate, got ${JSON.stringify(gate)}`);
  return host.next(`Fix: ${note}`);
}

const digestHas = (action, needle) => (action.digest || []).some((line) => line.includes(needle));

// ---- AC-P3-1 ---------------------------------------------------------------

/**
 * [AC-P3-1] Two causes spend independently. Take-1 charged the coder one counter
 * for review fixes, user fixes and test fixes, so three rounds of three different
 * problems ended the run — and the ledger had to be reverse-engineered from logs.
 */
function p3_ledger_independent() {
  const host = new Host();
  const planned = host.handoff(STAGES.PLANNER, { ...SURE });
  assert.equal(planned?.gate, GATE_ID.plan_approval, JSON.stringify(planned));
  const invoked = host.next('Approve');
  assert.equal(invoked?.agent, STAGES.CODER, JSON.stringify(invoked));

  userFixRound(host, 'first');
  const clarified = host.handoff(STAGES.CODER, { status: 'done', certainty: 'unsure' });
  assert.equal(clarified?.gate, GATE_ID.coder_unsure);
  const afterClarify = host.next('Clarify: guard the empty config case');
  assert.equal(afterClarify?.agent, STAGES.CODER, 'a clarification round is not capped by anything else spent');

  userFixRound(host, 'second');
  const third = userFixRound(host, 'third');

  const ledger = host.state().ledger;
  assert.equal(ledger.coder_user_fix, REWORK_CAP, 'the user-fix loop ran out');
  assert.equal(ledger.coder_clarify, 1, 'the clarification loop kept its own count, not the shared one');
  assert.equal(ledger.coder_review_fix, 0, 'the reviewer never escalated on its own');
  assert.equal(ledger.coder_test_fix, 0);
  assert.equal(third.gate, 'rework_cap');
  assert.equal(third.cause, REWORK_CAUSE.CODER_USER_FIX);
  // Both budgets are on show, so the human can see that refunding one shortens nothing.
  assert.ok(digestHas(third, 'rework spent — coder_user_fix: 3/3'), JSON.stringify(third.digest));
  assert.ok(digestHas(third, 'rework spent — coder_clarify: 1/3'), JSON.stringify(third.digest));
  assert.equal(host.state().escalations, undefined, 'take-1 counter map is gone, not shadowed');

  // The AC's own mix: six send-backs across three loops, none of them capped.
  const mixed = new Host();
  const planned2 = mixed.handoff(STAGES.PLANNER, { ...SURE }, { why: 'the plan, first look' });
  assert.equal(planned2?.gate, GATE_ID.plan_approval);
  assert.equal(mixed.next('Approve')?.agent, STAGES.CODER);

  const coderSure = (why) => mixed.handoff(STAGES.CODER, { ...SURE, files_touched: ['src/a.mjs'] }, { why });
  const reviewFix = (tag) => {
    coderSure(`implement, pass ${tag}`);
    const back = mixed.handoff(STAGES.QA_REVIEWER, { status: 'escalate', escalate_to: STAGES.CODER, escalate_reason: `finding ${tag}`, certainty: 'sure' }, { why: `review ${tag}` });
    assert.equal(back?.agent, STAGES.CODER, `review fix ${tag} went back to the coder`);
  };
  const clarify = (tag) => {
    const unsure = mixed.handoff(STAGES.CODER, { status: 'done', certainty: 'unsure' }, { why: `stuck, pass ${tag}` });
    assert.equal(unsure?.gate, GATE_ID.coder_unsure, `clarify ${tag} opened its gate`);
    assert.equal(mixed.next(`Clarify: handle case ${tag}`)?.agent, STAGES.CODER);
  };

  reviewFix('a');
  reviewFix('b');
  clarify('one');
  clarify('two');

  // From the fixed code, through review and into the test loop.
  coderSure('after the clarifications');
  const clean = mixed.handoff(STAGES.QA_REVIEWER, { status: 'done', certainty: 'sure' }, { why: 'review came back clean' });
  assert.equal(clean?.gate, GATE_ID.review_approval);
  assert.equal(mixed.next('Approve')?.agent, STAGES.TEST_WRITER);

  const testFix = (tag) => {
    const bounced = mixed.handoff(STAGES.TEST_WRITER, { status: 'escalate', escalate_to: STAGES.CODER, escalate_reason: `test ${tag} fails on the empty case`, certainty: 'sure', test_result: 'fail' }, { why: `tests ${tag}` });
    assert.equal(bounced?.agent, STAGES.CODER, `test fix ${tag} went back to the coder`);
    assert.notEqual(bounced?.gate, 'rework_cap', `test fix ${tag} should not be capped`);
  };
  testFix('one');
  coderSure('after test fix one');
  const cleanAgain = mixed.handoff(STAGES.QA_REVIEWER, { status: 'done', certainty: 'sure' }, { why: 'second look, still clean' });
  assert.equal(cleanAgain?.gate, GATE_ID.review_approval);
  assert.equal(mixed.next('Approve')?.agent, STAGES.TEST_WRITER);
  testFix('two');

  const spent = mixed.state().ledger;
  assert.equal(spent.coder_clarify, 2, JSON.stringify(spent));
  assert.equal(spent.coder_review_fix, 2, JSON.stringify(spent));
  assert.equal(spent.coder_test_fix, 2, JSON.stringify(spent));
}

// ---- AC-P3-2 ---------------------------------------------------------------

/**
 * [AC-P3-2] Every cause caps at 3, and the gate names the cause in plain words and
 * says concretely what `Proceed anyway` would do.
 */
function p3_ledger_cap_per_cause() {
  assert.deepEqual(REWORK_CAUSE_IDS, Object.keys(CAP_SETUPS), 'a cause with no test is a cause nobody proved');
  for (const cause of REWORK_CAUSE_IDS) {
    const host = new Host();
    const action = spendLastRound(host, cause);
    assert.equal(action?.action, 'ask_user', `${cause}: expected the cap gate, got ${JSON.stringify(action)}`);
    assert.equal(action.gate, 'rework_cap', `${cause}: every loop runs out at one gate`);
    assert.equal(action.cause, cause);
    assert.equal(action.count, REWORK_CAP, `${cause}: capped at ${REWORK_CAP}`);
    assert.equal(action.cap, REWORK_CAP);
    assert.deepEqual(action.options, GATES.rework_cap.options, `${cause}: Retry / Proceed anyway / Abort`);
    assert.ok(action.question.includes(REWORK_CAUSES[cause].plain), `${cause}: question says what loop ran out — ${action.question}`);
    assert.ok(action.question.includes(String(REWORK_CAP)), `${cause}: question gives the number`);
    assert.ok(
      action.question.includes(REWORK_CAUSES[cause].advance_says),
      `${cause}: "Proceed anyway" has to name what it hands over — ${action.question}`,
    );
    assert.ok(digestHas(action, `rework spent — ${cause}: ${REWORK_CAP}/${REWORK_CAP}`), `${cause}: digest shows the budget`);
    assert.equal(host.state().ledger[cause], REWORK_CAP, `${cause}: the ledger records the round that ran out`);
  }
}

// ---- AC-P3-3 ---------------------------------------------------------------

/**
 * [AC-P3-3] `Retry` refunds that cause only and performs the send-back the cap
 * blocked; `Proceed anyway` advances and records that it did; `Abort` stops.
 */
function p3_cap_gate_options() {
  // Retry — the parked round is not lost, it is the round that gets its refund.
  const retry = new Host();
  const capped = spendLastRound(retry, REWORK_CAUSE.PLANNER_REVISE);
  assert.ok(digestHas(capped, 'last reason: tighten the scope'), 'the parked ask survives to the gate the human reads');
  const retried = retry.next('Retry');
  assert.equal(retried?.agent, STAGES.PLANNER, 'Retry re-runs the round the cap blocked');
  assert.equal(retry.state().pending_template, TEMPLATES.PLANNER_REVISE);
  assert.ok(retried.task_prompt.includes('tighten the scope'), 'the correction the human typed is still attached');
  assert.equal(retry.state().ledger.planner_revise, 0, 'that cause is refunded');
  assert.equal(retry.state().rework_gate, null, 'nothing stays parked once the round went out');

  // Retry refunds only the cause that ran out.
  const partial = new Host();
  positionAtCap(partial, REWORK_CAUSE.PLANNER_REVISE);
  partial.edit((state) => {
    state.ledger.coder_clarify = 2;
  });
  const cappedTwice = partial.next('Revise: one more time');
  assert.equal(cappedTwice.gate, 'rework_cap');
  partial.next('Retry');
  assert.equal(partial.state().ledger.planner_revise, 0);
  assert.equal(partial.state().ledger.coder_clarify, 2, 'another loop keeps its debt (R-P3-3)');

  // Proceed anyway — advances, and says so in the state.
  const proceed = new Host();
  spendLastRound(proceed, REWORK_CAUSE.PLANNER_REVISE);
  const advanced = proceed.next('Proceed anyway');
  assert.equal(advanced?.agent, STAGES.CODER, 'proceeding means the plan goes onward as it stands');
  const history = proceed.state().history;
  assert.ok(
    history.some((entry) => entry.result === 'proceed-anyway:planner_revise'),
    `the override has to be readable afterwards: ${JSON.stringify(history)}`,
  );
  assert.equal(proceed.state().ledger.planner_revise, REWORK_CAP, 'the human accepted this work; the loop does not get three more rounds');

  // Abort — names the loop and the limit.
  const aborted = new Host();
  spendLastRound(aborted, REWORK_CAUSE.CODER_TEST_FIX);
  const stop = aborted.next('Abort');
  assert.equal(stop?.action, 'abort');
  assert.match(stop.reason, /coder_test_fix/);
  assert.match(stop.reason, new RegExp(String(REWORK_CAP)));
}

// ---- AC-P3-4 ---------------------------------------------------------------

/**
 * [AC-P3-4] Every run keeps `events.jsonl`, one JSON object per line, append-only,
 * and `log.emit()` is the only door an action goes through.
 */
function p3_events_trail() {
  // Every scenario, not only the ideal run: a branch that prints an action outside
  // emit() shows up on a bounce path, and the happy path passes without it.
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    const run = runScenario(scenario);
    assert.equal(run.error, null, `${name}: scenario failed: ${run.error}`);
    const lines = fs
      .readFileSync(path.join(run.runDir, RUN_FILES.EVENTS), 'utf8')
      .split('\n')
      .filter((line) => line.trim());
    const emitted = run.steps.filter((step) => step.action);
    assert.equal(
      lines.length,
      emitted.length,
      `${name}: ${lines.length} trail lines for ${emitted.length} printed actions — one printed without being logged`,
    );
    assert.deepEqual(
      lines.map((line) => JSON.parse(line).action),
      emitted.map((step) => step.action.action),
      `${name}: the trail is the run's history in order`,
    );
  }

  const run = runScenario(SCENARIOS.ideal);
  const lines = fs
    .readFileSync(path.join(run.runDir, RUN_FILES.EVENTS), 'utf8')
    .split('\n')
    .filter((line) => line.trim());
  assert.ok(lines.length >= 8, `a full run left ${lines.length} lines`);

  const seen = lines.map((line, i) => {
    let record;
    assert.doesNotThrow(() => JSON.parse(line), `events.jsonl line ${i + 1} is not JSON`);
    record = JSON.parse(line);
    assert.ok(record.ts, `line ${i + 1} has no timestamp`);
    assert.ok(record.verb, `line ${i + 1} does not say which verb produced it`);
    assert.ok(record.action, `line ${i + 1} has no action`);
    return record;
  });

  assert.equal(seen[0].verb, 'start');
  assert.ok(seen.slice(1).every((record) => record.verb === 'next'), 'every later line came from a `next`');
  assert.equal(seen.at(-1).action, ACTIONS.DONE);

  // R-P3-4 is a claim about the code as well as the file: no other door to stdout.
  const entry = fs.readFileSync(DRIVER, 'utf8');
  assert.ok(!entry.includes('process.stdout.write'), 'the entry point writes around log.emit(), so its path leaves no event');
  assert.match(entry, /emit\(/, 'the entry point no longer goes through emit()');
  const forgeDir = path.dirname(DRIVER);
  for (const file of fs.readdirSync(path.join(forgeDir, 'forge'))) {
    if (!file.endsWith('.mjs')) continue;
    const text = fs.readFileSync(path.join(forgeDir, 'forge', file), 'utf8');
    if (file === 'log.mjs') continue;
    assert.ok(!text.includes('process.stdout.write'), `scripts/forge/${file} writes to stdout directly`);
  }
}

// ---- AC-P3-5 ---------------------------------------------------------------

/**
 * [AC-P3-5] The line records what the human typed, how it was read, which gate it
 * answered, and which template the answer rendered.
 */
function p3_events_answer_recorded() {
  const host = new Host();
  host.handoff(STAGES.PLANNER, { ...SURE });

  // An ordinal: the answer text and the interpretation differ, which is the case
  // that has to be recoverable ("I typed 2, why did it revise?").
  host.next('2');
  // One line per decision, so the answer, the reading of it and the action it
  // produced belong to the same record — otherwise "I typed 2, why did it revise?"
  // needs two lines matched up by hand.
  const answered = host.events().at(-1);
  assert.equal(answered.gate, GATE_ID.plan_approval);
  assert.equal(answered.answer, '2', 'the raw text is kept verbatim');
  assert.match(answered.interpretation, /selected option 2 of 3 by position/, JSON.stringify(answered.interpretation));
  assert.equal(answered.action, ACTIONS.INVOKE_AGENT);
  assert.equal(answered.template, TEMPLATES.PLANNER_REVISE, 'the trail says which prompt the answer rendered');
  assert.equal(answered.stage, STAGES.PLANNER);

  // A route is recorded even when nothing was answered.
  const plain = new Host();
  plain.handoff(STAGES.PLANNER, { ...SURE });
  const gateLine = plain.events().at(-1);
  assert.equal(gateLine.route, 'ask_user:plan_approval', JSON.stringify(gateLine));
}

// ---- AC-P3-6 ---------------------------------------------------------------

/**
 * [AC-P3-6] Rejection defects and validator findings are recorded, so a run that
 * ended in a failure loop can be read as "three handoffs, same three complaints".
 */
function p3_events_defects_recorded() {
  const host = new Host();

  // (a) the recovery ladder: a handoff whose enum value is not in the contract.
  host.handoff(STAGES.PLANNER, { status: 'done', certainty: 'possibly' });
  const rejected = host.events().at(-1);
  assert.ok(Array.isArray(rejected.defects) && rejected.defects.length, `expected defects, got ${JSON.stringify(rejected)}`);
  assert.ok(
    rejected.defects.some((line) => line.includes('certainty')),
    JSON.stringify(rejected.defects),
  );
  assert.equal(rejected.retry, 1, 'the retry count rides with the defects it belongs to');

  // (b) a validator finding: a handoff that parses and an artifact that does not hold up.
  host.artifact('plan.md', '# Plan\n\n## Context\n\nA plan with no Hazards section.\n');
  const routed = host.handoff(STAGES.PLANNER, { ...SURE }, { artifacts: false });
  assert.ok(routed, 'the run kept going');
  const withFindings = host.events().filter((record) => Array.isArray(record.defects) && record.defects.length);
  const hazardFinding = withFindings.flatMap((record) => record.defects).find((line) => line.includes('Hazards'));
  assert.ok(hazardFinding, `the validator finding was not recorded: ${JSON.stringify(withFindings.map((r) => r.defects))}`);

  // The same list is what the next agent is told, not a paraphrase of it.
  const prompt = routed.task_prompt || '';
  if (routed.action === 'invoke_agent') {
    assert.ok(prompt.includes(FINDINGS_HEADING), 'the correction round carries the defect list verbatim');
  }
}

// ---- AC-P3-7 ---------------------------------------------------------------

/**
 * [AC-P3-7] `status --run DIR` answers where a running run stands: stage, what it
 * awaits, the live gate with its artifact, the ledger, the last action, the last
 * defect, the artifacts present, and the exact next command.
 */
function p3_status_running() {
  const host = new Host();
  const gate = host.handoff(STAGES.PLANNER, { ...SURE });
  assert.equal(gate?.gate, GATE_ID.plan_approval);
  host.edit((state) => {
    state.ledger = { ...state.ledger, coder_clarify: 1 };
  });

  const before = { state: fs.readFileSync(path.join(host.runDir, RUN_FILES.STATE), 'utf8'), trail: host.eventsRaw() };
  const res = host.status();
  assert.equal(res.status, 0, `status exited ${res.status}: ${res.stdout}${res.stderr}`);
  const report = res.json;

  assert.equal(report.status, RUN_STATUS.RUNNING);
  assert.equal(report.run_dir, host.runDir);
  assert.equal(report.stage, STAGES.PLANNER);
  assert.equal(report.awaiting, 'user', 'the field says what a human reads, not the state enum');
  assert.equal(report.gate.name, GATE_ID.plan_approval);
  assert.equal(report.gate.artifact, path.join(host.runDir, 'plan.md'), 'the gate names the file to read first');
  assert.deepEqual(Object.keys(report.ledger).sort(), [...REWORK_CAUSE_IDS].sort());
  assert.deepEqual(report.ledger.coder_clarify, { count: 1, cap: REWORK_CAP });
  assert.equal(report.last_action.action, 'ask_user');
  assert.ok(Array.isArray(report.artifacts) && report.artifacts.includes('planner.md'), JSON.stringify(report.artifacts));
  assert.ok(report.artifacts.includes(RUN_FILES.EVENTS), 'the trail is itself an artifact of the run');
  assert.match(report.next_command, /next --run/, 'the command is the one that continues this run');
  assert.ok(report.next_command.includes(host.runDir));

  // R-P3-8: status is a read.
  assert.equal(fs.readFileSync(path.join(host.runDir, RUN_FILES.STATE), 'utf8'), before.state, 'status wrote state');
  assert.equal(host.eventsRaw(), before.trail, 'status appended to the decision trail');
}

// ---- AC-P3-8 ---------------------------------------------------------------

/**
 * [AC-P3-8] `status` on a finished run: done, exit 0, the artifacts it left, no
 * next command, and nothing written.
 */
function p3_status_completed() {
  const run = runScenario(SCENARIOS.ideal);
  assert.equal(run.error, null, `scenario failed: ${run.error}`);

  const statePath = path.join(run.runDir, RUN_FILES.STATE);
  const before = { state: fs.readFileSync(statePath, 'utf8'), trail: fs.readFileSync(path.join(run.runDir, RUN_FILES.EVENTS), 'utf8') };

  const res = drive('status', { run: run.runDir, cwd: run.cwd ?? process.cwd() });
  assert.equal(res.status, 0, `status on a done run exited ${res.status}: ${res.stdout}`);
  assert.equal(res.json.status, RUN_STATUS.DONE);
  assert.equal(res.json.stage, STAGES.DOCS_WRITER);
  assert.equal(res.json.awaiting, 'none');
  assert.equal(res.json.gate, null);
  assert.equal(res.json.next_command, null, 'a finished run has no next command');
  assert.ok(res.json.artifacts.includes('docs-writer.md'));
  assert.ok(res.json.artifacts.includes(RUN_FILES.EVENTS));
  assert.equal(res.json.last_event.action, ACTIONS.DONE);
  assert.match(res.json.summary, /pipeline complete/, 'a finished run reports what it finished with');
  assert.match(res.json.summary, /test result: pass/);
  assert.deepEqual(res.json.ledger.coder_user_fix, { count: 0, cap: REWORK_CAP }, 'a clean run spent nothing');

  assert.equal(fs.readFileSync(statePath, 'utf8'), before.state, 'status wrote state');
  assert.equal(fs.readFileSync(path.join(run.runDir, RUN_FILES.EVENTS), 'utf8'), before.trail, 'status appended to the trail');
}

// ---- AC-P3-9 ---------------------------------------------------------------

/**
 * [AC-P3-9] A state file this driver cannot interpret is refused, not repaired: the
 * error names the file, the version found, the version required and the escape, and
 * the driver leaves the file alone.
 */
function p3_v1_refused() {
  const host = new Host();
  host.edit((state) => {
    delete state.version;
    state.escalations = { planner: 1, coder: 0 };
  });
  const before = fs.readFileSync(path.join(host.runDir, RUN_FILES.STATE), 'utf8');

  const res = drive('next', { run: host.runDir, cwd: host.cwd });
  assert.equal(res.status, 1, 'a state the driver cannot read is a refusal, and a refusal is the one non-zero exit');
  assert.equal(res.json.action, 'error');
  assert.equal(res.json.found_version, null);
  assert.equal(res.json.required_version, STATE_VERSION);
  assert.equal(res.json.state_path, path.join(host.runDir, RUN_FILES.STATE));
  assert.match(res.json.error, /no version/);
  assert.ok(res.json.escape.includes(host.runDir), `the escape has to name this run: ${res.json.escape}`);
  assert.match(res.json.escape, /start/, 'the escape is the verb that rebuilds from artifacts');
  assert.equal(fs.readFileSync(path.join(host.runDir, RUN_FILES.STATE), 'utf8'), before, 'the driver rewrote a state file it refused');

  // A lower version is refused the same way, with the number it found.
  const older = new Host();
  older.edit((state) => {
    state.version = STATE_VERSION - 1;
  });
  const olderRes = drive('next', { run: older.runDir, cwd: older.cwd });
  assert.equal(olderRes.json.found_version, STATE_VERSION - 1);
  assert.match(olderRes.json.error, new RegExp(`version ${STATE_VERSION - 1}`));
  assert.equal(olderRes.status, 1);

  // `status` reads too, and R-P3-7 makes an unreadable run exit 1.
  const statusRes = drive('status', { run: host.runDir, cwd: host.cwd });
  assert.equal(statusRes.status, 1);
  assert.equal(statusRes.json.action, 'error');

  // F-9 — the escape has to run, not merely read well. It used to say `start "<dir>"`, which the
  // parser refused with `start requires --args "<value>"`, so the one sentence a locked-out user
  // types verbatim named a command that does not exist. Rebuild the state from artifacts by
  // executing the emitted string, quotes and all.
  const escaper = hostCwd();
  // The escape is written relative to the project root, because that is where an installed project
  // finds its driver. The temp tree is not one, so the fixture makes it one rather than quietly
  // rewriting the command to an absolute path the user would never be told.
  fs.symlinkSync(path.join(REPO, 'scripts'), path.join(escaper, 'scripts'), 'dir');
  const built = runScenario([{ handoff: 'planner', payload: { status: 'done', certainty: 'sure' } }], { cwd: escaper });
  const escState = path.join(built.runDir, RUN_FILES.STATE);
  fs.writeFileSync(escState, JSON.stringify({ ...JSON.parse(fs.readFileSync(escState, 'utf8')), version: 1 }), 'utf8');
  const refusal = drive('next', { run: built.runDir, cwd: escaper });
  const command = (String(refusal.json.escape).match(/`([^`]+)`/) || [])[1];
  assert.ok(command, `the escape must carry a runnable command: ${refusal.json.escape}`);
  fs.rmSync(escState);
  const recovered = spawnSync(command, { cwd: escaper, encoding: 'utf8', shell: true });
  const recoveredJson = JSON.parse(recovered.stdout.trim().split('\n').at(-1) || '{}');
  assert.equal(recovered.status, 0, `the escape must exit 0, said: ${recovered.stdout}${recovered.stderr}`);
  assert.notEqual(recoveredJson.action, 'error', `the escape must resume, not refuse again: ${recovered.stdout}`);
  assert.ok([ACTIONS.INVOKE_AGENT, ACTIONS.ASK_USER, ACTIONS.DONE].includes(recoveredJson.action),
    `resume must continue the run, got ${JSON.stringify(recoveredJson)}`);

  // A current file loads: the refusal is about version, not about this driver hating state.
  const fine = new Host();
  assert.equal(fine.state().version, STATE_VERSION);
  assert.deepEqual(Object.keys(fine.state().ledger).sort(), [...REWORK_CAUSE_IDS].sort());
}

// ---- AC-P3-10 --------------------------------------------------------------

/**
 * [AC-P3-10] A cap gate survives a resume with its cause, count, cap and question:
 * the cause lives in state, so a resumed human is not shown a generic sentence.
 */
function p3_resume_cap_gate_parity() {
  const host = new Host();
  const live = spendLastRound(host, REWORK_CAUSE.CODER_REVIEW_FIX);
  assert.equal(live.gate, 'rework_cap');

  const resumed = drive('start', { args: host.runDir, cwd: host.cwd }).json;
  assert.equal(resumed.action, 'ask_user');
  assert.equal(resumed.gate, 'rework_cap');
  assert.equal(resumed.cause, live.cause);
  assert.equal(resumed.count, live.count);
  assert.equal(resumed.cap, live.cap);
  assert.equal(resumed.question, live.question, 'a resumed cap gate is the question the human was already shown');
  assert.deepEqual(resumed.digest, live.digest);
  assert.deepEqual(resumed.options, live.options);
  assert.equal(resumed.present_first.path, live.present_first.path);

  // And answering the resumed gate still does the right thing.
  const answered = drive('next', { run: host.runDir, response: 'Retry', cwd: host.cwd }).json;
  assert.equal(answered.agent, STAGES.CODER, 'Retry after a resume still re-runs the blocked round');
  assert.equal(readState(host.runDir).ledger.coder_review_fix, 0);
}

// ---- AC-P3-11 --------------------------------------------------------------

/**
 * [AC-P3-11] The trail is append-only: resuming adds a `resumed` line and leaves
 * every byte already written exactly where it was.
 */
function p3_events_append_only() {
  const host = new Host();
  host.handoff(STAGES.PLANNER, { ...SURE });
  const before = host.eventsRaw();
  const beforeLines = before.split('\n').filter(Boolean);

  const resumed = drive('start', { args: host.runDir, cwd: host.cwd });
  assert.equal(resumed.status, 0, `resume failed: ${resumed.stdout}${resumed.stderr}`);

  const after = host.eventsRaw();
  assert.ok(after.startsWith(before), 'resume rewrote the beginning of the trail');
  const added = after.slice(before.length).split('\n').filter(Boolean);
  assert.equal(added.length, 2, 'a resume line plus the action this verb answered with: ' + JSON.stringify(added));

  const record = JSON.parse(added[0]);
  assert.equal(record.event, 'resumed');
  assert.equal(record.found, 'state', 'it said what it rebuilt from');
  assert.equal(record.gate, GATE_ID.plan_approval, 'the line says where the run was picked up');

  // The verb the resume answered with is on its own line, after the resume line.
  const last = JSON.parse(after.split('\n').filter(Boolean).at(-1));
  assert.equal(last.verb, 'start');
  assert.equal(last.action, 'ask_user', 'the resumed gate is still the action this verb produced');
  assert.equal(host.events().length, beforeLines.length + 2);

  // `status` in between adds nothing (R-P3-8) — checked here too, since this is the
  // file the claim is about.
  const withStatus = host.status();
  assert.equal(withStatus.status, 0);
  assert.equal(host.eventsRaw(), after, 'status changed the trail');
}

/**
 * [F-8] An abort ends the run in the state file, not only in the trail.
 *
 * An aborted run kept `completed: false` and its open gate, so `status` answered "running"
 * for a run a person had closed, `next` re-emitted a question nobody will answer, and the
 * only record of the ending was one line of events.jsonl — a file `status` treats as
 * decoration. The nightly reader and the person resuming both read the state file.
 */
function p3_abort_is_terminal() {
  const host = new Host();
  host.handoff('planner', { status: 'done', certainty: 'sure' });
  const aborted = host.next(OPTION.ABORT);
  assert.equal(aborted.action, ACTIONS.ABORT, 'the gate must be able to end the run');

  const st = readState(host.runDir);
  assert.equal(st.aborted, true, 'the state file must say the run was aborted');
  assert.match(String(st.abort_reason), /plan approval/);
  assert.equal(st.gate, null, 'an aborted run must not leave a question open');

  const report = host.status().json;
  assert.equal(report.status, RUN_STATUS.ABORTED, `status must read aborted, got ${report.status}`);
  assert.match(String(report.abort_reason), /plan approval/, 'and say what ended it');
  assert.equal(report.gate, null, 'no pending gate in the report');
  assert.equal(report.next_command, null, 'and offer nothing further to run');

  // Asking again must neither resurrect the run nor claim it finished.
  const again = host.next();
  assert.equal(again.action, ACTIONS.ABORT);
  assert.notEqual(again.action, ACTIONS.DONE, 'an aborted run is not a completed run');
  assert.match(String(again.reason), /already aborted/);
  assert.equal(readState(host.runDir).aborted, true, 'the marker survives being read');
}

/**
 * [F-11] Every option arrives with the driver's own line about what it does.
 *
 * A host with a picker tool needs a description beside each choice; a host without one prints
 * the same line after the label. If the driver does not supply it, the host writes one — and
 * then the two presentation paths show the human different questions, and the host has
 * authored half of a decision it is only meant to relay.
 */
function p3_gate_options_explained() {
  const undescribed = [];
  for (const [name, gate] of Object.entries(GATES)) {
    for (const option of gate.options) if (!gate.help?.[option]) undescribed.push(`${name}/${option}`);
  }
  for (const option of AMBIGUITY_GATE.options) {
    if (!AMBIGUITY_GATE.help?.[option]) undescribed.push(`${AMBIGUITY_GATE.id}/${option}`);
  }
  assert.deepEqual(undescribed, [], `options with no description: ${undescribed.join(', ')}`);

  // A gate the host actually meets carries them, in the order the options are offered.
  const host = new Host();
  const gate = host.handoff('planner', { status: 'done', certainty: 'sure' });
  assert.equal(gate.action, ACTIONS.ASK_USER);
  assert.deepEqual(gate.option_help.map((h) => h.label), gate.options, 'one line per option, same order');
  for (const line of gate.option_help) {
    assert.equal(
      line.help,
      GATES[gate.gate].help[line.label],
      `${line.label}: the action must carry the contract's own line, not a paraphrase`,
    );
  }
}

// ---- registration ----------------------------------------------------------

const LANDED = {
  p3_ledger_independent: ['AC-P3-1', p3_ledger_independent],
  p3_ledger_cap_per_cause: ['AC-P3-2', p3_ledger_cap_per_cause],
  p3_cap_gate_options: ['AC-P3-3', p3_cap_gate_options],
  p3_events_trail: ['AC-P3-4', p3_events_trail],
  p3_events_answer_recorded: ['AC-P3-5', p3_events_answer_recorded],
  p3_events_defects_recorded: ['AC-P3-6', p3_events_defects_recorded],
  p3_status_running: ['AC-P3-7', p3_status_running],
  p3_status_completed: ['AC-P3-8', p3_status_completed],
  p3_v1_refused: ['AC-P3-9', p3_v1_refused],
  p3_resume_cap_gate_parity: ['AC-P3-10', p3_resume_cap_gate_parity],
  p3_events_append_only: ['AC-P3-11', p3_events_append_only],
  p3_abort_is_terminal: ['F-8', p3_abort_is_terminal],
  p3_gate_options_explained: ['F-11', p3_gate_options_explained],
};

for (const [name, [ac, fn]] of Object.entries(LANDED)) {
  test(`${name} [${ac}]`, fn);
}
