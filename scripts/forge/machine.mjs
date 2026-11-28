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
  AUTO_SEND_CAP,
  PENDING_DOCS_HEADING,
  POLICY,
  REWORK_CAP,
  RUN_FILES,
  REWORK_CAUSE,
  RETRY_CAP,
  STAGE_DEFAULT_TEMPLATE,
  STAGES,
  STATUS,
  SUMMARY_LOG_FILES,
  SUMMARY_STAGES_LINE,
  TEMPLATES,
  REVIEW,
  TEST_RESULT,
  VALIDATOR_STRIKES,
  optionsHelp,
} from './contract.mjs';
import { deriveConcernFromHandoff, fingerprint, hasDetail, parseHandoff, readHandoffJson } from './handoff.mjs';
import { artifactFingerprint, gateView, pendingDocs, resumeGateView } from './gates.mjs';
import { bumpRework, reworkCap, reworkCount, reworkExhausted, resetRework } from './ledger.mjs';
import { trace } from './log.mjs';
import { validateStage } from './validators.mjs';
import { loadTemplate, renderTemplate } from './render.mjs';
import { DriverError, nowIso } from './util.mjs';
import fs from 'node:fs';
import path from 'node:path';
import * as policyAuto from './policy-auto.mjs';
import * as policyHuman from './policy-human.mjs';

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
  // A new send-back supersedes whatever send-back a cap gate had parked, so the
  // field never outlives the gate that set it.
  state.rework_gate = null;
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
  // R-P3-5: the template name, not its text — the text is reproducible from the
  // name plus the run directory, and a trail stuffed with prompts stops being a trail.
  trace({ stage: agent, template: templateName });
  state.pending_action = action;
  return action;
}

/**
 * What a policy is allowed to see about a gate: the facts, not the artifact text.
 * File contents stay out so a policy cannot be talked into a decision by prose an
 * agent wrote (R-P4-1), and so the same descriptor can be rebuilt on a machine that
 * no longer has the files.
 *
 * `problems` is the contract verdict and `findings` what the stage itself reported.
 * They stay apart: one sends an artifact back for a formatting complaint, the other
 * for a source bug, and a policy that conflated them picks the wrong victim.
 * `sends` is what makes "one send-back per gate" (R-P4-3) a fact in state rather
 * than a hope.
 */
export function gateDescriptor(state, gateName, action) {
  const gate = GATES[gateName] || {};
  const stage = gate.stage || state.current_stage;
  const verdict = state.verdicts?.[stage] || {};
  return {
    id: gateName,
    stage: stage || null,
    run_dir: state.run_dir,
    artifact: action?.present_first?.path || (gate.artifact ? path.join(state.run_dir, gate.artifact) : null),
    header: gate.header || null,
    // A policy that has no rule still has to say what it could not choose between, or its
    // abort reads like a stack trace to the person who has to finish the run.
    options: gate.options || [],
    question: action?.question || null,
    digest: action?.digest ? [...action.digest] : [],
    certaintyOverride: Boolean(action?.certainty_override),
    problems: verdict.problems || [],
    findings: verdict.findings || [],
    blocking: verdict.blocking || 0,
    blockingQuestions: verdict.blockingQuestions || [],
    reportedIssues: verdict.overall === REVIEW.ISSUES_FOUND,
    testResult: verdict.result || null,
    docsPending: pendingDocs(state),
    defects: (state.last_defects && state.last_defects.list) || [],
    args: state.args,
    sends: state.auto_sends?.[gateName] || 0,
    sendCap: AUTO_SEND_CAP,
  };
}

/**
 * R-P4-1: answer the gate the way the run's policy says, or leave it open.
 *
 * `human` declines, so the gate stays exactly as P1-P3 left it. `auto` returns a
 * label which goes through the *same* `GATE_HANDLERS` a typed answer uses — one
 * machine, two answer sources (AC-P4-12). The label, the reason and the policy land
 * on the event trail under `policy`.
 *
 * Both the live gate and the resumed one come through here, and it writes
 * `pending_action` itself: the stored bytes must include the policy preview, or a
 * slip after a resume would re-emit a gate without the fields the human was first
 * shown. Returns the replacement action, or null when the gate shown stands.
 */
function policyAnswer(state, action) {
  const gateName = action.gate;
  const decided = resolveWith(state, gateName, action, state.policy === POLICY.AUTO ? policyAuto : policyHuman);
  if (decided) {
    // A choice that sent work on leaves nothing pending. An abort keeps its own
    // record of where the run stopped.
    if (decided.action !== ACTIONS.ASK_USER && decided.action !== ACTIONS.ABORT) state.pending_action = null;
    return decided;
  }
  // R-P4-6: a human sees who is answering, and what the unattended rule would have
  // done at this exact gate. Showing the alternative is what makes the two policies
  // comparable instead of two separate superstitions.
  action.policy = state.policy || POLICY.HUMAN;
  try {
    const preview = policyAuto.resolve(gateDescriptor(state, gateName, action));
    // Same rule as the trail: where auto has no rule, the preview says it abstained rather than
    // showing "Abort" as the option a person would have been offered.
    action.auto = {
      choice: preview.abort ? null : preview.choice,
      ...(preview.abort ? { abstained: true } : {}),
      reason: preview.reason,
    };
  } catch {
    // A preview is a courtesy: a policy that cannot produce one for a human run has
    // no business being shown, and it must not replace the gate itself.
  }
  state.pending_action = action;
  return null;
}

// One resolution per gate call, whichever policy was asked. A policy that throws is
// a bug in the policy, and a bug in the policy must not take a run down (AC-P1-14):
// the error is recorded on state, the gate stays open, and a human answers instead.
function resolveWith(state, gateName, action, policy) {
  const descriptor = gateDescriptor(state, gateName, action);
  let resolution;
  try {
    resolution = policy.resolve(descriptor);
  } catch (e) {
    state.policy_errors = { ...(state.policy_errors || {}), [gateName]: e.message || String(e) };
    return null;
  }
  if (!resolution || !resolution.choice) return null;

  const option = resolution.choice;
  // F-10: an abstention is not an answer. "Abort" is a legal label at most gates, so a trail line
  // carrying it let an audit of events.jsonl alone read "the run was stopped by a decision" where
  // the machine actually said it had no rule. The route is still abort; the record says nobody chose.
  trace({
    policy: POLICY.AUTO,
    gate: gateName,
    answer: resolution.abort ? null : option,
    ...(resolution.abort ? { abstained: true } : {}),
    interpretation: resolution.reason,
    ...(descriptor.certaintyOverride ? { override: true } : {}),
  });

  // The answer has to be one this gate offers. A handler reads an unknown string as
  // "the last branch", which is usually Abort, so an invented label would end a run
  // nobody chose to end.
  const options = GATES[gateName]?.options || [];
  // `abort: true` is the policy saying "I have no rule here, end the run" (R-P4-5) rather
  // than naming a gate option. Aborting is a verb the policy is allowed to choose, so it must
  // not be run through the option membership test below — doing that made the driver report
  // its own abstention as a contradiction: "answered coder_unsure with \"Abort\", which is not
  // one of its options … auto policy has no rule for gate coder_unsure".
  if (resolution.abort) {
    return { action: ACTIONS.ABORT, reason: resolution.reason };
  }
  const decided = options.includes(option)
    ? GATE_HANDLERS[gateName](state, option, autoFollowUp(gateName, resolution))
    : {
        action: ACTIONS.ABORT,
        reason: `auto policy answered ${gateName} with "${option}", which is not one of its options (${options.join(' | ')}). Stopping rather than guessing.`,
      };
  if (resolution.send_back) {
    state.auto_sends = { ...(state.auto_sends || {}), [gateName]: descriptor.sends + 1 };
  }
  // R-P4-3, R-P4-4: an auto abort carries the condition that caused it, because one
  // line of reason is all the morning report gets.
  if (decided.action === ACTIONS.ABORT && resolution.reason && !(decided.reason || '').includes(resolution.reason)) {
    decided.reason = `${decided.reason || ''} ${resolution.reason}`.trim();
  }
  return decided;
}

// R-P4-8: a send-back still has to tell the next agent what to act on. Every
// send-back template carries a text placeholder, so an empty string would reach the
// agent as a literal blank; the policy's own reason stands in, and the findings
// block (R-P2-8) rides along with it verbatim.
function autoFollowUp(gateName, resolution) {
  if (gateName === GATE_ID.review_approval) {
    return `Apply every finding in ${RUN_FILES.REVIEW_FINDINGS}, then report what changed. (${resolution.reason})`;
  }
  return resolution.reason;
}

// The parts of a validator's verdict a policy reads. Kept small on purpose: state
// is rewritten on every `next`, and the full verdict carries paths nobody outside
// this file asks for.
function verdictSnapshot(verdict) {
  if (!verdict || verdict.error) return { ok: true, problems: [], error: verdict?.error || null };
  return {
    ok: Boolean(verdict.ok),
    problems: verdict.problems || [],
    // What the stage itself reported — review issue lines, not contract findings. The
    // two must stay separable: one is "the file is malformed", the other is "the code
    // is wrong", and the auto policy sends different work back for each.
    findings: verdict.findings || [],
    blocking: verdict.blocking || 0,
    blockingQuestions: verdict.blockingQuestions || [],
    overall: verdict.overall || null,
    result: verdict.result || null,
  };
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
    // F-11: what each choice does, so a host with a picker tool can offer the options
    // without inventing the descriptions and a host without one can print the same lines
    // as text. Same words either way, because the human is answering one question.
    option_help: optionsHelp(gate.options, gate.help),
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
  // R-P3-2: the cap gate reports what it is capping. Read from state rather than
  // from the view, because the stored view of a live gate and a resumed one are
  // the same bytes — the cause and its count have to survive both.
  if (gateName === GATE_ID.rework_cap && state.rework_gate) {
    action.cause = state.rework_gate.cause;
    action.count = state.rework_gate.count;
    action.cap = state.rework_gate.cap;
  }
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
  // R-P1-5: a slip re-emits the pending action *unchanged*, so the stored bytes are
  // written by `policyAnswer` — including the policy fields, which are part of what
  // the human was first shown. R-P4-1: under `auto` the gate never waits.
  const decided = policyAnswer(state, action);
  return decided || action;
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
  // R-P4-2: keep the numbers, not only the prose. A policy that re-read the
  // artifact would reach its own verdict on the same file, and two verdicts on one
  // artifact is how a run ends up arguing with itself.
  state.verdicts = { ...(state.verdicts || {}), [stage]: verdictSnapshot(verdict) };
  state.findings = state.findings || {};
  if (verdict.ok || !verdict.problems.length) {
    delete state.findings[stage];
    if (state.finding_rounds) state.finding_rounds[stage] = 0;
    return [];
  }
  state.findings[stage] = verdict.problems;
  trace({ defects: verdict.problems });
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
  // R-P3-5: the trail records the rejection with its defects, so a run that ended
  // here can still be read as "three handoffs, same three complaints".
  trace({ stage, defects: list, retry: count });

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

// ---- rework budgets (R-P3-1, R-P3-2, R-P3-3) ------------------------------

/**
 * What `Retry` at the cap gate re-does, per cause — the same send-back the cause
 * means, with the context the blocked round carried.
 *
 * Keyed by the contract's cause ids so a cause cannot gain a budget without also
 * gaining a route (checked in tests/scripts/contract.test.mjs).
 */
export const REWORK_RETRY = {
  [REWORK_CAUSE.PLANNER_REVISE](state, vars) {
    state.after_planner = AFTER_PLANNER.GATE;
    return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_REVISE, { correction: vars.correction || '' });
  },
  [REWORK_CAUSE.PLANNER_ESCALATION](state, vars) {
    state.after_planner = AFTER_PLANNER.CODER;
    return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_ESCALATION, { escalate_reason: vars.escalate_reason || '' });
  },
  [REWORK_CAUSE.CODER_CLARIFY](state, vars) {
    return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_CLARIFY, { clarification: vars.clarification || '' });
  },
  [REWORK_CAUSE.CODER_REVIEW_FIX](state) {
    return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_REVIEW, {});
  },
  [REWORK_CAUSE.CODER_USER_FIX](state, vars) {
    return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_USER, { instruction: vars.instruction || '' });
  },
  [REWORK_CAUSE.CODER_TEST_FIX](state, vars) {
    return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_TESTBUG, { escalate_reason: vars.escalate_reason || '' });
  },
  // D3: the findings named tests, so the stage that owns tests gets them. The test-writer's
  // own prompt already opens on review-findings.md, so no new template is needed.
  [REWORK_CAUSE.TESTWRITER_REVIEW_FIX](state) {
    return invokeAgent(state, STAGES.TEST_WRITER, TEMPLATES.TEST_WRITER, {});
  },
};

/**
 * What `Proceed anyway` means, per cause, spelled as the next invoke rather than
 * as "continue" — a human deciding to accept an unfinished loop is entitled to
 * know which stage takes it next (R-P3-3). The routes are the ones the five old
 * cap gates took; only the sentence around them changed.
 */
export const REWORK_ADVANCE = {
  [REWORK_CAUSE.PLANNER_REVISE]: { stage: STAGES.CODER, template: TEMPLATES.CODER_IMPLEMENT },
  [REWORK_CAUSE.PLANNER_ESCALATION]: { stage: STAGES.QA_REVIEWER, template: TEMPLATES.QA_REVIEWER },
  [REWORK_CAUSE.CODER_CLARIFY]: { stage: STAGES.QA_REVIEWER, template: TEMPLATES.QA_REVIEWER },
  [REWORK_CAUSE.CODER_REVIEW_FIX]: { stage: STAGES.TEST_WRITER, template: TEMPLATES.TEST_WRITER },
  [REWORK_CAUSE.CODER_USER_FIX]: { stage: STAGES.TEST_WRITER, template: TEMPLATES.TEST_WRITER },
  [REWORK_CAUSE.CODER_TEST_FIX]: { stage: STAGES.DOCS_WRITER, template: TEMPLATES.DOCS_WRITER },
  [REWORK_CAUSE.TESTWRITER_REVIEW_FIX]: { stage: STAGES.DOCS_WRITER, template: TEMPLATES.DOCS_WRITER },
};

// ---- D3: who can act on a finding -----------------------------------------

// A finding is workable by the coder only if some named path is outside `tests/`: the
// coder's own definition forbids it from writing there, so a test-only finding sent to
// the coder produced an empty round, three strikes and a gate (D3).
const PATH_TOKEN = /(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+|[A-Za-z0-9_-]+\.[A-Za-z]{1,5}\b/g;
const TEST_PATH = /(^|\/)tests\/(?!\/)\S+|(^|\/)__tests__\/\S+|^test_[^\/]+\.[a-z]+$|_[tT]est\.[a-z]+$|\.(test|spec)\.[a-z]+$/;

/**
 * The stage that can act on a set of findings.
 *
 * All paths test-only → the test-writer. Anything else — a source path, mixed paths, or
 * no path at all — → the coder, which is today's behaviour and the safe default: the
 * test-writer sees the review anyway, so a mixed round loses nothing the coder can do.
 */
export function ownerOfFindings(lines) {
  const paths = [];
  for (const line of Array.isArray(lines) ? lines : [lines]) {
    for (const match of String(line || '').matchAll(PATH_TOKEN)) {
      const token = match[0].replace(/[.,;)]+$/, '');
      if (token.includes('/') || token.includes('.')) paths.push(token);
    }
  }
  if (paths.length === 0) return STAGES.CODER;
  return paths.every((p) => TEST_PATH.test(p)) ? STAGES.TEST_WRITER : STAGES.CODER;
}

// Findings as stored on state by the validator snapshot; absent for a stage that never
// produced a review.
const TEST_ONLY_NOTE =
  'The findings named only test files, so the test-writer got them: the coder is barred from editing tests/.';

function reviewFindingLines(state) {
  return (state.verdicts && state.verdicts[STAGES.QA_REVIEWER] && state.verdicts[STAGES.QA_REVIEWER].findings) || [];
}

/**
 * Spend one round of `cause`, then either send the work back or stop and ask.
 *
 * This is the single place a rework budget is spent, which is what lets a count be
 * audited: `state.ledger[cause]` moves here and nowhere else. `sendBack` is the
 * cause's own re-invoke, kept at the call site because only the caller knows what
 * the next agent has to be told.
 */
function rework(state, cause, vars, sendBack) {
  const count = bumpRework(state, cause);
  trace({ rework: { cause, count, cap: reworkCap(cause, state) } });
  if (!reworkExhausted(state, cause)) {
    state.rework_gate = null;
    return sendBack();
  }
  // Keep what the blocked round would have used: `Retry` has to perform the same
  // send-back, and a cap gate that lost the reason would refund a round the agent
  // then fills with less information than it had the first time.
  state.rework_gate = { cause, count, cap: reworkCap(cause, state), vars: vars || {} };
  return askUser(state, GATE_ID.rework_cap);
}

/** Note a cap override in history, so "why is this half-finished work approved?" has an answer. */
function recordCapOverride(state, kind, cause) {
  state.history = state.history || [];
  state.history.push({ stage: state.current_stage, result: `${kind}:${cause}`, at: nowIso() });
  trace({ route: `${kind}:${cause}` });
}

/**
 * F-8: end the run and leave the state file saying so.
 *
 * Until an abort wrote a marker, an ended run kept `completed: false` and its open gate, so
 * `status` reported "running" for a run a person had closed, and the only place the truth
 * lived was the last line of events.jsonl — a file `status` reads as decoration. The gate is
 * cleared with the reason recorded, because "aborted" next to a pending gate asks the reader
 * to answer a question that no longer exists.
 *
 * An auto policy abstaining is NOT this: that parks a run with its gate open so a person can
 * answer it later (F-10 covers how that is recorded).
 */
export function terminalAbort(state, reason) {
  state.aborted = true;
  state.abort_reason = reason;
  state.awaiting = null;
  state.gate = null;
  return { action: ACTIONS.ABORT, reason };
}

/** What a run with nothing owed answers with: its summary, or the abort that ended it. */
export function terminalAction(state) {
  if (state.aborted) {
    return { action: ACTIONS.ABORT, reason: `already aborted: ${state.abort_reason || 'no reason recorded'}` };
  }
  return doneAction(state);
}

// Gate DATA lives in contract.mjs; what stays here is the routing each option
// produces. The cap handler is the one gate every budget exhausted route reaches,
// so the third round of any loop reaches the user instead of looping forever.
export const GATE_HANDLERS = {
  [GATE_ID.plan_approval](state, option, followUp) {
    if (option === OPTION.APPROVE) {
      recordBlockingApproval(state);
      return invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_IMPLEMENT, {});
    }
    if (option === OPTION.REVISE) {
      const correction = followUp || '';
      return rework(state, REWORK_CAUSE.PLANNER_REVISE, { correction }, () => {
        state.after_planner = AFTER_PLANNER.GATE;
        return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_REVISE, { correction });
      });
    }
    return terminalAbort(state, 'pipeline aborted at plan approval.');
  },
  /**
   * R-P3-3: the one cap gate. `Retry` refunds that cause and performs the send-back
   * the cap blocked; `Proceed anyway` advances and records that it did; the other
   * budgets are untouched either way, so a second loop is not quietly shortened by
   * the first one.
   *
   * `Proceed anyway` leaves the cause spent: the human accepted the work as it
   * stands, so the loop that produced it does not come back for another three
   * rounds on the same run.
   */
  [GATE_ID.rework_cap](state, option) {
    const pending = state.rework_gate || null;
    const cause = pending?.cause || null;
    if (option === OPTION.RETRY && cause && REWORK_RETRY[cause]) {
      recordCapOverride(state, 'retry', cause);
      resetRework(state, cause);
      return REWORK_RETRY[cause](state, pending.vars || {});
    }
    if (option === OPTION.PROCEED_ANYWAY) {
      const advance = cause ? REWORK_ADVANCE[cause] : null;
      recordCapOverride(state, 'proceed-anyway', cause || 'unknown');
      if (!advance) return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
      return invokeAgent(state, advance.stage, advance.template, {});
    }
    return terminalAbort(state, `pipeline aborted: ${cause || 'this'} reached its rework limit of ${REWORK_CAP}.`);
  },
  [GATE_ID.coder_unsure](state, option, followUp) {
    if (option === OPTION.GO_BACK_TO_PLANNER) {
      const reason = deriveConcernFromHandoff(state.run_dir, STAGES.CODER);
      return rework(state, REWORK_CAUSE.PLANNER_ESCALATION, { escalate_reason: reason }, () => {
        state.after_planner = AFTER_PLANNER.CODER;
        return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_ESCALATION, { escalate_reason: reason });
      });
    }
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.QA_REVIEWER, TEMPLATES.QA_REVIEWER, {});
    const clarification = followUp || '';
    return rework(state, REWORK_CAUSE.CODER_CLARIFY, { clarification }, () =>
      invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_CLARIFY, { clarification }),
    );
  },
  [GATE_ID.review_approval](state, option, followUp) {
    if (option === OPTION.APPROVE) return invokeAgent(state, STAGES.TEST_WRITER, TEMPLATES.TEST_WRITER, {});
    if (option === OPTION.FIX) {
      const instruction = followUp || '';
      // D3 again: "Fix the findings" is answered by whoever can edit what the findings name.
      // The user's own words decide when they name a path; otherwise the review's list does.
      const owner = ownerOfFindings(instruction.trim() ? [instruction] : reviewFindingLines(state));
      if (owner === STAGES.TEST_WRITER) {
        const action = rework(state, REWORK_CAUSE.TESTWRITER_REVIEW_FIX, { instruction }, () =>
          invokeAgent(state, STAGES.TEST_WRITER, TEMPLATES.TEST_WRITER, {}),
        );
        if (action.action === ACTIONS.INVOKE_AGENT) action.note = TEST_ONLY_NOTE;
        return action;
      }
      return rework(state, REWORK_CAUSE.CODER_USER_FIX, { instruction }, () =>
        invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_USER, { instruction }),
      );
    }
    return terminalAbort(state, 'pipeline aborted at review approval.');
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
    return terminalAbort(state, `pipeline aborted: ${stage} handoff stayed invalid after ${RETRY_CAP} attempts.`);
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
    return terminalAbort(state, 'pipeline aborted at the living-docs gate.');
  },
  [GATE_ID.testwriter_unsure](state, option) {
    if (option === OPTION.PROCEED_ANYWAY) return invokeAgent(state, STAGES.DOCS_WRITER, TEMPLATES.DOCS_WRITER, {});
    if (option === OPTION.FIX_ISSUE) {
      const reason = deriveConcernFromHandoff(state.run_dir, STAGES.TEST_WRITER);
      return rework(state, REWORK_CAUSE.CODER_TEST_FIX, { escalate_reason: reason }, () =>
        invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_TESTBUG, { escalate_reason: reason }),
      );
    }
    return terminalAbort(state, 'pipeline aborted at test review.');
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
    const escalate_reason = handoff.escalate_reason || '';
    return rework(state, REWORK_CAUSE.PLANNER_ESCALATION, { escalate_reason }, () => {
      state.after_planner = AFTER_PLANNER.CODER;
      return invokeAgent(state, STAGES.PLANNER, TEMPLATES.PLANNER_ESCALATION, { escalate_reason });
    });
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
    const escalate_reason = handoff.escalate_reason || '';
    // D3: the reviewer named the coder, but if every path in its findings is a test file,
    // the coder cannot act on the work — its definition bars it from `tests/`. Send it to
    // the stage that owns tests, and say why in the trail and the digest.
    if (ownerOfFindings(reviewFindingLines(state)) === STAGES.TEST_WRITER) {
      const action = rework(state, REWORK_CAUSE.TESTWRITER_REVIEW_FIX, { escalate_reason }, () =>
        invokeAgent(state, STAGES.TEST_WRITER, TEMPLATES.TEST_WRITER, {}),
      );
      if (action.action === ACTIONS.INVOKE_AGENT) action.note = TEST_ONLY_NOTE;
      return action;
    }
    return rework(state, REWORK_CAUSE.CODER_REVIEW_FIX, { escalate_reason }, () =>
      invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_REVIEW, {}),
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
    // AC-P2-8: the reason is never empty. A `source_bug` handoff with no prose
    // still has to tell the coder what broke, so the contract findings stand in. It
    // is computed once and stored, so the cap gate and a later `Retry` quote the
    // same reason the first fix round got.
    const escalate_reason = testFailureReason(state, handoff);
    return rework(state, REWORK_CAUSE.CODER_TEST_FIX, { escalate_reason }, () =>
      invokeAgent(state, STAGES.CODER, TEMPLATES.CODER_FIX_TESTBUG, { escalate_reason }),
    );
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
  const next = routeFromStage(state, stage, handoff);
  // R-P3-5: the route decision is the interesting part of the record — "the coder
  // finished sure, so the qa-reviewer ran" is what a reader of events.jsonl wants.
  trace({
    stage,
    route: next.agent ? `${next.action}:${next.agent}` : next.gate ? `${next.action}:${next.gate}` : next.action,
  });
  return next;
}

function routeFromStage(state, stage, handoff) {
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
  // R-P3-7: `status` on a finished run has to point at the result, so the summary the
  // human was shown is kept, not only the fact that the run ended.
  state.summary = text;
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
