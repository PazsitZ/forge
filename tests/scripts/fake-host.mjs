// Fake host for the forge driver — drives the REAL CLI, never imports it.
//
// The driver runs main() at load time and exports nothing, so every test goes
// through spawnSync. This module is the single place that knows how to:
//   - start a run and find the directory the driver created
//   - write a handoff file in either legal shape (bare JSON or fenced block)
//   - answer a gate
//   - misbehave, for the fault-injection map in the v2 test plan
//
// Later phases add scenarios on top of `runScenario`; nothing here encodes a
// pipeline rule — rules belong to scripts/forge/contract.mjs.
//
// Run: node --test tests/scripts/

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARTIFACTS, HANDOFF } from '../../scripts/forge/contract.mjs';
import { resolveConfig } from '../../scripts/forge/config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..');
const DRIVER = path.join(ROOT, 'scripts', 'forge-driver.mjs');

/**
 * Where a run directory lands for a project rooted at `cwd`. R-P4-7 moved this out of
 * the driver's source and into config, so the harness asks config rather than repeating
 * the path — a config change must move the tests, not silently split them in two.
 */
export function workflowDirFor(cwd, env) {
  // A rejected config is the outcome under test in AC-P4-7, so the harness reports "no run
  // directory" rather than throwing on the driver's behalf.
  try {
    return resolveConfig({ root: cwd, env: env ? { ...process.env, ...env } : process.env }).values.workflowDir;
  } catch {
    return null;
  }
}

/** The install-time placeholder, kept for transcripts of pre-bootstrap runs. */
export const WORKFLOW_TOKEN = '{workflow-dir}';

// ---- temp trees ----------------------------------------------------------

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-host-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

/** A fresh working directory for one scenario. Prefix keeps `/run-` detectable. */
export function hostCwd() {
  return fs.mkdtempSync(path.join(TMP_ROOT, 'host-'));
}

// ---- the only door to the driver -----------------------------------------

/**
 * Invoke the driver CLI.
 * @returns {{status: number|null, stdout: string, json: object|null}}
 */
export function drive(verb, opts = {}) {
  const argv = [verb];
  if (opts.args !== undefined) argv.push('--args', opts.args);
  if (opts.run !== undefined) argv.push('--run', opts.run);
  if (opts.response !== undefined) argv.push('--user-response', opts.response);
  for (const extra of opts.extraArgv || []) argv.push(extra);
  const res = spawnSync(process.execPath, [DRIVER, ...argv], {
    cwd: opts.cwd,
    // Config arrives through the environment exactly as nightly exports it (R-P4-7).
    // Without this, a scenario could only ever test the default configuration.
    env: opts.env ? { ...process.env, ...opts.env } : undefined,
    encoding: 'utf8',
    // Answers arrive on stdin exactly as a shell would hand them over: as bytes,
    // not as an argv element that went through quote removal (R-P1-6).
    input: opts.stdin,
  });
  let json = null;
  try {
    json = JSON.parse((res.stdout || '').trim());
  } catch {
    /* caller asserts on raw stdout */
  }
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', json };
}

// ---- handoff fixtures ----------------------------------------------------

// The narrative sections the contract validators read. `## state` carries
// `tests:` because SC-coder-4 requires it of every coder that finishes; the
// planner's `## did` carries a researcher bullet because SC-plan-7 requires the
// dispatch. A fixture that omits either fails a check that has nothing to do
// with the case under test.
const STATE_SECTION = `\n## state\n\n- files-touched: src/fixture.mjs\n- tests: not-run\n- open-issues: none\n`;

const NARRATIVE = (stage, why = 'fixture payload') =>
  `\n## did\n\n- performed the stage\n` +
  (stage === 'planner' ? '\n- researcher: how does the driver route? → contract.mjs, machine.mjs, gates.mjs\n' : '') +
  STATE_SECTION +
  `\n## why-handover\n\n${why}\n`;

// ---- artifact fixtures ---------------------------------------------------

// The files a stage is supposed to leave in the run directory, written to meet
// their contract. The handoff JSON says what a stage concluded; these files are
// what R-P2-1 checks it concluded from, so a fixture run that means to be clean
// has to produce them too — otherwise every clean scenario reads as defective.
// A scenario that wants a defective artifact writes its own (`writeArtifact`)
// before the handoff, since these are only filled in when absent.

const PLAN_FIXTURE = `# Plan\n
## Context\n\nA fixture plan for the harness scenarios.\n\n## Scope\n\n- scripts/forge/**\n\n## Reachability\n\n| Symbol | Read / called at | In scope? |\n|---|---|---|\n| routeAfterStage | scripts/forge/machine.mjs:236 | yes |\n\n## Hazards\n\nnone\n\n## Requirements\n\n1. Behave as the scenarios expect.\n\n## Implementation steps\n\n1. No change — fixture only.\n\n## Existing patterns to reuse\n\n- scripts/forge/contract.mjs\n\n## Out of scope\n\n- Anything outside the run directory.\n\n## Open questions\n\n- [VERIFY] the fixture stays aligned with the contract\n`;

const FINDINGS_FIXTURE = `# review findings\n\n## summary\n\noverall: clean\nfiles-reviewed: 2\n\n## per-file\n\n### scripts/forge/run.mjs\n\n- status: clean\n- needs-deeper-look: none\n\n### scripts/forge/machine.mjs\n\n- status: clean\n- needs-deeper-look: none\n`;

const DOCS_AUDIT_FIXTURE = `# docs-updates\n\nrun: fixture\nchangelog: docs/changes/20260101-fixture.md\n\n## modified\n\n### README.md\n\n- grade: sure\n- lines: 3 (replaced)\n- change: fixture entry\n- why: contract requires the section\n\n## pending — needs user decision\n\nnone\n\n## skipped\n\n| Document | Reason |\n|---|---|\n| docs/changelog/20260101-older.md | append-only history |\n\n## design doc\n\nsource: docs/design.md\nfulfilled: yes\ngrade: sure\nstatus: draft → final\narchived: docs/archive/design.md\n`;

// The same audit with one document the docs-writer could not grade. The entry
// names the document and grades it (AGENTS: `Grade: blocked` / `needs user
// input`), and the same path appears in the handoff's docs_pending — the
// cross-check calls the two inconsistent when they disagree.
const PENDING_DOCS_AUDIT = `# docs-updates\n\nrun: fixture\nchangelog: docs/changes/20260101-fixture.md\n\n## modified\n\n### README.md\n\n- grade: sure\n- lines: 3 (replaced)\n- change: fixture entry\n- why: contract requires the section\n\n## pending — needs user decision\n\n### docs/design.md\n\n- grade: needs user input\n- question: should the gate list block-seam decisions too, or stay with validation?\n\n## skipped\n\n| Document | Reason |\n|---|---|\n| docs/changelog/20260101-older.md | append-only history |\n\n## design doc\n\nsource: docs/design.md\nfulfilled: yes\ngrade: sure\nstatus: draft → final\narchived: docs/archive/design.md\n`;

const ARTIFACT_FIXTURES = {
  'plan.md': PLAN_FIXTURE,
  'review-findings.md': FINDINGS_FIXTURE,
  'docs-updates.md': DOCS_AUDIT_FIXTURE,
};

/** Write the contract-required artifacts of `stage` that are not present yet. */
export function writeStageArtifacts(runDir, stage) {
  const written = [];
  for (const name of ARTIFACTS[stage] || []) {
    const fixture = ARTIFACT_FIXTURES[name];
    if (!fixture) continue;
    const p = path.join(runDir, name);
    if (fs.existsSync(p)) continue;
    fs.writeFileSync(p, fixture, 'utf8');
    written.push(name);
  }
  return written;
}

// Values for the handoff fields the contract marks required, so a fixture can
// say only what a scenario is about. When a phase adds a required field, the
// missing entry names it instead of every fixture failing validation at once.
const FIELD_FIXTURES = {
  ts: () => '2026-01-01T00:00:00.000Z',
  status: () => 'done',
  log_path: (stage) => `logs/${stage}.md`,
  files_touched: () => ['src/fixture.mjs'],
  findings_path: () => 'review-findings.md',
  test_files: () => ['tests/fixture.test.mjs'],
  test_result: () => 'pass',
  changelog: () => 'docs/changes/20260101-fixture.md',
  docs_updated: () => ['README.md'],
  docs_pending: () => [],
  design_doc: () => 'docs/design.md',
  design_doc_status: () => 'final',
  design_doc_archived: () => 'docs/archive/design.md',
  audit_log: () => 'logs/audit.md',
  source_doc: () => 'docs/spec.md',
};

/**
 * A contract-complete payload for `stage`, with `overrides` on top.
 *
 * `certainty` is deliberately NOT filled in: an absent certainty is a case under
 * test (R-P1-2 normalises it to `unsure` so the run stops at a gate), and a
 * fixture generator that quietly supplies it would delete that case.
 */
export function handoffPayload(stage, overrides = {}) {
  const spec = HANDOFF[stage];
  if (!spec) return { ...overrides };
  const payload = {};
  for (const field of spec.required) {
    if (field === 'certainty' || field === 'agent') continue;
    if (overrides[field] !== undefined) continue;
    const make = FIELD_FIXTURES[field];
    if (!make) throw new Error(`no fixture value for required handoff field "${field}" — add one to FIELD_FIXTURES`);
    payload[field] = make(stage);
  }
  return { agent: stage, ...payload, ...overrides };
}

/**
 * Write `<runDir>/<stage>.md` in one of the shapes a real agent produces.
 *
 * `bare` is SC-handoff-1 as `agents/planner.md` specifies it: the JSON object,
 * a line containing only `---`, then narrative. `fenced` is the shape the agent
 * docs *show* in their template block. `yaml` is the shape nothing reads — a
 * front-matter block with no JSON at all, used to prove the driver reports a
 * defect instead of dying.
 *
 * Pass `defaults: false` for a payload that is supposed to be incomplete — the
 * defect-reporting scenarios need the fields to actually be missing.
 * Pass `artifacts: false` to keep the stage's other outputs absent, which is how
 * a scenario asks "what happens when the plan file is missing?".
 */
export function writeHandoff(runDir, stage, payload, { format = 'bare', defaults = true, artifacts = true, why = null } = {}) {
  if (artifacts) writeStageArtifacts(runDir, stage);
  const p = path.join(runDir, `${stage}.md`);
  const body = JSON.stringify(defaults ? handoffPayload(stage, payload || {}) : payload, null, 2);
  const text =
    format === 'bare'
      ? `${body}\n---\n${NARRATIVE(stage, why ?? undefined)}`
      : format === 'fenced'
        ? `# ${stage} handoff\n\n\`\`\`json\n${body}\n\`\`\`\n\n## did\n\n- performed the stage\n\n## why-handover\n\n${why ?? 'fixture payload'}\n`
        : format === 'yaml'
          ? `---\nagent: ${stage}\nstatus: done\ncertainty: sure\n---\n\n## did\n\n- performed the stage\n`
          : (() => { throw new Error(`unknown handoff fixture format "${format}"`); })();
  fs.writeFileSync(p, text, 'utf8');
  return p;
}

/** Write a narrative section only — exercises extractSection/deriveConcern. */
export function appendSection(runDir, stage, heading, text) {
  const p = path.join(runDir, `${stage}.md`);
  fs.appendFileSync(p, `\n## ${heading}\n\n${text}\n`, 'utf8');
  return p;
}

/** Touch a file the stage was supposed to produce, without a handoff. */
export function writeArtifact(runDir, name, text = 'fixture\n') {
  const p = path.join(runDir, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
  return p;
}

export function readState(runDir) {
  return JSON.parse(fs.readFileSync(path.join(runDir, '.forge-state.json'), 'utf8'));
}

// ---- run discovery -------------------------------------------------------

/**
 * Start a run and return its directory. The run lands in the configured workflow
 * directory under `cwd`; find it rather than recomputing the timestamp.
 */
export function startRun(cwd, args, extraArgv = [], env = undefined) {
  const res = drive('start', { args, cwd, extraArgv, env });
  const base = workflowDirFor(cwd, env);
  const entries = base && fs.existsSync(base) ? fs.readdirSync(base) : [];
  const runDir = entries.length ? path.join(base, entries.sort().at(-1)) : null;
  return { res, runDir, ts: runDir ? runDir.match(/run-(\d{8}-\d{6})/)?.[1] : null };
}

// ---- normalization -------------------------------------------------------

/**
 * Make a transcript comparable across machines and clock readings.
 * Only the two clock-derived values are rewritten; every other byte stands.
 */
export function normalize(value, ctx) {
  let s = JSON.stringify(value);
  if (ctx?.runDir) s = s.split(ctx.runDir).join('<RUN>');
  if (ctx?.ts) s = s.split(ctx.ts).join('<TS>');
  s = s.split(WORKFLOW_TOKEN).join('<WF>');
  return s;
}

// ---- scenario driver -----------------------------------------------------

/**
 * Run a scripted conversation against the driver and return the transcript.
 *
 * @param {Array} script  steps, each one of:
 *   { handoff: 'stage', payload, format, why }  write that stage's handoff
 *   { answer: 'text' }                      answer the open gate
 *   { artifact: 'name', text }              write a file, no handoff
 * @param {{args?: string, policy?: string|null}} [options] `policy` is R-P4-1: the
 *   gate policy the run starts under, passed exactly as a host passes it — a CLI
 *   flag, nothing injected. Every later call reads it back out of state, which is
 *   half of what the P4 scenarios are there to prove.
 *
 * @returns {{steps: object[], transcript: string, runDir: string|null, error: string|null}}
 */
export function runScenario(script, { args = 'build a widget', policy = null, env = undefined, cwd: cwdOverride = undefined } = {}) {
  // A run inside the repository is its own kind of test (AC-P5-6: does the pipeline leave
  // anything untracked behind it?), so the host directory is overridable. Nothing else changes.
  const cwd = cwdOverride || hostCwd();
  const started = startRun(cwd, args, policy ? ['--policy', policy] : [], env);
  const steps = [{ call: 'start', args, policy: policy || null, status: started.res.status, action: started.res.json }];
  const ctx = { runDir: started.runDir, ts: started.ts };

  if (!started.runDir) {
    return { steps, transcript: normalizeTranscript(steps, ctx), runDir: null, error: 'start created no run dir' };
  }

  let error = null;
  for (const step of script) {
    if (error) break;
    if (step.handoff) {
      if (fs.existsSync(path.join(started.runDir, `${step.handoff}.md`)) && step.overwrite === false) {
        error = `handoff already present for ${step.handoff}`;
        break;
      }
      writeHandoff(started.runDir, step.handoff, step.payload, { format: step.format, why: step.why });
      const res = drive('next', { run: started.runDir, cwd });
      steps.push({ call: 'next', after: step.handoff, status: res.status, action: res.json });
      if (res.json?.action === 'error') error = res.json.error;
    } else if (step.answer !== undefined) {
      const res = drive('next', { run: started.runDir, response: step.answer, cwd });
      steps.push({ call: 'next', answer: step.answer, status: res.status, action: res.json });
      if (res.json?.action === 'error') error = res.json.error;
    } else if (step.artifact) {
      writeArtifact(started.runDir, step.artifact, step.text ?? 'fixture\n');
      steps.push({ call: 'artifact', name: step.artifact });
    }
  }
  return { steps, transcript: normalizeTranscript(steps, ctx), runDir: started.runDir, error };
}

export function normalizeTranscript(steps, ctx) {
  return steps.map((s) => normalize(s, ctx)).join('\n');
}

// ---- named scenarios (AC-P0-2) -------------------------------------------

const SURE = { status: 'done', certainty: 'sure' };

export const SCENARIOS = {
  ideal: [
    { handoff: 'planner', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
    { handoff: 'qa-reviewer', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass', test_files: ['tests/a.test.mjs'] } },
    { handoff: 'docs-writer', payload: { ...SURE, changelog: 'docs/changes/20260101-widget.md' } },
  ],
  revise: [
    { handoff: 'planner', payload: { ...SURE } },
    { answer: 'Revise: split the parser out of the loader' },
    // Must differ from the first planner handoff: an agent that rewrote the
    // same bytes wrote nothing new, and R-P1-4 rejects that.
    { handoff: 'planner', payload: { ...SURE, summary: 'revised plan: parser split from loader' } },
    { answer: 'Approve' },
    { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
    { handoff: 'qa-reviewer', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass' } },
    { handoff: 'docs-writer', payload: { ...SURE, changelog: 'docs/changes/20260101-widget.md' } },
  ],
  'coder-unsure': [
    { handoff: 'planner', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'coder', payload: { status: 'done', certainty: 'unsure', files_touched: ['src/a.mjs'] } },
    { answer: 'Proceed anyway' },
    { handoff: 'qa-reviewer', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass' } },
    { handoff: 'docs-writer', payload: { ...SURE, changelog: 'docs/changes/20260101-widget.md' } },
  ],
  'review-fix': [
    { handoff: 'planner', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
    { handoff: 'qa-reviewer', payload: { ...SURE } },
    { answer: 'Fix: guard the empty-config case' },
    { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs', 'src/b.mjs'], summary: 'fix applied' } },
    { handoff: 'qa-reviewer', payload: { ...SURE, summary: 're-review after fix' } },
    { answer: 'Approve' },
    { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass' } },
    { handoff: 'docs-writer', payload: { ...SURE, changelog: 'docs/changes/20260101-widget.md' } },
  ],
  'test-bounce': [
    { handoff: 'planner', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
    { handoff: 'qa-reviewer', payload: { ...SURE } },
    { answer: 'Approve' },
    // A failing run states its cause and escalates: SC-test-4 makes a bare
    // `test_result: fail` a contract finding, and the reason is what the coder is
    // told (R-P2-6).
    {
      handoff: 'test-writer',
      payload: {
        ...SURE,
        status: 'escalate',
        escalate_to: 'coder',
        escalate_reason: 'source bug: parseConfig throws on an empty config (src/a.mjs:12)',
        test_result: 'fail',
      },
    },
    { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs', 'src/fix.mjs'], summary: 'test failure fixed' } },
    { handoff: 'qa-reviewer', payload: { ...SURE, summary: 're-review after test fix' } },
    { answer: 'Approve' },
    { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass' } },
    { handoff: 'docs-writer', payload: { ...SURE, changelog: 'docs/changes/20260101-widget.md' } },
  ],
  // Pending living docs (R-P2-5). The first docs pass grades one document as the
  // user's call, so the run stops at `docs_sync` rather than finishing. Apply sends
  // the list back to docs-writer, and the second pass closes the run.
  'docs-apply': [
    { handoff: 'planner', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
    { handoff: 'qa-reviewer', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass' } },
    { artifact: 'docs-updates.md', text: PENDING_DOCS_AUDIT },
    { handoff: 'docs-writer', payload: { ...SURE, docs_pending: ['docs/design.md'] } },
    { answer: 'Apply' },
    { artifact: 'docs-updates.md', text: DOCS_AUDIT_FIXTURE },
    { handoff: 'docs-writer', payload: { ...SURE, docs_pending: [], summary: 'pending document applied' } },
  ],
  // The same run answered the other way: Skip finishes it, and the summary says
  // which documents were left un-synced (R-P2-11).
  'docs-skip': [
    { handoff: 'planner', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'coder', payload: { ...SURE, files_touched: ['src/a.mjs'] } },
    { handoff: 'qa-reviewer', payload: { ...SURE } },
    { answer: 'Approve' },
    { handoff: 'test-writer', payload: { ...SURE, test_result: 'pass' } },
    { artifact: 'docs-updates.md', text: PENDING_DOCS_AUDIT },
    { handoff: 'docs-writer', payload: { ...SURE, docs_pending: ['docs/design.md'] } },
    { answer: 'Skip' },
  ],
};

export const GOLDEN_NAMES = Object.keys(SCENARIOS);
