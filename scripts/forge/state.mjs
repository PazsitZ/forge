// state.mjs — reading, writing and seeding `.forge-state.json`.
//
// The shape was carried unchanged from take 1 through P0–P2 so the golden
// transcripts and the legacy tests kept reading these files. P3 changed that on
// purpose: the file now declares `version`, and a file that does not is refused
// (R-P3-6). A missing field in an old file cannot be told apart from a field this
// driver cleared, so "load it and hope" reads a spent rework budget as a full one.

import fs from 'node:fs';
import path from 'node:path';
import { ACTIONS, AWAITING, AFTER_PLANNER, CLI_COMMAND, POLICY, STATE_VERSION } from './contract.mjs';
import { STATE_FILENAME } from './paths.mjs';
import { seedLedger } from './ledger.mjs';
import { DriverError, nowIso } from './util.mjs';

export function statePath(runDir) {
  return path.join(runDir, STATE_FILENAME);
}

/**
 * A state file this driver cannot interpret (R-P3-6).
 *
 * Refused rather than repaired: a v1 file has no `ledger`, and defaulting it to
 * zero would hand a run that already exhausted a budget three more rounds of it.
 */
export class StateVersionError extends Error {
  constructor(found, required) {
    super(
      found === null || found === undefined
        ? `state file declares no version (expected ${required})`
        : `state file version ${found} is not readable by this driver (expected ${required})`,
    );
    this.foundVersion = found ?? null;
    this.requiredVersion = required;
  }
}

/** Throws `StateVersionError` unless the state carries the current version. */
export function checkStateVersion(state) {
  if (state?.version !== STATE_VERSION) throw new StateVersionError(state?.version ?? null, STATE_VERSION);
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
  let state;
  try {
    state = JSON.parse(raw);
  } catch (e) {
    throw stateUnreadable(runDir, p, e.message);
  }
  // Checked on every read, not once at creation: a run can be resumed weeks later
  // by a different driver, and that is exactly when a version check earns its keep.
  // A missing file is not a version problem — callers already handle `null`.
  if (state !== null) checkStateVersion(state);
  return state;
}

/**
 * Load state, or return the refusal a host can act on (R-P3-6).
 *
 * @returns {{state: object|null} | {refusal: object}}  the refusal is a complete
 *   `error` action naming the path, the version found, the version required and
 *   the way out — "state invalid" alone is not actionable.
 */
export function loadStateOrRefusal(runDir) {
  try {
    return { state: loadState(runDir) };
  } catch (error) {
    const refusal = { action: ACTIONS.ERROR, error: error.message, run_dir: runDir, state_path: statePath(runDir) };
    if (error instanceof StateVersionError) {
      refusal.found_version = error.foundVersion;
      refusal.required_version = error.requiredVersion;
      // R-P3-6: the way out is the run's own artifacts, so the escape names the verb
      // that rebuilds from them and the one edit it needs (renaming, never editing the
      // ledger by hand — the budgets are the point of the file).
      // F-9: this string is typed verbatim by whoever is locked out of a run, so it has to be the
      // grammar the parser accepts — `start "<dir>"` was not ("start requires --args"). The form
      // below is the one that was run end to end: state moved aside, resume rebuilt from artifacts.
      refusal.escape = `move or delete ${statePath(runDir)}, then run \`${CLI_COMMAND} start --args "${runDir}"\` from the project root — resume rebuilds the state from the artifacts already in the run directory`;
    }
    return { refusal };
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

/**
 * The state of a new run. `policy` is recorded here and never re-derived (R-P4-1):
 * every later call reads it back, so a nightly script that forgets the flag on the
 * second invocation does not spend the night asking questions.
 */
export function seedState(ts, runDir, mode, args, currentStage, expectedHandoff, policy = POLICY.HUMAN) {
  return {
    ts,
    run_dir: runDir,
    // R-P3-6: written first, checked on every read.
    version: STATE_VERSION,
    created: nowIso(),
    mode,
    args,
    current_stage: currentStage,
    awaiting: AWAITING.AGENT_HANDOFF,
    expected_handoff: expectedHandoff,
    // R-P3-1: the rework budget, keyed by cause (D8). Replaces `escalations`, the
    // one integer per stage that four different loops spent.
    ledger: seedLedger(),
    // The send-back a cap gate blocked, kept so `Retry` can perform it and
    // `Proceed anyway` can take the advance route instead of re-deriving either.
    rework_gate: null,
    // R-P4-1: which policy answers this run's gates, and R-P4-3: how many send-backs
    // each gate has already had from it. Both state, so both survive a crash — a
    // policy whose counters live only in memory can send the same work back twice.
    policy,
    auto_sends: {},
    // The last verdict each stage's artifact contract produced, so a policy reads the
    // same numbers the gate digest shows instead of forming its own from the files.
    verdicts: {},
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
    // F-8: set when a person or a cap ended the run. `awaiting` goes null for both a
    // finished run and an aborted one, so the state file alone could not tell them apart.
    aborted: false,
    abort_reason: null,
    // the `done` summary, kept so `status` on a finished run can point at the result
    summary: null,
    // R-P1-3: the defect block appended to this stage's next invoke.
    pending_correction: null,
    // Defects accumulated across retries, for the gate shown at the cap.
    last_defects: null,
  };
}

