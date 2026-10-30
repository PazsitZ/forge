// run.mjs — the three verbs: start, next, resume.
//
// Each reads state, asks machine.mjs what happens next, persists the result and
// returns the action. Nothing in here decides routing; that is machine.mjs.

import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIONS,
  AWAITING,
  HANDOFF_FILE,
  MODE,
  RESUME_SCAN_ORDER,
  GATES,
  STAGES,
  STATUS,
  TEMPLATES,
} from './contract.mjs';
import { WORKFLOW_DIR } from './config.mjs';
import { loadState, saveState, seedState, statePath } from './state.mjs';
import { readHandoffJson } from './handoff.mjs';
import { matchOption, resumeGateQuestion } from './gates.mjs';
import { GATE_HANDLERS, askUser, invokeAgent, reRenderPendingInvoke, routeAfterStage } from './machine.mjs';
import { errorAction, nowIso, nowTs, stripTrailingSlash } from './util.mjs';

export function doStart(argsRaw) {
  if (argsRaw === undefined) return errorAction('start requires --args "<value>"');

  let mode;
  if (argsRaw.includes('/run-')) mode = MODE.RESUME;
  else if (argsRaw.endsWith('.md') || argsRaw.startsWith('/')) mode = MODE.DOC_FIRST;
  else mode = MODE.IDEA_FIRST;

  if (mode === MODE.RESUME) return doResume(argsRaw);

  const ts = nowTs();
  const runDir = `${WORKFLOW_DIR}/run-${ts}`;
  fs.mkdirSync(runDir, { recursive: true });

  const state = seedState(ts, runDir, mode, argsRaw, STAGES.PLANNER, HANDOFF_FILE[STAGES.PLANNER]);
  const templateName = mode === MODE.IDEA_FIRST ? TEMPLATES.PLANNER_IDEA_FIRST : TEMPLATES.PLANNER_DOC_FIRST;
  const action = invokeAgent(state, STAGES.PLANNER, templateName, {});
  saveState(runDir, state);

  action.run_dir = runDir;
  action.ts = ts;
  return action;
}

export function doResume(argsRaw) {
  const runDir = stripTrailingSlash(argsRaw);
  const tsMatch = runDir.match(/run-(\d{8}-\d{6})/);
  const ts = tsMatch ? tsMatch[1] : '';

  let state = loadState(runDir);
  if (state) {
    state.run_dir = runDir;
    let action;
    if (state.awaiting === AWAITING.AGENT_HANDOFF) {
      const handoffPath = path.join(runDir, state.expected_handoff);
      if (fs.existsSync(handoffPath)) {
        action = doNext(runDir, false, undefined);
      } else {
        action = reRenderPendingInvoke(state);
      }
    } else if (state.awaiting === AWAITING.USER_RESPONSE) {
      const question = resumeGateQuestion(runDir, state.gate);
      action = askUser(state, state.gate, question);
      saveState(runDir, state);
    } else {
      return errorAction(`state at ${runDir} has unexpected awaiting value: ${state.awaiting}`);
    }
    if (action.action !== ACTIONS.ERROR) {
      action.run_dir = runDir;
      action.ts = state.ts || ts;
    }
    return action;
  }

  let foundStage = null;
  for (const stage of RESUME_SCAN_ORDER) {
    if (fs.existsSync(path.join(runDir, HANDOFF_FILE[stage]))) {
      foundStage = stage;
      break;
    }
  }
  if (!foundStage) {
    return { action: ACTIONS.ABORT, reason: `no completed steps found in ${runDir}` };
  }

  state = seedState(ts, runDir, MODE.RESUME, argsRaw, foundStage, HANDOFF_FILE[foundStage]);

  let handoff;
  try {
    handoff = readHandoffJson(path.join(runDir, HANDOFF_FILE[foundStage]));
  } catch (e) {
    return errorAction(`could not read/parse handoff at ${path.join(runDir, HANDOFF_FILE[foundStage])}: ${e.message}`);
  }
  const action = routeAfterStage(state, foundStage, handoff);
  state.history.push({ stage: foundStage, result: handoff.status || STATUS.DONE, at: nowIso() });
  saveState(runDir, state);

  action.run_dir = runDir;
  action.ts = ts;
  return action;
}

export function doNext(runDirRaw, hasUserResponse, userResponse) {
  const runDir = stripTrailingSlash(runDirRaw);
  const state = loadState(runDir);
  if (!state) return errorAction(`no state file found at ${statePath(runDir)}; run start first`);
  state.run_dir = runDir;

  let action;
  let historyEntry;

  if (state.awaiting === AWAITING.AGENT_HANDOFF) {
    const handoffPath = path.join(runDir, state.expected_handoff);
    let handoff;
    try {
      handoff = readHandoffJson(handoffPath);
    } catch (e) {
      return errorAction(`could not read/parse handoff at ${handoffPath}: ${e.message}`);
    }
    const stage = state.current_stage;
    action = routeAfterStage(state, stage, handoff);
    historyEntry = { stage, result: handoff.status || STATUS.DONE, at: nowIso() };
  } else if (state.awaiting === AWAITING.USER_RESPONSE) {
    if (!hasUserResponse) return errorAction('--user-response is required while awaiting a user response');
    const gateName = state.gate;
    const gate = GATES[gateName];
    if (!gate) return errorAction(`unknown gate "${gateName}" in state`);
    const { matched, followUp } = matchOption(userResponse, gate.options);
    if (!matched) {
      return errorAction(`unrecognized response "${userResponse}" for gate ${gateName}; expected one of: ${gate.options.join(', ')}`);
    }
    action = GATE_HANDLERS[gateName](state, matched, followUp);
    historyEntry = { stage: state.current_stage, result: `user:${matched}`, at: nowIso() };
  } else {
    return errorAction(`state at ${runDir} has unexpected awaiting value: ${state.awaiting}`);
  }

  state.history.push(historyEntry);
  saveState(runDir, state);
  return action;
}
