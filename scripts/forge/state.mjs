// state.mjs — reading, writing and seeding `.forge-state.json`.
//
// Shape is unchanged from take 1: the golden transcripts and the 81 legacy
// tests both read these files, so a field rename here is a behavior change,
// not a cleanup.

import fs from 'node:fs';
import path from 'node:path';
import { AWAITING, AFTER_PLANNER, ESCALATION_STAGES } from './contract.mjs';
import { STATE_FILENAME } from './paths.mjs';
import { DriverError, nowIso } from './util.mjs';

export function statePath(runDir) {
  return path.join(runDir, STATE_FILENAME);
}

export function loadState(runDir) {
  const p = statePath(runDir);
  if (!fs.existsSync(p)) return null;
  let raw;
  try {
    raw = fs.readFileSync(p, 'utf8');
  } catch (e) {
    throw stateUnreadable(runDir, p, e.message);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw stateUnreadable(runDir, p, e.message);
  }
}

function stateUnreadable(runDir, p, reason) {
  // Names both the file and the run directory so the host can act without
  // guessing, and stays a one-line message: the entry point turns this into an
  // `error` action, and a stack trace there is noise the user cannot use (R-P1-8).
  const err = new DriverError(`state file ${p} is unreadable (${reason}); run directory ${runDir}`);
  err.run_dir = runDir;
  return err;
}

/**
 * Write state atomically (R-P1-8).
 *
 * `writeFileSync` truncates first, so a process killed mid-write — or a host that
 * reads the file at the wrong moment — leaves half a JSON document, which on the
 * next call is a dead run. Writing to a sibling and renaming publishes either the
 * old bytes or the new ones, never a mixture; rename is atomic within a
 * filesystem, and the temp file is in the run directory so it always is.
 */
export function saveState(runDir, state) {
  const finalPath = statePath(runDir);
  const tmpPath = `${finalPath}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, finalPath);
  } catch (e) {
    // Do not leave a partial temp file behind for the next attempt to trip on.
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* the unwritable case is the one worth reporting, not this one */
    }
    const err = new DriverError(`could not write state file ${finalPath}: ${e.message}; run directory ${runDir}`);
    err.run_dir = runDir;
    throw err;
  }
}

export function seedState(ts, runDir, mode, args, currentStage, expectedHandoff) {
  return {
    ts,
    run_dir: runDir,
    created: nowIso(),
    mode,
    args,
    current_stage: currentStage,
    awaiting: AWAITING.AGENT_HANDOFF,
    expected_handoff: expectedHandoff,
    escalations: Object.fromEntries(ESCALATION_STAGES.map((s) => [s, 0])),
    gate: null,
    after_planner: AFTER_PLANNER.GATE,
    pending_template: null,
    pending_vars: {},
    history: [],

    // R-P1-4: one entry per stage written at invoke time, holding that stage's
    // handoff fingerprint. This is what makes "the file exists" a usable
    // acceptance test instead of a lie after the first round.
    invocations: {},
    // D3: consecutive rejected handoffs per stage, reset on acceptance. A
    // global counter would let one stage spend another stage's budget.
    retries: {},
    // R-P1-5: how many times the pending action has been re-emitted with
    // nothing new. The second repeat becomes `wait`.
    repeat_count: 0,
    // The last action handed to the host, kept verbatim so a slip returns the
    // same bytes instead of a regeneration.
    pending_action: null,
    // R-P2-1: the last validator findings per stage, injected into the prompts
    // that fix them. Kept per stage so one stage's defects cannot be quoted at
    // another. Cleared when that stage's artifact passes validation.
    findings: {},
    // R-P2-6: correction rounds spent on contract findings (VALIDATOR_STRIKES),
    // separate from `retries`, which counts handoffs the driver could not read.
    finding_rounds: {},
    // R-P2-8: findings and pending documents queued for the next invoke of the
    // stage that owns them. Stored rather than passed so a resume between the gate
    // answer and the agent run still delivers them.
    pending_findings: null,
    pending_docs: null,
    // A validator that threw is reported once here and never blocks the run.
    validator_errors: {},
    // R-P2-12: the gate view shown to the human, stored so a resume can prove it
    // is showing the identical question rather than a reconstruction.
    gate_view: null,
    // R-P2-5: documents the user chose to leave un-synced at the docs gate.
    docs_skipped: [],
    // R-P2-11: set once the run produced its `done` summary.
    completed: false,
    // R-P1-3: the defect block appended to this stage's next invoke.
    pending_correction: null,
    // Defects accumulated across retries, for the gate shown at the cap.
    last_defects: null,
  };
}

