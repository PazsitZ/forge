// acceptance/phase-4.test.mjs — AC-P4-1..12 (docs/todo/phases/phase-4-unattended-config.md)
//
// P4 puts a second answer source on the same machine. Everything here is therefore a
// comparison: a gate answered by a person and the same gate answered by the policy table
// must route identically, or the rewrite has quietly produced two pipelines again.
//
// Scenarios run the real CLI. Policy arrives the way nightly delivers it — as a flag on
// `start` — never by editing state, because "the run honors the policy it started with"
// (R-P4-1) is a claim about the CLI, not about a field.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ACTIONS,
  AUTO_SEND_CAP,
  DOCTOR_CHECKS,
  GATE_ID,
  GATES,
  OPTION,
  POLICY,
  POLICIES,
  RUN_FILES,
  RUN_STATUS,
  STAGES,
} from '../../../scripts/forge/contract.mjs';
import { resolveConfig, ConfigError } from '../../../scripts/forge/config.mjs';
import * as policyAuto from '../../../scripts/forge/policy-auto.mjs';
import * as policyHuman from '../../../scripts/forge/policy-human.mjs';
import {
  SCENARIOS,
  drive,
  hostCwd,
  runScenario,
  startRun,
  writeArtifact,
  writeHandoff,
} from '../fake-host.mjs';

const SURE = { status: 'done', certainty: 'sure' };
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// ---- helpers ---------------------------------------------------------------

function eventsOf(runDir) {
  const file = path.join(runDir, RUN_FILES.EVENTS);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function stateOf(runDir) {
  return JSON.parse(fs.readFileSync(path.join(runDir, RUN_FILES.STATE), 'utf8'));
}

/** The routing skeleton of a transcript: what ran, in order, gates named where they fell. */
function skeleton(steps) {
  const out = [];
  for (const step of steps) {
    const action = step.action;
    if (!action) continue;
    if (action.action === ACTIONS.INVOKE_AGENT) out.push(`run:${action.agent}`);
    if (action.action === ACTIONS.ASK_USER) out.push(`gate:${action.gate}`);
    if (action.action === ACTIONS.DONE) out.push('done');
    if (action.action === ACTIONS.ABORT) out.push('abort');
    if (action.action === ACTIONS.ERROR) out.push('error');
  }
  return out;
}

/**
 * Collapse a repeated action into one entry. Under `auto` nobody is asked, so a host that
 * keeps calling `next` gets the pending invoke re-emitted (R-P1-2) instead of a gate; the
 * routing is the same, only the pause is missing.
 */
function collapse(items) {
  return items.filter((item, i) => item !== items[i - 1]);
}

function askUserSteps(steps) {
  return steps.filter((s) => s.action?.action === ACTIONS.ASK_USER);
}

function invokeCount(steps, agent) {
  return steps.filter((s) => s.action?.action === ACTIONS.INVOKE_AGENT && s.action.agent === agent).length;
}

/** A review that found something, written the way `agents/qa-reviewer.md` requires it. */
const REVIEW_WITH_FINDINGS = `# review findings

## summary

overall: issues-found
files-reviewed: 2

## per-file

### scripts/forge/run.mjs

- status: issues
- run.mjs:42 saves state without a temp file, so a crash mid-write loses the run

### scripts/forge/gates.mjs

- status: issues
- gates.mjs:88 reads state.gate_view before it exists on a resumed run
`;

/**
 * A review the way `agents/qa-reviewer.md` specifies it: `overall: clean`, a bare `status:`
 * per file, no `**issues**` block (the spec omits it for a clean file), and the always-present
 * `**notes for test-writer**` block quoting code by path and line.
 */
const REVIEW_CLEAN_WITH_NOTES = `# review findings

## summary

overall: clean
files-reviewed: 2

## per-file

### wordcount.py

status: clean
needs-deeper-look: false

**issues** (omit section if clean):

**notes for test-writer** (always include):
- \`summarize("   ")\` returns \`""\` — whitespace-only hits the same guard as \`""\`; tests/test_wordcount.py:17 has the precedent
- 25 words with \`limit=20\` keeps word 19 and drops word 20, see wordcount.py:41
`;

/** The same plan fixture the harness uses, with one question tagged BLOCKING. */
const PLAN_WITH_BLOCKING = `# Plan

## Context

A fixture plan with a question the planner cannot answer.

## Scope

- scripts/forge/**

## Reachability

| Symbol | Read / called at | In scope? |
|---|---|---|
| routeAfterStage | scripts/forge/machine.mjs:236 | yes |

## Requirements

1. Behave as the scenario expects.

## Implementation steps

1. No change — fixture only.

## Existing patterns to reuse

- scripts/forge/contract.mjs

## Out of scope

- Anything outside the run directory.

## Open questions

- [BLOCKING] should the run directory be deleted when the run aborts, and who pays for the disk?
`;

/** A template carrying a token no driver fills — the `{changelog-dir}` bug, made visible. */
function copyPromptsWithLeftoverToken(dir) {
  fs.cpSync(path.join(REPO, 'scripts', 'prompts'), dir, { recursive: true });
  const victim = path.join(dir, 'planner-idea-first.md');
  fs.appendFileSync(victim, '\nWrite the summary to `{changelog_dir}` when done.\n');
  return dir;
}

function readOnlyDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwritable-'));
  fs.chmodSync(dir, 0o500);
  return dir;
}

// ---- AC-P4-1 ---------------------------------------------------------------

// The default policy is the P3 pipeline with a label on it. Nothing about the human path
// may have moved: same gates, same order, same routing.
function p4_policy_human_default() {
  assert.deepEqual(POLICIES, [POLICY.HUMAN, POLICY.AUTO]);
  const run = runScenario(SCENARIOS['docs-skip']);
  assert.equal(run.error, null, `run failed: ${run.error}`);

  const asked = askUserSteps(run.steps);
  assert.ok(asked.length >= 3, `expected at least three gates for a person, got ${asked.length}`);
  for (const step of asked) {
    assert.equal(step.action.policy, POLICY.HUMAN, 'a gate must say which policy produced it');
    assert.equal(typeof step.action.auto?.choice, 'string', 'the auto preview must name a choice');
    assert.ok(step.action.auto.reason.length > 10, 'the auto preview must explain itself');
  }

  // The preview is a courtesy, not a replacement: the gate still stops for the person.
  assert.deepEqual(
    skeleton(run.steps),
    ['run:planner', 'gate:plan_approval', 'run:coder', 'run:qa-reviewer', 'gate:review_approval',
      'run:test-writer', 'run:docs-writer', 'gate:docs_sync', 'done'],
  );
  assert.equal(stateOf(run.runDir).policy, POLICY.HUMAN, 'the policy must persist with the run');
}

// ---- AC-P4-2 ---------------------------------------------------------------

// Handoffs only, no answers: under `auto` nobody is asked, so a script that supplied
// answers would be testing the harness rather than the policy.
const AUTO_IDEAL = [
  { handoff: 'planner', payload: { ...SURE } },
  { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
  { handoff: 'qa-reviewer', payload: { ...SURE } },
  { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass', test_files: ['tests/a.test.mjs'] } },
  { handoff: 'docs-writer', payload: { ...SURE, changelog: 'docs/changes/20260101-widget.md' } },
];

// The same run with one document the docs-writer could not grade, so `docs_sync` fires
// under both policies and AC-P4-12 has a gate to compare.
const AUTO_DOCS = [
  ...AUTO_IDEAL.slice(0, 4),
  { artifact: RUN_FILES.DOCS_UPDATES, text: pendingDocsAudit() },
  { handoff: 'docs-writer', payload: { ...SURE, docs_pending: ['docs/design.md'] } },
];

function p4_auto_ideal_run() {
  const run = runScenario(AUTO_IDEAL, { policy: POLICY.AUTO });
  assert.equal(run.error, null, `run failed: ${run.error}`);
  assert.equal(askUserSteps(run.steps).length, 0, 'auto must never ask');
  for (const agent of Object.values(STAGES)) {
    assert.equal(invokeCount(run.steps, agent), 1, `${agent} ran more than once under a clean auto run`);
  }
  assert.equal(run.steps.at(-1).action.action, ACTIONS.DONE);
  assert.equal(stateOf(run.runDir).policy, POLICY.AUTO);
  // The plan fixture carries a [VERIFY] question; only [BLOCKING] stops an auto run.
  const trail = eventsOf(run.runDir);
  assert.ok(trail.some((e) => e.gate === GATE_ID.plan_approval && e.answer === OPTION.APPROVE));
}

// ---- AC-P4-3 ---------------------------------------------------------------

function p4_auto_sendback_once() {
  const run = runScenario(
    [
      { handoff: 'planner', payload: { ...SURE } },
      { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
      { artifact: RUN_FILES.REVIEW_FINDINGS, text: REVIEW_WITH_FINDINGS },
      { handoff: 'qa-reviewer', payload: { ...SURE } },
      // The fix goes back out; the reviewer is run again on the same footing and finds
      // the same two things. The artifact is re-written because the run directory is
      // what the policy reads, and a second round with the first round's file would be
      // the same finding twice by construction rather than a reviewer disagreeing twice.
      { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] }, why: 'second pass applied both findings' },
      { artifact: RUN_FILES.REVIEW_FINDINGS, text: REVIEW_WITH_FINDINGS },
      { handoff: 'qa-reviewer', payload: { ...SURE }, why: 'second review, same two findings' },
    ],
    { policy: POLICY.AUTO },
  );

  assert.equal(invokeCount(run.steps, STAGES.CODER), 2, 'auto owes exactly one send-back to the coder');
  const last = run.steps.at(-1).action;
  assert.equal(last.action, ACTIONS.ABORT, `expected an abort, got ${JSON.stringify(last)}`);
  assert.match(last.reason, /review_approval/, 'the abort must name the gate');
  assert.match(last.reason, /run\.mjs:42/, 'the abort must quote the finding it refused to loop on');
  assert.equal(stateOf(run.runDir).auto_sends.review_approval, AUTO_SEND_CAP);

  const decided = eventsOf(run.runDir).filter((e) => e.gate === GATE_ID.review_approval);
  assert.equal(decided.length, 2, 'both the send-back and the abort belong in the trail');
  assert.equal(decided[0].answer, OPTION.FIX);
  assert.equal(decided[1].answer, OPTION.ABORT);
}

// Coverage advice is not a finding. The reviewer's verdict was clean, the notes were for the
// test-writer, and the coder is forbidden to edit `tests/` — so a policy that read those
// bullets as "3 finding(s) open" sent work to the one agent that could not do it, got
// `files_touched: []` back, and then reported the coder for doing nothing. Found by the first
// real pi run (examples/…/run-20261031-122047), guarded here.
function p4_clean_review_notes_are_not_findings() {
  const run = runScenario(
    [
      { handoff: 'planner', payload: { ...SURE } },
      { handoff: 'coder', payload: { ...SURE, files_touched: ['wordcount.py'] } },
      { artifact: RUN_FILES.REVIEW_FINDINGS, text: REVIEW_CLEAN_WITH_NOTES },
      { handoff: 'qa-reviewer', payload: { ...SURE } },
    ],
    { policy: POLICY.AUTO },
  );

  assert.equal(invokeCount(run.steps, STAGES.CODER), 1, 'a clean review owes the coder no second round');
  const gate = eventsOf(run.runDir).find((e) => e.gate === GATE_ID.review_approval);
  assert.equal(gate.answer, OPTION.APPROVE, `clean review must approve, got ${JSON.stringify(gate)}`);
  assert.ok(!/finding\(s\) open/.test(gate.interpretation), `notes must not be counted: ${gate.interpretation}`);

  const last = run.steps.at(-1).action;
  assert.equal(last.action, ACTIONS.INVOKE_AGENT);
  assert.equal(last.agent, STAGES.TEST_WRITER, 'the notes belong to the test-writer, and the run continues there');
}

// ---- AC-P4-4 ---------------------------------------------------------------

function p4_auto_blocking_plan() {
  const run = runScenario(
    [
      { artifact: RUN_FILES.PLAN, text: PLAN_WITH_BLOCKING },
      { handoff: 'planner', payload: { ...SURE } },
    ],
    { policy: POLICY.AUTO },
  );
  const last = run.steps.at(-1).action;
  assert.equal(last.action, ACTIONS.ABORT);
  assert.match(last.reason, /BLOCKING/);
  assert.match(last.reason, /who pays for the disk/, 'the abort must quote the blocking item');
  assert.equal(invokeCount(run.steps, STAGES.CODER), 0, 'a blocking question must stop the run before the coder');

  // ...and the same policy wave a [VERIFY] item through, because that tag means "check
  // it later", not "stop".
  const verifyOnly = runScenario(AUTO_IDEAL, { policy: POLICY.AUTO });
  assert.equal(verifyOnly.steps.at(-1).action.action, ACTIONS.DONE);
}

// ---- AC-P4-5 ---------------------------------------------------------------

function p4_auto_no_guessing() {
  // Live: a coder that says it does not know is the clearest case of a gate whose answer
  // is a judgement, and `auto` has no rule that would not invent one.
  const unsure = runScenario(
    [
      { handoff: 'planner', payload: { ...SURE } },
      { handoff: 'coder', payload: { status: 'done', certainty: 'dont-know', concern: 'two call sites disagree about who closes the handle' } },
    ],
    { policy: POLICY.AUTO },
  );
  const last = unsure.steps.at(-1).action;
  assert.equal(last.action, ACTIONS.ABORT);
  assert.match(last.reason, new RegExp(GATE_ID.coder_unsure), 'the abort must name the gate');
  assert.match(last.reason, /coder\.md/, 'the abort must point at the artifact a person would read');

  // P5's real pi run found the reason arguing with itself: the policy abstained, the machine
  // read that abstention as an invalid gate label, and both sentences landed in one line. One
  // reason, no contradiction — and it says what the human is being asked to choose between.
  assert.ok(
    !/not one of its options/.test(last.reason),
    `an abstention must not be reported as an invented label: ${last.reason}`,
  );
  assert.match(last.reason, /the answer had to be one of/, 'the abort must show the options it would not guess among');
  for (const option of GATES[GATE_ID.coder_unsure].options) {
    assert.ok(last.reason.includes(option), `the abort must list the real option "${option}"`);
  }

  // F-10 — and the record must not contradict it. The abstention used to be written as
  // `"answer":"Abort"`, a legal label at this gate, so anyone auditing events.jsonl alone read a
  // machine that gave up as a decision somebody made. The route is still abort; the line says no
  // person and no rule chose it.
  const trail = eventsOf(unsure.runDir).filter((e) => e.gate === GATE_ID.coder_unsure);
  assert.ok(trail.length, 'the abstention belongs in the trail');
  assert.ok(trail.some((l) => l.abstained === true), 'the trail must name the abstention as such');
  for (const line of trail) {
    // The emitter drops a null `answer`, so "no option was chosen" is exactly "no answer key".
    assert.ok(!('answer' in line), `an abstention must record no option: ${JSON.stringify(line)}`);
    assert.match(String(line.interpretation), /no rule for gate/, 'and say why the run stopped');
  }

  // R-P4-6 shows a human what `auto` would have done at their gate. Where auto has no rule, that
  // preview must not appear as an option the person was offered.
  const humanRun = runScenario(
    [
      { handoff: 'planner', payload: { ...SURE } },
      // A human has to clear the plan gate first; `auto` cleared it on its own in the run above.
      { answer: OPTION.APPROVE },
      { handoff: 'coder', payload: { status: 'done', certainty: 'dont-know', concern: 'two call sites disagree about who closes the handle' } },
    ],
    { policy: POLICY.HUMAN },
  );
  // F-8, the other half: an abstention parks, it does not end. A policy that gave up at three
  // in the morning must leave a gate a person can answer over coffee; marking that terminal
  // would throw away the run the abstention was meant to hand over.
  const parked = drive('status', { run: unsure.runDir, cwd: unsure.cwd }).json;
  assert.equal(parked.status, RUN_STATUS.RUNNING, 'a parked run is still a run a person can continue');
  assert.equal(parked.gate?.name, GATE_ID.coder_unsure, 'with its gate still standing');

  const shown = humanRun.steps.map((s) => s.action).find((a) => a.gate === GATE_ID.coder_unsure);
  assert.ok(shown, 'a human run must reach the coder_unsure gate');
  assert.equal(shown.auto?.abstained, true, 'the preview must say auto abstained');
  assert.equal(shown.auto?.choice ?? null, null, 'an abstaining preview must not name an option');

  // Unit: the gates a scripted run cannot reach, plus one that does not exist. A gate
  // invented by a future phase must abort rather than fall through to a default.
  for (const id of [GATE_ID.rework_cap, GATE_ID.agent_output_invalid, GATE_ID.coder_unsure, 'coder_user_fix', 'a_gate_invented_next_phase']) {
    const decision = policyAuto.resolve({ id, stage: STAGES.CODER, artifact: 'coder.md', problems: [], findings: [] });
    assert.equal(decision.choice, OPTION.ABORT, `${id} must abort under auto`);
    assert.match(decision.reason, new RegExp(id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${id} must be named in its own abort`);
    assert.match(decision.reason, /coder\.md/, `${id} must name the artifact`);
  }

  // The human policy abstains on everything, which is the same statement from the other
  // side: it never produces a choice for the machine to run with.
  const human = policyHuman.resolve({ id: GATE_ID.plan_approval, stage: STAGES.PLANNER });
  assert.equal(human.choice, null);
  assert.match(human.reason, /user/);
}

// ---- AC-P4-6 ---------------------------------------------------------------

function p4_auto_docs_sync() {
  const run = runScenario(
    [
      { handoff: 'planner', payload: { ...SURE } },
      { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
      { handoff: 'qa-reviewer', payload: { ...SURE } },
      { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass' } },
      // The docs-writer leaves one document it could not grade — the pending case.
      { handoff: 'docs-writer', payload: { ...SURE, docs_pending: ['docs/design.md'] } },
    ],
    { policy: POLICY.AUTO },
  );

  assert.equal(askUserSteps(run.steps).length, 0, 'docs_sync must not stop an unattended run');
  const last = run.steps.at(-1).action;
  assert.equal(last.action, ACTIONS.DONE, `expected done, got ${JSON.stringify(last)}`);

  const decided = eventsOf(run.runDir).find((e) => e.gate === GATE_ID.docs_sync);
  assert.ok(decided, 'the policy resolution belongs in events.jsonl');
  assert.equal(decided.answer, OPTION.SKIP, 'R-P4-2 settles docs_sync as Skip');
  assert.match(String(decided.policy), /auto/);
  assert.match(String(decided.interpretation), /docs\/design\.md/, 'the skipped document must be named');
}

// ---- AC-P4-7 ---------------------------------------------------------------

function p4_config_resolution() {
  const host = hostCwd();
  const config = resolveConfig({ root: host, env: {} });

  // Install-side keys follow the driver; project-side keys follow the project.
  assert.ok(config.values.promptsDir.startsWith(REPO), `promptsDir ${config.values.promptsDir} must resolve to the checkout`);
  assert.ok(config.values.agentsDir.startsWith(REPO), 'agentsDir must resolve to the checkout, not the cwd');
  assert.ok(config.values.workflowDir.startsWith(host), 'workflowDir must resolve to the project being run');

  // A leftover placeholder is fatal, and fatal at startup, naming the key.
  assert.throws(
    () => resolveConfig({ root: host, env: { FORGE_WORKFLOW_DIR: '{workflow-dir}' } }),
    (err) => err instanceof ConfigError && /FORGE_WORKFLOW_DIR/.test(err.message),
    'a placeholder value must fail by name',
  );

  // Same claim through the CLI, where it matters: nothing may be created before the check.
  const brokenHost = hostCwd();
  const broken = startRun(brokenHost, 'build a widget', [], { FORGE_WORKFLOW_DIR: '{workflow-dir}' });
  assert.equal(broken.runDir, null, 'a placeholder config must not create a run directory');
  assert.equal(broken.res.json?.action, ACTIONS.ERROR);
  assert.match(broken.res.json.error, /FORGE_WORKFLOW_DIR/);
  assert.deepEqual(fs.readdirSync(brokenHost), [], 'startup validation must run before anything is written');

  // The override works as well as it fails.
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-'));
  const overrideHost = hostCwd();
  const started = startRun(overrideHost, 'build a widget', [], { FORGE_WORKFLOW_DIR: elsewhere });
  assert.ok(started.runDir, 'FORGE_WORKFLOW_DIR must place the run directory');
  assert.ok(started.runDir.startsWith(elsewhere));
}

// ---- AC-P4-8 ---------------------------------------------------------------

function p4_doctor_pass() {
  const res = drive('doctor', { cwd: REPO });
  assert.equal(res.status, 0, `doctor exited ${res.status}: ${res.stdout}${res.stderr}`);
  assert.equal(res.json.status, 'ok');
  const names = res.json.checks.map((c) => c.name);
  for (const check of Object.values(DOCTOR_CHECKS)) {
    assert.ok(names.includes(check), `doctor must report the "${check}" check`);
  }
  assert.deepEqual(res.json.failures, []);
  // Every check says what it looked at, so the output is usable without reading source.
  for (const check of res.json.checks) {
    assert.ok(String(check.detail).length > 5, `${check.name} reported no detail`);
  }
}

// ---- AC-P4-9 ---------------------------------------------------------------

function p4_doctor_fail() {
  const host = hostCwd();
  const emptyAgents = fs.mkdtempSync(path.join(os.tmpdir(), 'no-agents-'));
  const prompts = copyPromptsWithLeftoverToken(fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-')));
  const unwritable = process.getuid?.() === 0 ? null : readOnlyDir();

  const env = {
    FORGE_AGENTS_DIR: emptyAgents,
    FORGE_PROMPTS_DIR: prompts,
    ...(unwritable ? { FORGE_WORKFLOW_DIR: path.join(unwritable, 'runs') } : {}),
  };

  const res = drive('doctor', { cwd: host, env });
  assert.equal(res.status, 1, `a broken install must exit 1: ${res.stdout}`);
  assert.equal(res.json.status, 'fail');
  const failed = res.json.checks.filter((c) => !c.ok).map((c) => c.name);
  assert.ok(failed.includes(DOCTOR_CHECKS.AGENTS), 'missing agents must fail');
  assert.ok(failed.includes(DOCTOR_CHECKS.TEMPLATES), 'a leftover token must fail');
  if (unwritable) assert.ok(failed.includes(DOCTOR_CHECKS.WORKFLOW_DIR), 'an unwritable run dir must fail');

  const agentsCheck = res.json.checks.find((c) => c.name === DOCTOR_CHECKS.AGENTS);
  assert.match(agentsCheck.detail, /planner|coder/, 'the agents check must name what is missing');
  const tokenCheck = res.json.checks.find((c) => c.name === DOCTOR_CHECKS.TEMPLATES);
  assert.match(tokenCheck.detail, /changelog_dir|planner-idea-first/, 'the template check must name the file and token');

  // The same tree refuses to start a run, and leaves no run directory behind.
  const before = fs.existsSync(env.FORGE_WORKFLOW_DIR || path.join(host, 'docs'))
    ? fs.readdirSync(env.FORGE_WORKFLOW_DIR || path.join(host, 'docs'), { recursive: true }).length
    : 0;
  const started = startRun(host, 'build a widget', [], env);
  assert.equal(started.res.json?.action, ACTIONS.ERROR);
  assert.match(started.res.json.error, /not ready to run a pipeline/);
  assert.match(started.res.json.error, /doctor/);
  assert.equal(started.runDir, null, 'an unhealthy install must create nothing');
  const after = fs.existsSync(env.FORGE_WORKFLOW_DIR || path.join(host, 'docs'))
    ? fs.readdirSync(env.FORGE_WORKFLOW_DIR || path.join(host, 'docs'), { recursive: true }).length
    : 0;
  assert.equal(after, before, 'the refusal must not leave a half-made run directory');

  // A partially copied install — the failure the nightly worktree actually hits — dies
  // at import. Non-zero, and the missing module is named. Checked separately because a
  // missing module takes the whole driver down, doctor included.
  const partial = fs.mkdtempSync(path.join(os.tmpdir(), 'partial-install-'));
  fs.cpSync(path.join(REPO, 'scripts'), path.join(partial, 'scripts'), { recursive: true });
  fs.rmSync(path.join(partial, 'scripts', 'forge', 'policy-auto.mjs'));
  const crashed = spawnSync(process.execPath, [path.join(partial, 'scripts', 'forge-driver.mjs'), 'doctor'], {
    cwd: host,
    encoding: 'utf8',
  });
  assert.notEqual(crashed.status, 0);
  assert.match(`${crashed.stderr}${crashed.stdout}`, /policy-auto/, 'a missing module must be named');
}

// ---- AC-P4-10 --------------------------------------------------------------

/**
 * The retired orchestrator must stay retired, and the harness must stay thin.
 *
 * `p4_nightly_argv_contract` and the four `nightly` greps below this guard's first line are gone
 * (M4): they read `scripts/nightly/nightly-forge.sh`, which is no longer this project's file, and
 * their witnesses live in https://github.com/PazsitZ/nightly — `tests/nightly/guards.test.mjs` at
 * the driver-call seam, and `tests/nightly/contract.test.mjs` for the argv shape. What remains here
 * is forge's own tree hygiene plus the report-render block, whose successor (`src/report.mjs`) does
 * not exist yet: that half leaves with `R9`, not with `M4`.
 */
function p4_nightly_thin_runner() {
  // No live surface mentions the retired orchestrator. History in docs/ keeps its
  // wording — append-only history is not a reference.
  const banned = ['forge-legacy-autopilot', 'gate\\.sh', 'commands/forge-autopilot'];
  for (const dir of ['scripts', 'commands', 'agents', 'skills', 'hooks']) {
    // grep exits 1 when it finds nothing, which is the pass condition here.
    const hit = spawnSync('grep', ['-rlE', banned.join('|'), dir], { cwd: REPO, encoding: 'utf8' });
    assert.equal(hit.stdout.trim(), '', `${dir} still references a retired orchestrator: ${hit.stdout}`);
  }
  assert.ok(!fs.existsSync(path.join(REPO, 'scripts', 'nightly', 'gate.sh')), 'gate.sh must be gone');
  assert.ok(!fs.existsSync(path.join(REPO, 'commands', 'forge-autopilot.md')), 'the autopilot command must be gone');


  // report.py renders a run directory the harness produced, through the driver's parser.
  const run = runScenario(AUTO_IDEAL, { policy: POLICY.AUTO });
  const rendered = spawnSync(
    'python3',
    [
      '-c',
      `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("report", ${JSON.stringify(path.join(REPO, 'scripts', 'nightly', 'report.py'))})
report = importlib.util.module_from_spec(spec); spec.loader.exec_module(report)
from pathlib import Path
result = report.collect({"id": "S1", "title": "auto run", "branch": "nightly/S1",
                         "verdict": "complete", "run_dir": ${JSON.stringify(path.relative(runProjectRoot(run.runDir), run.runDir))}}, Path(${JSON.stringify(runProjectRoot(run.runDir))}))
print(json.dumps({"stages": result["stages"], "policy": result["policy"],
                  "gates": [g["gate"] + ":" + g["answer"] + ":" + g["by"] for g in result["gates"]],
                  "render": report.story_section(result, None, "2026-01-01")}))
`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(rendered.status, 0, `report.py failed on a harness run: ${rendered.stderr}${rendered.stdout}`);
  const out = JSON.parse(rendered.stdout);
  assert.deepEqual(out.stages, Object.values(STAGES), 'every stage the harness ran must appear');
  assert.equal(out.policy, POLICY.AUTO, 'the report must read the policy from the trail');
  assert.ok(out.gates.some((g) => g.startsWith('plan_approval:') && g.endsWith(':auto')));
  assert.match(out.render.join('\n'), /Policy: auto/);

  const report = fs.readFileSync(path.join(REPO, 'scripts', 'nightly', 'report.py'), 'utf8');
  assert.doesNotMatch(report, /autopilot-gates\.log/, 'the private gate log is gone');
  assert.match(report, /handoff_json\.mjs/, 'the report must read handoffs through the adapter');
}

// ---- AC-P4-11 --------------------------------------------------------------

function p4_tool_guard() {
  const tracked = spawnSync('git', ['ls-files', '--error-unmatch', 'hooks/tool_guard.py'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(tracked.status, 0, 'hooks/tool_guard.py must be tracked');

  // The settings file that registered this hook moved to the nightly harness at M4, which renders an
  // absolute copy per night instead of shipping one. The rule is witnessed there, at a stronger seam
  // than a parsed sample ever was: tests/nightly/host-guards.test.mjs boots a real night and reads the
  // guard path back out of the settings file the night handed the host, and
  // tests/nightly/guard-frontends.test.mjs pins the shipped template's matcher, its single hook, and
  // the placeholder path.

  const guard = path.join(REPO, 'hooks', 'tool_guard.py');
  const check = (cmd) => spawnSync('python3', [guard, '--check', cmd], { cwd: REPO, encoding: 'utf8' });

  for (const cmd of ['git push --force origin main', 'rm -rf /', 'git clean -fd', 'sudo rm -rf /var', 'git reset --hard']) {
    const res = check(cmd);
    assert.equal(res.status, 2, `"${cmd}" must be blocked, got exit ${res.status}`);
    assert.ok(res.stderr.trim().length > 10, `"${cmd}" was blocked without a reason`);
  }
  for (const cmd of ['git status', 'git commit -m "work"', 'git push --force-with-lease origin nightly/S1']) {
    const res = check(cmd);
    assert.equal(res.status, 0, `"${cmd}" must be allowed: ${res.stderr}`);
  }

  // A write outside the project is the other half of the guard.
  const payload = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: '/etc/passwd' } });
  const outside = spawnSync('python3', [guard], { cwd: REPO, input: payload, encoding: 'utf8' });
  assert.equal(outside.status, 2, 'a write outside the project root must be blocked');
}

// ---- AC-P4-12 --------------------------------------------------------------

// The property the whole phase exists to protect: one machine, two answer sources. The
// human run answers each gate with exactly what the preview said the policy would choose,
// so the only permitted difference is *where* the run paused.
function p4_single_machine_property() {
  const auto = runScenario(AUTO_DOCS, { policy: POLICY.AUTO });
  assert.equal(auto.error, null, `auto run failed: ${auto.error}`);

  // Read the choices the policy makes, then have a human host make the same ones.
  const choices = eventsOf(auto.runDir)
    .filter((e) => e.gate)
    .map((e) => ({ gate: e.gate, answer: e.answer }));
  assert.ok(choices.length >= 3, 'expected the policy to resolve several gates');

  const human = runScenario(
    [
      { handoff: 'planner', payload: { ...SURE } },
      { answer: OPTION.APPROVE },
      { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
      { handoff: 'qa-reviewer', payload: { ...SURE } },
      { answer: OPTION.APPROVE },
      { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass' } },
      { artifact: RUN_FILES.DOCS_UPDATES, text: pendingDocsAudit() },
      { handoff: 'docs-writer', payload: { ...SURE, docs_pending: ['docs/design.md'] } },
      { answer: OPTION.SKIP },
    ],
    { policy: POLICY.HUMAN },
  );

  assert.equal(human.error, null, `human run failed: ${human.error}`);
  assert.equal(askUserSteps(human.steps).length, choices.length, 'every policy gate must be a gate for the human');
  assert.deepEqual(
    collapse(skeleton(human.steps).filter((step) => !step.startsWith('gate:'))),
    collapse(skeleton(auto.steps)),
    'the two policies routed differently',
  );

  const humanChoices = askUserSteps(human.steps).map((step) => step.action.auto.choice);
  assert.deepEqual(
    humanChoices,
    choices.map((c) => c.answer),
    'the preview shown to the human must match what the policy actually decided',
  );
  assert.equal(human.steps.at(-1).action.action, ACTIONS.DONE);
  assert.equal(auto.steps.at(-1).action.action, ACTIONS.DONE);
}

// [F-23] Night 3's summary made "the repo is now internally inconsistent" the thing to look at
// first, because it was handed `docs_pending: [6 files]` with no reason attached. The reason was in
// the trail — the `Why` column just never read it — and the summariser was told to name the most
// likely cause of anything odd. So: put the policy's own words in the table, put the gate decisions
// in the digest, and tell the summariser which oddities are the design working.
function p4_report_explains_an_auto_skip() {
  const run = runScenario(AUTO_DOCS, { policy: POLICY.AUTO });
  assert.equal(run.error, null, `run failed: ${run.error}`);

  // Two calls, so a missing summary_prompt() does not hide the table failure behind a traceback.
  const load = `
import importlib.util, json
from pathlib import Path
spec = importlib.util.spec_from_file_location("report", ${JSON.stringify(path.join(REPO, 'scripts', 'nightly', 'report.py'))})
report = importlib.util.module_from_spec(spec); spec.loader.exec_module(report)
result = report.collect({"id": "S1", "title": "auto docs run", "branch": "nightly/S1",
                         "verdict": "complete",
                         "run_dir": ${JSON.stringify(path.relative(runProjectRoot(run.runDir), run.runDir))}},
                        Path(${JSON.stringify(runProjectRoot(run.runDir))}))
`;
  const py = (body) => {
    const done = spawnSync('python3', ['-c', load + body], { encoding: 'utf8' });
    assert.equal(done.status, 0, `report.py failed: ${done.stderr}${done.stdout}`);
    return done.stdout;
  };

  const section = JSON.parse(py('print(json.dumps(report.story_section(result, None, "2026-01-01")))')).join('\n');

  // The human table first: a decided gate must show why it was decided.
  const row = section.split('\n').find((line) => line.includes('| docs_sync |'));
  assert.ok(row, `the docs_sync decision belongs in the gate table:\n${section}`);
  assert.match(row, /living docs to the user/,
    `the Why column must carry the policy's own words, not an em dash: ${row}`);
  assert.match(row, /docs\/design\.md/, 'and name the document it is handing over');

  // Then the brief the summariser is actually sent.
  const prompt = py('print(report.summary_prompt([result]))');
  assert.match(prompt, /"gates"/, 'the summariser must see the gate decisions');
  assert.match(prompt, /living docs to the user/, 'and the policy reason behind each one');
  assert.match(prompt, /by design/, 'with the note that an auto Skip is the design working');
  assert.match(prompt, /follow-up work, never as a defect/, 'and where a pending list belongs');
  assert.ok(prompt.indexOf('How to read the record') < prompt.indexOf('```json'),
    'the notes must precede the record they explain');
}

// ---- the verdicts that mean "stopped", not "failed" -------------------------

/**
 * A parked story, a story that hit a ceiling, and a story whose host never answered are not the story's own
 * failure, and the morning reader has to be able to tell them apart from the mark alone. `VERDICT_MARK.get(…,
 * "?")` is the hazard: an unlisted verdict does not raise, it prints a question mark, so a renderer that stopped
 * keeping up and a night full of waiting stories look identical from the table.
 *
 * The verdict vocabulary is nightly's (`src/contract.mjs`, `VERDICT`); this dict is a mirror of it that exists
 * only because the report still lives here. Both go at `R9`, when nightly's own `src/report.mjs` replaces this
 * file — which is also why this guard asserts rendering rather than re-listing the enum.
 */
function p4_report_marks_a_waiting_verdict() {
  const py = `
import importlib.util, json
spec = importlib.util.spec_from_file_location("report", ${JSON.stringify(path.join(REPO, 'scripts', 'nightly', 'report.py'))})
report = importlib.util.module_from_spec(spec); spec.loader.exec_module(report)

def story(v):
    return {"id": "S-" + v, "title": "the " + v + " story", "branch": "nightly/S-" + v, "verdict": v,
            "reason": "stopped, not failed", "policy": "auto", "stages": ["planner"], "gates": [],
            "test_result": None, "diffstat": None, "cost_usd": None, "duration_s": 0,
            "run_dir": None, "commits": [], "blocking": [], "docs_pending": [], "files_touched": []}

vs = ["parked", "budget", "host-error"]
# The lists cross the boundary as JSON arrays and are joined in JavaScript. A "\\n" written into a Python source
# string inside a JS template literal is a real newline by the time Python sees it, and the string literal breaks.
print(json.dumps({
    "table": report.summary_table([story(v) for v in vs], "2026-01-01"),
    "pages": report.story_section(story(vs[0]), None, "2026-01-01")
        + report.story_section(story(vs[1]), None, "2026-01-01")
        + report.story_section(story(vs[2]), None, "2026-01-01"),
}))
`;
  const done = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.equal(done.status, 0, `report.py failed on the waiting verdicts: ${done.stderr}${done.stdout}`);
  const out = JSON.parse(done.stdout);
  const table = out.table.join('\n');
  const pages = out.pages.join('\n');

  for (const [verdict, mark] of [['parked', '⏸'], ['budget', '¤'], ['host-error', '⚠']]) {
    assert.ok(table.includes(`${mark} ${verdict}`),
      `the summary row for ${verdict} must carry ${mark}, not a question mark:
${table}`);
    assert.ok(pages.includes(`${mark} ${verdict}`),
      `the story page for ${verdict} must carry the same mark, so the two views never disagree:
${pages}`);
  }
  assert.ok(!/\?\s(parked|budget|host-error)/.test(table),
    `a waiting verdict rendered as "?" is the silent failure this guard exists for:
${table}`);

  // The three must also stay distinguishable from each other. A cleanup that gives them one shared glyph would
  // still satisfy "not ?", and the reader would be back to guessing whether to resume, retry or restart the host.
  const marks = ['⏸', '¤', '⚠'];
  assert.equal(new Set(marks).size, 3, 'the three marks must be three glyphs');
  for (const m of marks) {
    assert.notEqual(m, VERDICT_MARK_FALLBACK, `none of them may be the "?" fallback`);
  }
}

const VERDICT_MARK_FALLBACK = '?';

/** A run directory is always <project>/docs/workflow/run-<ts>; report.py wants the project. */
function runProjectRoot(runDir) {
  return path.resolve(path.dirname(runDir), '..', '..');
}

function pendingDocsAudit() {
  return `# docs-updates

run: fixture
changelog: docs/changes/20260101-fixture.md

## modified

### README.md

- grade: sure
- lines: 3 (replaced)
- change: fixture entry
- why: contract requires the section

## pending — needs user decision

### docs/design.md

- grade: needs user input
- question: should the gate list block-seam decisions too, or stay with validation?

## skipped

| Document | Reason |
|---|---|
| docs/changelog/20260101-older.md | append-only history |

## design doc

source: docs/design.md
fulfilled: yes
grade: sure
status: draft → final
archived: docs/archive/design.md
`;
}

// ---- registration ----------------------------------------------------------

const LANDED = {
  p4_policy_human_default: ['AC-P4-1', p4_policy_human_default],
  p4_auto_ideal_run: ['AC-P4-2', p4_auto_ideal_run],
  p4_auto_sendback_once: ['AC-P4-3', p4_auto_sendback_once],
  p4_auto_blocking_plan: ['AC-P4-4', p4_auto_blocking_plan],
  p4_auto_no_guessing: ['AC-P4-5', p4_auto_no_guessing],
  p4_clean_review_notes_are_not_findings: ['AC-P4-3', p4_clean_review_notes_are_not_findings],
  p4_auto_docs_sync: ['AC-P4-6', p4_auto_docs_sync],
  p4_config_resolution: ['AC-P4-7', p4_config_resolution],
  p4_doctor_pass: ['AC-P4-8', p4_doctor_pass],
  p4_doctor_fail: ['AC-P4-9', p4_doctor_fail],
  p4_nightly_thin_runner: ['AC-P4-10', p4_nightly_thin_runner],
  // N-B2, F-16, F-17, F-18, F-19, F-22 and the AC-P4-10 argv contract drove or read
  // `scripts/nightly/nightly-forge.sh`. That harness moved to
  // https://github.com/PazsitZ/nightly at M4, and its guards moved with it — assertion for
  // assertion, mapped and counted in that repo's docs/todo/host-as-dependency-design.md
  // ("M4 pre-flight") before any name was retired. What the driver still owes a witness for is
  // the report render, below, which leaves at R9.
  p4_tool_guard: ['AC-P4-11', p4_tool_guard],
  p4_single_machine_property: ['AC-P4-12', p4_single_machine_property],
  p4_report_explains_an_auto_skip: ['F-23', p4_report_explains_an_auto_skip],
  // The verdict vocabulary belongs to nightly; the report that has to render it lives here until R9.
  p4_report_marks_a_waiting_verdict: ['R7', p4_report_marks_a_waiting_verdict],
};

for (const [name, [ac, fn]] of Object.entries(LANDED)) {
  test(`${name} [${ac}]`, fn);
}

// ---- the nightly loop, run for real (N-B2) ----------------------------------
//
// Deleted at M4, and the reason it was not a quiet delete: this section ran
// `scripts/nightly/nightly-forge.sh` against a throwaway repo, a driver stub that replayed a
// scripted action list, and a host stub that committed, and it was the only place the loop's
// verdicts, its per-story commit, its killed calls, its dry run, its base, and the shape of its
// record were proven end to end. Nine guards went: `p4_nightly_argv_contract` [AC-P4-10],
// `p4_nightly_loop_reaches_done` and `p4_nightly_loop_never_answers_a_gate` [N-B2],
// `p4_nightly_dry_run_changes_nothing` [F-16], `p4_nightly_report_names_its_base` [F-22],
// `p4_nightly_reports_killed_calls` [F-19], `p4_nightly_commits_the_storys_work` [F-17],
// `p4_nightly_measures_against_nightly_base` [F-18], and the whole of
// `p5_metered_cost_summed` [F-15] in `phase-5.test.mjs`.
//
// Each was mapped before it was dropped, and the mapping is the record: every assertion was
// matched to a witness in https://github.com/PazsitZ/nightly's `tests/nightly/`, and the two
// halves that had no witness there were written there first — `checkHost()` for a guarded pi
// night (the profile, not a loose variable, decides a night's requirements), and a
// `nightly.json` that cannot be read. One half is still owed and still held here:
// `p4_nightly_thin_runner`'s `runScenario` block above, which needs a real driver trail, not a
// stub. That is `R9`'s, with `p4_report_explains_an_auto_skip`.
//
// Why a mapping and not a rewrite: a retired name with no receiving assertion is a deleted
// guarantee. `npm test` cannot tell the difference, which is why the receiving side is also
// pinned by sabotage — `tests/nightly/tamper.sh` in that repo bites the moved harness and the
// Node modules that replaced it.
