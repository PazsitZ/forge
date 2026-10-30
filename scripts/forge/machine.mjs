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
  FINDINGS_FOR_TEMPLATE,
  FINDINGS_HEADING,
  GATES,
  GATE_ID,
  HANDOFF_FILE,
  MODE,
  OPEN_QUESTION_TAGS,
  OPTION,
  PENDING_DOCS_HEADING,
  RETRY_CAP,
  STAGE_DEFAULT_TEMPLATE,
  STAGES,
  STATUS,
  SUMMARY_LOG_FILES,
  SUMMARY_STAGES_LINE,
  TEMPLATES,
  TEST_RESULT,
  VALIDATOR_STRIKES,
} from './contract.mjs';
import { deriveConcernFromHandoff, fingerprint, hasDetail, parseHandoff, readHandoffJson } from './handoff.mjs';
import { artifactFingerprint, gateView, pendingDocs, resumeGateView } from './gates.mjs';
import { validateStage } from './validators.mjs';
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

// R-P2-8: the same rule for contract findings, with the heading the finding
// format promises. A finding described to the host in prose is a finding the
// fixing agent never sees.
function findingsBlock(problems) {
  if (!Array.isArray(problems) || problems.length === 0) return '';
  return `\n\n${FINDINGS_HEADING}\n${problems.map((problem) => `- ${problem}`).join('\n')}`;
}

// R-P2-5: the Apply path of the docs gate is a second docs-writer run told which
// documents the first one could not grade.
function pendingDocsBlock(docs) {
  if (!Array.isArray(docs) || docs.length === 0) return '';
  return `\n\n${PENDING_DOCS_HEADING}\n${docs.map((doc) => `- ${doc}`).join('\n')}\n\nResolve each document listed above: apply the update or state the decision the user still owes. Write docs-updates.md and your handoff log again.`;
}

export function invokeAgent(state, agent, templateName, vars) {
  const template = loadTemplate(templateName);
  const renderVars = { run_dir: state.run_dir, ts: state.ts, args: state.args, ...vars };
  let rendered = renderTemplate(template, renderVars);
  // Order matters (R-P2-8): validator findings, then the user's own words, then
  // the handoff correction. The defect list is the part a paraphrase loses.
  const mapped = FINDINGS_FOR_TEMPLATE[templateName];
  const findings = mapped ? findingsBlock(state.findings?.[mapped]) : findingsBlock(state.pending_findings);
  rendered += findings;
  state.pending_findings = null;
  rendered += pendingDocsBlock(state.pending_docs);
  state.pending_docs = null;
  rendered += correctionBlock(state.pending_correction);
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

/**
 * The action shape for a gate, built from a view. Live and resume share it, which
 * is the only reason a resumed gate can be byte-identical to the live one
 * (AC-P2-15).
 */
function gateAction(state, gateName, view) {
  const gate = GATES[gateName];
  if (!gate) throw new DriverError(`unknown gate "${gateName}"`);
  if (!GATE_HANDLERS[gateName]) throw new DriverError(`gate "${gateName}" has no handler`);
  const action = {
    action: ACTIONS.ASK_USER,
    gate: gateName,
    header: gate.header,
    question: view.question,
    options: gate.options,
    // A gate belongs to a run, and says so: a host that keeps several runs going, or
    // quotes the question back later, cannot recover that otherwise.
    run_dir: state.run_dir,
  };
  if (gate.followUp) action.follow_up = gate.followUp;
  // R-P2-1: `digest` carries the validator findings and one-line lists; never
  // file contents. `present_first` is the full path of the artifact the human
  // should read before answering (R-P2-7).
  if (view.digest && view.digest.length) action.digest = view.digest;
  if (view.present_first) action.present_first = view.present_first;
  // R-P2-2: a contract failure against a confident handoff is reported as an
  // override, not hidden: the host says out loud that the agent claimed sure.
  if (view.certainty_override) action.certainty_override = view.certainty_override;
  return action;
}

export function askUser(state, gateName, question) {
  const view = gateView(state, gateName);
  if (question) view.question = question;
  const action = gateAction(state, gateName, view);
  state.awaiting = AWAITING.USER_RESPONSE;
  state.gate = gateName;
  state.expected_handoff = null;
  state.repeat_count = 0;
  state.gate_view = {
    gate: gateName,
    question: action.question,
    digest: action.digest ? [...action.digest] : [],
    present_first: action.present_first || null,
    certainty_override: action.certainty_override || null,
    fingerprint: artifactFingerprint(view),
  };
  // R-P1-5: a slip re-emits the pending action *unchanged*. Keeping the bytes
  // here is what makes "unchanged" mean identical rather than "regenerated and
  // hopefully the same".
  state.pending_action = action;
  return action;
}

/**
 * Re-present an unanswered gate after a resume. Same builder, and the stored view
 * is reused verbatim while the artifact behind it has not moved.
 */
export function resumeGate(state, gateName) {
  const action = gateAction(state, gateName, resumeGateView(state, gateName));
  state.pending_action = action;
  return action;
}

// ---- artifact contracts (R-P2-2, R-P2-8) ----------------------------------

/**
 * Record what the stage's artifact contract says about the file it just left.
 * The list feeds three places — the gate digest, the next revise prompt, and the
 * test-failure reason — so it is stored once rather than recomputed per consumer.
 * A validator that throws is reported and steps aside: an over-eager validator
 * must not be able to kill a run (phase hazard).
 */
export function recordFindings(state, stage) {
  const verdict = validateStage(state.run_dir, stage);
  if (verdict.error) {
    state.validator_errors = { ...(state.validator_errors || {}), [stage]: verdict.error };
  }
  state.findings = state.findings || {};
  if (verdict.ok || !verdict.problems.length) {
    delete state.findings[stage];
    if (state.finding_rounds) state.finding_rounds[stage] = 0;
    return [];
  }
  state.findings[stage] = verdict.problems;
  return verdict.problems;
}

/**
 * One correction round per contract finding, then the human (AC-P2-6).
 * Returns the re-invoke action while rounds remain, or null when the caller
 * should carry on with its own routing — which for every stage is a gate, so a
 * false-positive validator costs one extra subagent call and never a dead run.
 */
function findingsRound(state, stage) {
  if (!(state.findings?.[stage] || []).length) return null;
  state.finding_rounds = state.finding_rounds || {};
  const round = (state.finding_rounds[stage] || 0) + 1;
  // The field counts rounds granted, so it stops at the cap rather than climbing
  // past it: a reader of state.json sees "1" and knows the stage got its one round.
  if (round > VALIDATOR_STRIKES) {
    state.finding_rounds[stage] = VALIDATOR_STRIKES;
    return null;
  }
  state.finding_rounds[stage] = round;
  state.pending_findings = state.findings[stage];
  const action = invokeAgent(state, stage, retryTemplate(state, stage), state.pending_vars || {});
  action.note = `The ${stage} artifact does not meet its contract; re-invoked with the findings listed under "${FINDINGS_HEADING}".`;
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

// A `[BLOCKING]` plan question warns the human and stops a confident handoff, but it
// does not abort (R-P2-3) — approving it is a human's prerogative. What the history
// records is the decision, so a later reader sees "approved with two blocking
// questions open" rather than inferring there were none.
function recordBlockingApproval(state) {
  const blocking = (state.findings?.[STAGES.PLANNER] || []).filter((problem) => problem.includes(OPEN_QUESTION_TAGS.BLOCKING)).length;
  if (!blocking) return;
  state.history = state.history || [];
  state.history.push({ stage: STAGES.PLANNER, result: `approved-with-${blocking}-blocking`, at: nowIso() });
}

// Gate DATA lives in contract.mjs; what stays here is the routing each option
// produces. Cap handlers exist so the third round of any loop reaches the user
// instead of looping forever.
export const GATE_HANDLERS = {
  [GATE_ID.plan_approval](state, option, followUp) {
    if (option === OPTION.APPROVE) {
      recordBlockingApproval(state);
      return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_IMPLEMENT, {});
    }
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
  /**
   * R-P2-5, the fourth gap. `Apply` re-invokes docs-writer with the pending list
   * (`{pending_docs}` at the template level is impossible — the first pass has no
   * list, so an unfilled placeholder would reach the agent literally; the block is
   * appended instead). `Skip` finishes the run and the summary says what was
   * skipped. Free text at this gate IS the answer to the pending questions, so it
   * routes to Apply rather than re-asking.
   */
  [GATE_ID.docs_sync](state, option) {
    if (option === OPTION.SKIP) {
      state.docs_skipped = pendingDocs(state);
      return doneAction(state);
    }
    if (option === OPTION.APPLY) {
      state.pending_docs = pendingDocs(state);
      return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
    }
    return { action: ACTIONS.ABORT, reason: 'pipeline aborted at the living-docs gate.' };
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
  // The plan gate always opens, so a contract finding needs no correction round
  // here: it rides in the digest, and the Revise prompt carries it (R-P2-8).
  return askUser(state, GATE_ID.plan_approval);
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
    return askUser(state, GATE_ID.coder_unsure);
  }
  // A confident coder whose files do not match its own handoff is the case
  // SC-coder-2 exists for: fix it once, then ask (R-P2-2).
  const round = findingsRound(state, STAGES.CODER);
  if (round) return round;
  if ((state.findings?.[STAGES.CODER] || []).length) return askUser(state, GATE_ID.coder_unsure);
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
  // AC-P2-6: an empty review that claims confidence is a defect. One re-invoke to
  // produce findings, then the gate with the defect list either way.
  const round = findingsRound(state, STAGES.QA_REVIEWER);
  if (round) return round;
  return askUser(state, GATE_ID.review_approval);
}

export function processAfterTestWriter(state, handoff) {
  if (handoff.status === STATUS.ESCALATE || handoff.test_result === TEST_RESULT.FAIL) {
    state.escalations[STAGES.CODER] += 1;
    if (state.escalations[STAGES.CODER] < 3) {
      // AC-P2-8: the reason is never empty. A `source_bug` handoff with no prose
      // still has to tell the coder what broke, so the contract findings stand in.
      return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_TESTBUG, { escalate_reason: testFailureReason(state, handoff) });
    }
    return askUser(state, GATE_ID.testwriter_cap, `The test-writer has sent this back to the coder ${state.escalations[STAGES.CODER]} times. How would you like to proceed?`);
  }
  if (handoff.certainty !== CERTAINTY.SURE) {
    return askUser(state, GATE_ID.testwriter_unsure);
  }
  const round = findingsRound(state, STAGES.TEST_WRITER);
  if (round) return round;
  if ((state.findings?.[STAGES.TEST_WRITER] || []).length) return askUser(state, GATE_ID.testwriter_unsure);
  return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
}

// AC-P2-8 / SC-test-3: what the coder is told about the failure, in order of
// trust — the handoff's own reason, then its narrative, then the contract
// findings, then a sentence that at least names the event.
function testFailureReason(state, handoff) {
  const spoken = [
    handoff.escalate_reason,
    deriveConcernFromHandoff(state.run_dir, STAGES.TEST_WRITER),
  ].find((text) => hasDetail(text));
  if (spoken) return String(spoken).trim();
  const problems = state.findings?.[STAGES.TEST_WRITER] || [];
  if (problems.length) return problems.join('; ');
  return `the test-writer reported ${handoff.test_result || TEST_RESULT.FAIL} with no reason given — see ${HANDOFF_FILE[STAGES.TEST_WRITER]} in ${state.run_dir}`;
}

/**
 * R-P2-5: a docs handoff ends the *pipeline* but not always the run. Pending
 * living docs, or a docs-writer that is not confident, open `docs_sync`; only a
 * clean pass with nothing owed closes the run.
 */
export function processAfterDocsWriter(state, handoff) {
  const pending = Array.isArray(handoff?.docs_pending) ? handoff.docs_pending : pendingDocs(state);
  if (pending.length || handoff?.certainty !== CERTAINTY.SURE) {
    return askUser(state, GATE_ID.docs_sync);
  }
  return doneAction(state);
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

/**
 * R-P2-10: everything a run produced, assembled from the artifacts rather than
 * from memory, because the run may have finished in a session that no longer
 * exists. Six things, six sources:
 *
 *   files changed   coder + test-writer handoffs
 *   test result     test-writer handoff
 *   changelog       docs-writer handoff
 *   living docs     docs-writer lists, plus what the user skipped at the gate
 *   design doc      docs-writer's closure of the source doc
 *   logs            the files that actually exist
 *
 * `text` is what the host prints; `details` is the same information for anything
 * that has to read it rather than show it (P4's policy, a future report).
 */
export function composeSummary(state) {
  const runDir = state.run_dir;
  let filesTouched = [];
  let testFiles = [];
  let testResult = 'unknown';
  let changelog = '';
  let docs = {};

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
    docs = readHandoffJson(path.join(runDir, HANDOFF_FILE[STAGES.DOCS_WRITER]));
    changelog = docs.changelog || '';
  } catch {
    /* no docs-writer handoff */
  }

  const applied = Array.isArray(docs.docs_updated) ? docs.docs_updated : [];
  // `docs_skipped` is the user's answer at the docs gate, so a skipped document
  // is reported as skipped, never as pending: pending says "you still owe this".
  const skipped = Array.isArray(state.docs_skipped) ? state.docs_skipped : [];
  const pending = (Array.isArray(docs.docs_pending) ? docs.docs_pending : []).filter((doc) => !skipped.includes(doc));
  const designDoc = docs.design_doc
    ? { path: docs.design_doc, status: docs.design_doc_status ?? null, archived: docs.design_doc_archived ?? null }
    : null;
  const logs = SUMMARY_LOG_FILES.filter((f) => fs.existsSync(path.join(runDir, f))).map((f) => path.join(runDir, f));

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
  for (const [label, list] of [
    ['living docs applied', applied],
    ['living docs pending your decision', pending],
    ['living docs skipped', skipped],
  ]) {
    lines.push(`${label}:`);
    lines.push(list.length ? list.map((doc) => `- ${doc}`).join('\n') : '- none');
    lines.push('');
  }
  lines.push(
    'design doc:',
    designDoc
      ? `- ${designDoc.path} — ${designDoc.status}${designDoc.archived ? ` (archived: ${designDoc.archived})` : ''}`
      : '- none — idea-first run',
    ''
  );
  lines.push('logs:');
  for (const f of logs) lines.push(`- ${f}`);

  return {
    text: lines.join('\n'),
    details: {
      files_changed: [...filesTouched, ...testFiles],
      tests: { result: testResult },
      changelog,
      living_docs: { applied, pending, skipped },
      design_doc: designDoc,
      logs,
    },
  };
}

/**
 * The one place a run ends. `completed` is state, not just an action: a resume
 * of this directory has to answer "it is finished, here is the summary" instead
 * of re-invoking an agent for work that is already on disk (R-P2-6).
 */
export function doneAction(state) {
  const { text, details } = composeSummary(state);
  state.completed = true;
  state.awaiting = null;
  state.expected_handoff = null;
  state.gate = null;
  state.pending_action = null;
  return { action: ACTIONS.DONE, summary: text, details, run_dir: state.run_dir };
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
