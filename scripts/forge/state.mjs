// state.mjs — reading, writing and seeding `.forge-state.json`.
//
// Shape is unchanged from take 1: the golden transcripts and the 81 legacy
// tests both read these files, so a field rename here is a behavior change,
// not a cleanup.

import fs from 'node:fs';
import path from 'node:path';
import { AWAITING, AFTER_PLANNER, ESCALATION_STAGES } from './contract.mjs';
import { STATE_FILENAME } from './config.mjs';
import { DriverError, nowIso } from './util.mjs';

export function statePath(runDir) {
  return path.join(runDir, STATE_FILENAME);
}

export function loadState(runDir) {
  const p = statePath(runDir);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new DriverError(`could not parse state file ${p}: ${e.message}`);
  }
}

export function saveState(runDir, state) {
  fs.writeFileSync(statePath(runDir), JSON.stringify(state, null, 2) + '\n', 'utf8');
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
  };
}

