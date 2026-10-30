// machine.mjs — the pipeline state machine.
//
// Every function here turns "what just happened" (a handoff arrived, a user
// answered a gate) into the next action for the host to carry out. The driver
// never executes anything itself: it emits `invoke_agent` / `ask_user` and
// stops. That boundary is the whole point of the rewrite.

import {
  ACTIONS,
  AFTER_PLANNER,
  AWAITING,
  CERTAINTY,
  CORRECTION_HEADING,
  GATES,
  GATE_ID,
  HANDOFF_FILE,
  MODE,
  OPTION,
  RETRY_CAP,
  STAGE_DEFAULT_TEMPLATE,
  STAGES,
  STATUS,
  SUMMARY_LOG_FILES,
  SUMMARY_STAGES_LINE,
  TEMPLATES,
  TEST_RESULT,
} from './contract.mjs';
import { deriveConcernFromHandoff, fingerprint, parseHandoff, readHandoffJson } from './handoff.mjs';
import { loadTemplate, renderTemplate } from './render.mjs';
import { DriverError, nowIso } from './util.mjs';
import fs from 'node:fs';
import path from 'node:path';

// R-P1-3: the correction rides at the END of the same rendered prompt, so a
// retry costs one appended block rather than a second template per stage.
function correctionBlock(text) {
  if (!text) return '';
  return `\n\n${CORRECTION_HEADING}\n\nYour previous handoff was rejected:\n${text}\n\nCorrect it and write the handoff file again. Do not restart the work.`;
}

export function invokeAgent(state, agent, templateName, vars) {
  const template = loadTemplate(templateName);
  const renderVars = { run_dir: state.run_dir, ts: state.ts, args: state.args, ...vars };
  const rendered = renderTemplate(template, renderVars) + correctionBlock(state.pending_correction);
  state.current_stage = agent;
  state.awaiting = AWAITING.AGENT_HANDOFF;
  state.expected_handoff = HANDOFF_FILE[agent];
  state.gate = null;
  state.pending_template = templateName;
  state.pending_vars = vars;

  // R-P1-4: record the target file's fingerprint *before* the agent runs, so
  // "did this invocation produce the file I am reading?" stays decidable. A
  // missing file records null, which any real handoff differs from.
  state.invocations = state.invocations || {};
  state.invocations[agent] = { fingerprint: fingerprint(path.join(state.run_dir, HANDOFF_FILE[agent])), at: nowIso() };

  state.repeat_count = 0;
  state.last_defects = state.last_defects || null;

  const action = { action: ACTIONS.INVOKE_AGENT, agent, task_prompt: rendered, run_dir: state.run_dir };
  state.pending_action = action;
  return action;
}

export function askUser(state, gateName, question) {
  const gate = GATES[gateName];
  if (!gate) throw new DriverError(`unknown gate "${gateName}"`);
  if (!GATE_HANDLERS[gateName]) throw new DriverError(`gate "${gateName}" has no handler`);
  state.awaiting = AWAITING.USER_RESPONSE;
  state.gate = gateName;
  state.expected_handoff = null;
  state.repeat_count = 0;
  const action = { action: ACTIONS.ASK_USER, header: gate.header, question: question || gate.genericQuestion, options: gate.options };
  if (gate.followUp) action.follow_up = gate.followUp;
  // R-P1-5: a slip re-emits the pending action *unchanged*. Keeping the bytes
  // here is what makes "unchanged" mean identical rather than "regenerated and
  // hopefully the same" — the question is rebuilt from handoff content elsewhere.
  state.pending_action = action;
  return action;
}

// ---- recovery ladder (D3) -------------------------------------------------

// One rung below asking the user: re-invoke the same stage with the exact
// defects named. `last_defects` accumulates so the gate shown at the cap lists
// everything the agent was told and still did not fix.
export function rejectHandoff(state, stage, defects, payload) {
  state.retries = state.retries || {};
  const prior = state.last_defects && state.last_defects.stage === stage ? state.last_defects.list : [];
  const list = [...prior];
  for (const d of defects) if (!list.includes(d)) list.push(d);
  state.last_defects = { stage, list };
  // Keep the closest thing to a payload: if the user overrides the cap, the
  // stage still has something to route on.
  if (payload) state.last_payload = payload;

  const count = (state.retries[stage] || 0) + 1;
  state.retries[stage] = count;

  if (count >= RETRY_CAP) {
    return askUser(
      state,
      GATE_ID.agent_output_invalid,
      `${list.length} problem(s) with the ${stage} handoff after ${count} attempts:\n${list.map((d) => `- ${d}`).join('\n')}\nHow would you like to proceed?`
    );
  }

  state.pending_correction = list.map((d) => `- ${d}`).join('\n');
  const action = invokeAgent(state, stage, retryTemplate(state, stage), state.pending_vars || {});
  action.note = `Handoff from ${stage} rejected (${count}/${RETRY_CAP} attempts on this stage); re-invoked with the defects listed under "${CORRECTION_HEADING}".`;
  return action;
}

// The top rung: repeating a slip adds nothing, so say so and stop without
// touching state.
export function reEmitPending(state, note) {
  // What the host must supply, derived rather than passed: a caller that forgets
  // the argument would otherwise emit "Still waiting for: undefined".
  const waitingFor =
    state.pending_action?.waiting_for ||
    (state.gate
      ? `user answer at the ${GATES[state.gate]?.header || state.gate} gate`
      : state.expected_handoff
        ? `${state.expected_handoff} from ${state.current_stage}`
        : 'the host to act');
  const prior = state.repeat_count || 0;
  // The second slip leaves state exactly as the first left it: `wait` reports,
  // it does not churn the run.
  if (prior >= 1) {
    return {
      action: ACTIONS.WAIT,
      note: `Nothing new has happened since the last call, so the pending action was not repeated. Still waiting for: ${waitingFor}.`,
      waiting_for: waitingFor,
      run_dir: state.run_dir,
    };
  }
  state.repeat_count = prior + 1;
  if (state.pending_action) return { ...state.pending_action, note };
  // State written by hand, or by a version that predates snapshots: rebuild from
  // the contract instead of failing.
  if (state.awaiting === AWAITING.USER_RESPONSE && GATES[state.gate]) return { ...askUser(state, state.gate), note };
  if (state.awaiting === AWAITING.AGENT_HANDOFF && state.pending_template) {
    return { ...reRenderPendingInvoke(state), note };
  }
  return {
    action: ACTIONS.WAIT,
    note,
    waiting_for: waitingFor,
    run_dir: state.run_dir,
  };
}

// The template for a retry is the one the stage was invoked with, so the agent
// sees the same task plus the defects and nothing else. State written by hand
// (or seeded before any invoke) carries no record, which is what
// STAGE_DEFAULT_TEMPLATE is for.
function retryTemplate(state, stage) {
  if (state.pending_template) return state.pending_template;
  if (stage === STAGES.PLANNER) {
    return state.mode === MODE.DOC_FIRST ? TEMPLATES.PLANNER_DOC_FIRST : TEMPLATES.PLANNER_IDEA_FIRST;
  }
  return STAGE_DEFAULT_TEMPLATE[stage];
}

export function acceptHandoff(state, stage) {
  state.retries = state.retries || {};
  state.retries[stage] = 0;
  state.repeat_count = 0;
  state.pending_correction = null;
  state.last_payload = null;
  if (state.last_defects && state.last_defects.stage === stage) state.last_defects = null;
}

// Gate DATA lives in contract.mjs; what stays here is the routing each option
// produces. Cap handlers exist so the third round of any loop reaches the user
// instead of looping forever.
export const GATE_HANDLERS = {
  [GATE_ID.plan_approval](state, option, followUp) {
    if (option === OPTION.APPROVE) return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_IMPLEMENT, {});
    if (option === OPTION.REVISE) {
      state.escalations[STAGES.PLANNER] += 1;
      if (state.escalations[STAGES.PLANNER] < 3) {
        state.after_planner = AFTER_PLANNER.GATE;
        return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_REVISE, { correction: followUp || '' });
      }
      return askUser(state, GATE_ID.plan_revise_cap);
    }
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted at plan approval.' };
  },
  [GATE_ID.plan_revise_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_IMPLEMENT, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted at plan approval (revision cap reached).' };
  },
  [GATE_ID.planner_escalation_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.QA_REVIEWER, TEMPLATES.QA_REVIEWER, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted (planner escalation cap reached).' };
  },
  [GATE_ID.coder_unsure](state, option, followUp) {
    if (option === OPTION.GO_BACK_TO_PLANNER) {
      state.escalations[STAGES.PLANNER] += 1;
      if (state.escalations[STAGES.PLANNER] < 3) {
        state.after_planner = AFTER_PLANNER.CODER;
        const reason = deriveConcernFromHandoff(state.run_dir, STAGES.CODER);
        return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_ESCALATION, { escalate_reason: reason });
      }
      return askUser(state, GATE_ID.planner_escalation_cap);
    }
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.QA_REVIEWER, TEMPLATES.QA_REVIEWER, {});
    state.escalations[STAGES.CODER] += 1;
    if (state.escalations[STAGES.CODER] < 3) {
      return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_CLARIFY, { clarification: followUp || '' });
    }
    return askUser(state, GATE_ID.coder_clarify_cap);
  },
  [GATE_ID.coder_clarify_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.QA_REVIEWER, TEMPLATES.QA_REVIEWER, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted (coder clarify cap reached).' };
  },
  [GATE_ID.review_approval](state, option, followUp) {
    if (option === OPTION.APPROVE) return invokeAgent(state, STAGES.TEST_WRITER, TEMPLATES.TEST_WRITER, {});
    if (option === OPTION.FIX) {
      state.escalations[STAGES.CODER] += 1;
      if (state.escalations[STAGES.CODER] < 3) {
        return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_USER, { instruction: followUp || '' });
      }
      return askUser(state, GATE_ID.coder_fix_cap);
    }
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted at review approval.' };
  },
  [GATE_ID.coder_fix_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.TEST_WRITER, TEMPLATES.TEST_WRITER, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted (coder fix cap reached).' };
  },
  [GATE_ID.testwriter_cap](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted (test-writer fix cap reached).' };
  },
  [GATE_ID.agent_output_invalid](state, option) {
    const stage = state.current_stage;
    if (option === OPTION.RETRY) {
      state.retries = state.retries || {};
      state.retries[stage] = 0;
      state.pending_correction = ((state.last_defects && state.last_defects.list) || []).map((d) => `- ${d}`).join('\n');
      return invokeAgent(state, stage, retryTemplate(state, stage), state.pending_vars || {});
    }
    if (option === OPTION.PROCEED_ANYWAY) {
      // The user outranks the contract: advance on the best payload available.
      state.last_defects = null;
      state.retries[stage] = 0;
      // The read is not re-validated here: that is what the user just overrode.
      const read = parseHandoff(path.join(state.run_dir, HANDOFF_FILE[stage]));
      const best = { status: STATUS.DONE, certainty: CERTAINTY.SURE, ...(state.last_payload || read.payload || {}) };
      return routeAfterStage(state, stage, best);
    }
    return { action: ACTIONS.ABORT, reason: `pipeline aborted: ${stage} handoff stayed invalid after ${RETRY_CAP} attempts.` };
  },
  [GATE_ID.testwriter_unsure](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
    if (option === OPTION.FIX_ISSUE) {
      state.escalations[STAGES.CODER] += 1;
      if (state.escalations[STAGES.CODER] < 3) {
        const reason = deriveConcernFromHandoff(state.run_dir, STAGES.TEST_WRITER);
        return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_TESTBUG, { escalate_reason: reason });
      }
      return askUser(state, GATE_ID.testwriter_cap);
    }
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted at test review.' };
  },
};

export function processAfterPlanner(state, handoff) {
  if (state.after_planner === AFTER_PLANNER.CODER) {
    state.after_planner = AFTER_PLANNER.GATE;
    return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_IMPLEMENT, {});
  }
  let question = GATES[GATE_ID.plan_approval].genericQuestion;
  if (handoff.certainty !== CERTAINTY.SURE) {
    question += ` Note: planner flagged certainty=${handoff.certainty} — ${deriveConcernFromHandoff(state.run_dir, STAGES.PLANNER)}`;
  }
  return askUser(state, GATE_ID.plan_approval, question);
}

export function processAfterCoder(state, handoff) {
  if (handoff.status === STATUS.ESCALATE && handoff.escalate_to === STAGES.PLANNER) {
    state.escalations[STAGES.PLANNER] += 1;
    if (state.escalations[STAGES.PLANNER] < 3) {
      state.after_planner = AFTER_PLANNER.CODER;
      return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_ESCALATION, { escalate_reason: handoff.escalate_reason || '' });
    }
    return askUser(
      state,
      GATE_ID.planner_escalation_cap,
      `The coder has escalated to the planner ${state.escalations[STAGES.PLANNER]} times over: ${handoff.escalate_reason || 'unspecified'}. How would you like to proceed?`
    );
  }
  if (handoff.certainty !== CERTAINTY.SURE) {
    const concern = deriveConcernFromHandoff(state.run_dir, STAGES.CODER);
    return askUser(state, GATE_ID.coder_unsure, `The coder finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`);
  }
  return invokeAgent(state, STAGES.QA_REVIEWER, TEMPLATES.QA_REVIEWER, {});
}

export function processAfterQaReviewer(state, handoff) {
  if (handoff.status === STATUS.ESCALATE && handoff.escalate_to === STAGES.CODER) {
    state.escalations[STAGES.CODER] += 1;
    if (state.escalations[STAGES.CODER] < 3) {
      return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_REVIEW, {});
    }
    return askUser(
      state,
      GATE_ID.coder_fix_cap,
      `The qa-reviewer has sent this back to the coder ${state.escalations[STAGES.CODER]} times over: ${handoff.escalate_reason || 'unspecified'}. How would you like to proceed?`
    );
  }
  let question = GATES[GATE_ID.review_approval].genericQuestion;
  if (handoff.certainty !== CERTAINTY.SURE) {
    question += ` Note: qa-reviewer flagged a high-risk concern (certainty=${handoff.certainty}) — ${deriveConcernFromHandoff(state.run_dir, STAGES.QA_REVIEWER)}`;
  }
  return askUser(state, GATE_ID.review_approval, question);
}

export function processAfterTestWriter(state, handoff) {
  if (handoff.status === STATUS.ESCALATE || handoff.test_result === TEST_RESULT.FAIL) {
    state.escalations[STAGES.CODER] += 1;
    if (state.escalations[STAGES.CODER] < 3) {
      const reason = handoff.escalate_reason || deriveConcernFromHandoff(state.run_dir, STAGES.TEST_WRITER);
      return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_TESTBUG, { escalate_reason: reason });
    }
    return askUser(state, GATE_ID.testwriter_cap, `The test-writer has sent this back to the coder ${state.escalations[STAGES.CODER]} times. How would you like to proceed?`);
  }
  if (handoff.certainty !== CERTAINTY.SURE) {
    const concern = deriveConcernFromHandoff(state.run_dir, STAGES.TEST_WRITER);
    return askUser(state, GATE_ID.testwriter_unsure, `The test-writer finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`);
  }
  return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
}

export function processAfterDocsWriter(state) {
  const summary = composeSummary(state);
  state.awaiting = null;
  state.expected_handoff = null;
  state.gate = null;
  return { action: ACTIONS.DONE, summary };
}

export function routeAfterStage(state, stage, handoff) {
  switch (stage) {
    case STAGES.PLANNER:
      return processAfterPlanner(state, handoff);
    case STAGES.CODER:
      return processAfterCoder(state, handoff);
    case STAGES.QA_REVIEWER:
      return processAfterQaReviewer(state, handoff);
    case STAGES.TEST_WRITER:
      return processAfterTestWriter(state, handoff);
    case STAGES.DOCS_WRITER:
      return processAfterDocsWriter(state, handoff);
    default:
      throw new DriverError(`unknown stage "${stage}"`);
  }
}

export function composeSummary(state) {
  const runDir = state.run_dir;
  let filesTouched = [];
  let testFiles = [];
  let testResult = 'unknown';
  let changelog = '';

  try {
    filesTouched = readHandoffJson(path.join(runDir, HANDOFF_FILE[STAGES.CODER])).files_touched || [];
  } catch {
    /* no coder handoff */
  }
  try {
    const t = readHandoffJson(path.join(runDir, HANDOFF_FILE[STAGES.TEST_WRITER]));
    testFiles = t.test_files || [];
    testResult = t.test_result || 'unknown';
  } catch {
    /* no test-writer handoff */
  }
  try {
    changelog = readHandoffJson(path.join(runDir, HANDOFF_FILE[STAGES.DOCS_WRITER])).changelog || '';
  } catch {
    /* no docs-writer handoff */
  }

  const lines = [];
  lines.push('## pipeline complete', '');
  lines.push(`run: ${runDir}/`);
  lines.push(SUMMARY_STAGES_LINE, '');
  lines.push('files written:');
  for (const f of [...filesTouched, ...testFiles]) lines.push(`- ${f}`);
  lines.push('');
  lines.push(`test result: ${testResult}`);
  lines.push(`changelog: ${changelog}`);
  lines.push('');
  lines.push('logs:');
  for (const f of SUMMARY_LOG_FILES) {
    if (fs.existsSync(path.join(runDir, f))) lines.push(`- ${path.join(runDir, f)}`);
  }
  return lines.join('\n');
}

export function reRenderPendingInvoke(state) {
  const template = loadTemplate(retryTemplate(state, state.current_stage));
  const renderVars = { run_dir: state.run_dir, ts: state.ts, args: state.args, ...(state.pending_vars || {}) };
  // The correction survives a resume: a rejected handoff stays rejected just
  // because the driver was restarted between the invoke and the agent's write.
  const rendered = renderTemplate(template, renderVars) + correctionBlock(state.pending_correction);
  const action = { action: ACTIONS.INVOKE_AGENT, agent: state.current_stage, task_prompt: rendered, run_dir: state.run_dir };
  state.pending_action = action;
  return action;
}
