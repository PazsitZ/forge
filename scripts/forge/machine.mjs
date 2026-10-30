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
  GATES,
  GATE_ID,
  HANDOFF_FILE,
  OPTION,
  STAGES,
  STATUS,
  SUMMARY_LOG_FILES,
  SUMMARY_STAGES_LINE,
  TEMPLATES,
  TEST_RESULT,
} from './contract.mjs';
import { deriveConcernFromHandoff, readHandoffJson } from './handoff.mjs';
import { loadTemplate, renderTemplate } from './templates.mjs';
import { DriverError } from './util.mjs';
import fs from 'node:fs';
import path from 'node:path';

export function invokeAgent(state, agent, templateName, vars) {
  const template = loadTemplate(templateName);
  const renderVars = { run_dir: state.run_dir, ts: state.ts, args: state.args, ...vars };
  const rendered = renderTemplate(template, renderVars);
  state.current_stage = agent;
  state.awaiting = AWAITING.AGENT_HANDOFF;
  state.expected_handoff = HANDOFF_FILE[agent];
  state.gate = null;
  state.pending_template = templateName;
  state.pending_vars = vars;
  return { action: ACTIONS.INVOKE_AGENT, agent, task_prompt: rendered, run_dir: state.run_dir };
}

export function askUser(state, gateName, question) {
  const gate = GATES[gateName];
  if (!gate) throw new DriverError(`unknown gate "${gateName}"`);
  if (!GATE_HANDLERS[gateName]) throw new DriverError(`gate "${gateName}" has no handler`);
  state.awaiting = AWAITING.USER_RESPONSE;
  state.gate = gateName;
  state.expected_handoff = null;
  const action = { action: ACTIONS.ASK_USER, header: gate.header, question: question || gate.genericQuestion, options: gate.options };
  if (gate.followUp) action.follow_up = gate.followUp;
  return action;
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
  const template = loadTemplate(state.pending_template);
  const renderVars = { run_dir: state.run_dir, ts: state.ts, args: state.args, ...(state.pending_vars || {}) };
  const rendered = renderTemplate(template, renderVars);
  return { action: ACTIONS.INVOKE_AGENT, agent: state.current_stage, task_prompt: rendered, run_dir: state.run_dir };
}
