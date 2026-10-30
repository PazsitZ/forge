// run.mjs — the three verbs: start, next, resume.
//
// Each reads state, asks machine.mjs what happens next, persists the result and
// returns the action. Nothing in here decides routing; that is machine.mjs.
//
// What this file *does* decide is what a call means when it does not match the
// state — and after D3 the answer is almost never `error`. A misordered call is
// the normal case when a language model is the executor, so a slip re-emits the
// pending action with a `note`, and repeating the same slip returns `wait`
// instead of churning the run.

import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIONS,
  AMBIGUITY_GATE,
  AWAITING,
  GATES,
  HANDOFF_FILE,
  MODE,
  OPTION,
  RESUME_SCAN_ORDER,
  STAGES,
  STATUS,
  TEMPLATES,
} from './contract.mjs';
import { WORKFLOW_DIR } from './paths.mjs';
import { loadState, saveState, seedState, statePath } from './state.mjs';
import { fingerprint, parseHandoff, validateHandoff } from './handoff.mjs';
import { answer } from './interpret.mjs';
import {
  GATE_HANDLERS,
  acceptHandoff,
  askUser,
  doneAction,
  invokeAgent,
  recordFindings,
  reEmitPending,
  rejectHandoff,
  reRenderPendingInvoke,
  resumeGate,
  routeAfterStage,
} from './machine.mjs';
import { errorAction, nowIso, nowTs, stripTrailingSlash } from './util.mjs';

// R-P1-9: mode comes from the filesystem, not from the shape of the string.
//
// The previous rule — ends in `.md` or starts with `/` → doc-first — turned a
// typo in a path into a full planner run against a nonexistent spec, and could
// not tell a real directory from a task that happened to contain a slash.
// Nothing here creates a directory: an ambiguous argument costs one question.
function detectMode(raw) {
  const p = stripTrailingSlash(String(raw));
  if (isDir(p)) return MODE.RESUME;
  if (p.endsWith('.md') && isFile(p)) return MODE.DOC_FIRST;
  if (isFile(p) || looksLikePath(p)) return 'ambiguous';
  return MODE.IDEA_FIRST;
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// A slash, a Windows separator or a leading dot is how a path announces itself.
// Anything else is a sentence, and a sentence is an idea.
function looksLikePath(p) {
  return p.includes('/') || p.includes('\\') || p.startsWith('.');
}

export function doStart(argsRaw, answerText) {
  if (argsRaw === undefined) return errorAction('start requires --args "<value>"');

  const mode = detectMode(argsRaw);
  if (mode === MODE.RESUME) return doResume(argsRaw);

  if (mode === 'ambiguous') {
    // No run directory exists yet, so there is no state to store a gate in and
    // `next` has nothing to point at. The host answers by re-running the same
    // `start` with the choice on stdin; `note` says so.
    const picked = answer(answerText || '', AMBIGUITY_GATE.options, null);
    if (picked.matched === OPTION.ABORT) {
      return { action: ACTIONS.ABORT, reason: `pipeline not started: "${argsRaw}" is not an existing run directory or document, and the user chose to abort.` };
    }
    if (!picked.matched) {
      return {
        action: ACTIONS.ASK_USER,
        gate: AMBIGUITY_GATE.id,
        header: AMBIGUITY_GATE.header,
        question:
          `"${argsRaw}" is not an existing directory and not an existing .md file, so it is neither a run to resume nor a document to plan from. Treat it as an idea, or abort?` +
          (picked.interpretation ? ` (${picked.interpretation})` : ''),
        options: AMBIGUITY_GATE.options,
        note: 'No run directory was created. To answer, run the same start command again with the choice on stdin.',
      };
    }
    // matched === TREAT_AS_IDEA → fall through, idea-first
  }

  // An answer of "treat it as an idea" *is* the mode decision. Recording
  // "ambiguous" in state, or planning from a document the user just agreed does
  // not exist, would both describe a run the user did not ask for.
  const settled = mode === 'ambiguous' ? MODE.IDEA_FIRST : mode;

  const ts = nowTs();
  const runDir = `${WORKFLOW_DIR}/run-${ts}`;
  fs.mkdirSync(runDir, { recursive: true });

  const state = seedState(ts, runDir, settled, argsRaw, STAGES.PLANNER, HANDOFF_FILE[STAGES.PLANNER]);
  const templateName = settled === MODE.DOC_FIRST ? TEMPLATES.PLANNER_DOC_FIRST : TEMPLATES.PLANNER_IDEA_FIRST;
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
      // A handoff that arrived while the driver was gone is processed, not
      // re-invoked — that was the whole point of resuming.
      const handoffPath = path.join(runDir, state.expected_handoff);
      if (fs.existsSync(handoffPath)) {
        return doNext(runDir, false, undefined);
      }
      action = reRenderPendingInvoke(state);
    } else if (state.awaiting === AWAITING.USER_RESPONSE) {
      // R-P2-12: the same builder the live path used, and the stored view while
      // the artifact behind it is unchanged — a resumed gate is the question the
      // human was already shown, not a paraphrase of it.
      action = resumeGate(state, state.gate);
    } else if (state.awaiting === null) {
      // F5: a completed run used to answer "unexpected awaiting value: null".
      // R-P2-6 makes that a real state: `completed`, answered with the summary
      // and no further agent work.
      saveState(runDir, state);
      return doneAction(state);
    } else {
      return errorAction(`state at ${runDir} has unexpected awaiting value: ${state.awaiting}`);
    }
    if (action.action !== ACTIONS.ERROR) {
      action.run_dir = runDir;
      action.ts = state.ts || ts;
    }
    saveState(runDir, state);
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

  // A docs-writer handoff is first in RESUME_SCAN_ORDER (R-P2-7): it may mean the
  // run is over, or it may mean living docs are still owed — routing on the
  // handoff tells the two apart, "the file exists" cannot.
  state = seedState(ts, runDir, MODE.RESUME, argsRaw, foundStage, HANDOFF_FILE[foundStage]);

  const parsed = parseHandoff(path.join(runDir, HANDOFF_FILE[foundStage]));
  if (!parsed.ok) return errorAction(`could not read/parse handoff at ${path.join(runDir, HANDOFF_FILE[foundStage])}: ${parsed.error}`);
  recordFindings(state, foundStage);
  const action = routeAfterStage(state, foundStage, parsed.payload);
  state.history.push({ stage: foundStage, result: parsed.payload.status || STATUS.DONE, at: nowIso() });
  saveState(runDir, state);

  action.run_dir = runDir;
  action.ts = ts;
  return action;
}

export function doNext(runDirRaw, hasAnswer, answerText) {
  const runDir = stripTrailingSlash(runDirRaw);
  let state;
  try {
    state = loadState(runDir);
  } catch (e) {
    return errorAction(e.message);
  }
  if (!state) return errorAction(`no state file found at ${statePath(runDir)}; run start first`);
  state.run_dir = runDir;

  const received = answerText !== undefined && answerText !== null && String(answerText).trim() !== '';

  let action;
  let historyEntry;

  if (state.awaiting === AWAITING.AGENT_HANDOFF) {
    if (received) {
      // D3: an answer arriving where an agent handoff is expected is a slip,
      // not a verdict. The pending invoke goes back with a note; nothing is
      // routed on the strength of text meant for a different step.
      action = reEmitPending(state, `Received "${String(answerText).trim()}" while waiting for the ${state.current_stage} handoff, not a user answer, so it was not applied. The pending invoke is unchanged.`);
      saveState(runDir, state);
      return action;
    }
    const read = acceptHandoffOrReject(state, runDir);
    if (read.rejected) {
      saveState(runDir, state);
      return read.action;
    }
    const stage = state.current_stage;
    acceptHandoff(state, stage);
    // R-P2-1: the artifact contract runs on what the stage left behind before
    // routing decides anything, so the findings are in state for whichever
    // consumer needs them — gate digest, fix prompt, or failure reason.
    recordFindings(state, stage);
    action = routeAfterStage(state, stage, read.payload);
    historyEntry = { stage, result: read.payload.status || STATUS.DONE, at: nowIso() };
  } else if (state.awaiting === AWAITING.USER_RESPONSE) {
    const gate = GATES[state.gate];
    if (!gate) return errorAction(`unknown gate "${state.gate}" in state`);
    if (!received) {
      action = reEmitPending(state, 'next was called with no answer, so the gate is re-emitted unchanged. Pipe the user answer on stdin.');
      saveState(runDir, state);
      return action;
    }
    const picked = answer(String(answerText), gate.options, gate.free_text || null);
    if (!picked.matched) {
      action = reEmitPending(state, `${picked.interpretation} Please answer with one of the listed options.`);
      saveState(runDir, state);
      return action;
    }
    state.repeat_count = 0;
    action = GATE_HANDLERS[state.gate](state, picked.matched, picked.followUp);
    if (picked.interpretation) action.interpretation = picked.interpretation;
    historyEntry = { stage: state.current_stage, result: `user:${picked.matched}`, at: nowIso() };
  } else if (state.awaiting === null) {
    action = doneAction(state);
  } else {
    return errorAction(`state at ${runDir} has unexpected awaiting value: ${state.awaiting}`);
  }

  state.history.push(historyEntry);
  saveState(runDir, state);
  return action;
}

// Read, place-tolerant parse, contract validation, and the freshness check
// (R-P1-4). Everything here reports into the recovery ladder rather than
// throwing: a handoff the driver cannot use is a conversation with the agent,
// not a dead run.
function acceptHandoffOrReject(state, runDir) {
  const stage = state.current_stage;
  const handoffPath = path.join(runDir, state.expected_handoff || HANDOFF_FILE[stage]);

  if (!fs.existsSync(handoffPath)) {
    return { rejected: true, action: rejectHandoff(state, stage, [`expected handoff file ${state.expected_handoff || HANDOFF_FILE[stage]} was not written`]) };
  }

  // R-P1-4: fingerprinted against what this invocation recorded, never against
  // mtime. An artifact from a previous round is identical to itself.
  const recorded = (state.invocations && state.invocations[stage] && state.invocations[stage].fingerprint) || null;
  const current = fingerprint(handoffPath);
  if (recorded !== null && current === recorded) {
    return { rejected: true, action: rejectHandoff(state, stage, [`${state.expected_handoff} is unchanged since the previous round — it is the artifact the last invocation already consumed`]) };
  }

  const parsed = parseHandoff(handoffPath);
  if (!parsed.ok) {
    return { rejected: true, action: rejectHandoff(state, stage, [parsed.error]) };
  }
  const check = validateHandoff(parsed.payload, stage);
  if (!check.ok) {
    return { rejected: true, action: rejectHandoff(state, stage, check.defects, parsed.payload) };
  }
  return { rejected: false, payload: check.normalized };
}
