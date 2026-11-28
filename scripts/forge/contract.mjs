// contract.mjs — the single source of truth for the pipeline's vocabulary.
//
// Gate ids, stage names, option labels, enum literals, handoff fields,
// artifact names, template names and section headings live HERE and nowhere
// else (D2). `p0_contract_single_source`, `p0_contract_agents` and
// `p0_contract_templates` are the alarm that fires when a later master change
// renames something without a contract update.
//
// Two conventions keep this file honest:
//   - Maps are keyed by COMPUTED reference (`[STAGES.QA_REVIEWER]: …`), never
//     by a quoted stage name, so no source file outside this one — and no
//     scanner blind spot — has to carry the literal.
//   - Id sets are derived from their own keys (`GATE_ID` below), so an id
//     cannot exist in a switch statement that does not exist in `GATES`.
//
// Provenance is noted inline: DRIVER = read out of take-1 forge-driver.mjs;
// AGENTS = declared in that agent's handoff contract.

// ---- stages ---------------------------------------------------------------

export const STAGES = {
  PLANNER: 'planner',
  CODER: 'coder',
  QA_REVIEWER: 'qa-reviewer',
  TEST_WRITER: 'test-writer',
  DOCS_WRITER: 'docs-writer',
};

// DRIVER: routeAfterStage / seedState ordering.
export const STAGE_ORDER = [STAGES.PLANNER, STAGES.CODER, STAGES.QA_REVIEWER, STAGES.TEST_WRITER, STAGES.DOCS_WRITER];

// DRIVER: doResume scanOrder — handoff presence, most-advanced first.
// `DOCS_WRITER` leads (R-P2-7): a docs handoff does not always mean the run is
// over — pending living docs reopen the sync gate, so a resume has to read it
// rather than declare the directory finished.
export const RESUME_SCAN_ORDER = [STAGES.DOCS_WRITER, STAGES.TEST_WRITER, STAGES.QA_REVIEWER, STAGES.CODER, STAGES.PLANNER];



// ---- actions (driver → host) ---------------------------------------------

// D3: `error` is reserved for the unrecoverable — no state file, an unwritable
// run directory, a contract violation in the driver's own data. A protocol slip
// is not unrecoverable; it gets the pending action back with a `note`, or
// `wait` when repeating the slip adds nothing.
export const ACTIONS = {
  INVOKE_AGENT: 'invoke_agent',
  ASK_USER: 'ask_user',
  WAIT: 'wait',
  DONE: 'done',
  ABORT: 'abort',
  ERROR: 'error',
};

// ---- state machine vocabulary --------------------------------------------

// DRIVER: loadState/doNext — what the driver is waiting on.
export const AWAITING = { AGENT_HANDOFF: 'agent_handoff', USER_RESPONSE: 'user_response' };

// DRIVER: processAfterPlanner — where a fresh planner handoff routes. `CODER`
// is a stage id so a revise-then-implement round needs no extra literal.
export const AFTER_PLANNER = { GATE: 'gate', CODER: STAGES.CODER };

// ---- enums --------------------------------------------------------------

// AGENTS: every agent's front-matter declares these three literals.
export const CERTAINTY = { SURE: 'sure', UNSURE: 'unsure', DONT_KNOW: 'dont-know' };
export const STATUS = { DONE: 'done', ESCALATE: 'escalate' };
// AGENTS: test-writer front-matter `"test_result": "pass | fail"`.
export const TEST_RESULT = { PASS: 'pass', FAIL: 'fail' };


// ---- run files ----------------------------------------------------------

// Files the driver names, whether or not it reads them.
export const RUN_FILES = {
  PLAN: 'plan.md',
  REVIEW_FINDINGS: 'review-findings.md',
  DOCS_UPDATES: 'docs-updates.md',
  STATE: '.forge-state.json',
  // R-P3-4: one JSON object per emitted action, append-only. This is the file a
  // failed run is diagnosed from, since state.json only ever holds the last one.
  EVENTS: 'events.jsonl',
};

// R-P3-6: `.forge-state.json` declares which driver wrote it. A state file from
// an older driver is refused rather than reinterpreted, because a missing field
// in an old file is indistinguishable from a cleared one.
export const STATE_VERSION = 2;

// R-P3-5: the fields a decision-trail line carries. Listed here because a field
// that exists in only one file is a field nobody can query: `nightly/` and `status`
// read these names, and they must agree with what the driver writes.
export const EVENT_KEYS = [
  'stage',
  'gate',
  'template',
  'answer',
  // Set when a policy stopped a run because it has no rule for the gate. `answer` is dropped from
  // a record when it is null, so without this field an abstention and a plain stop look identical.
  'abstained',
  'interpretation',
  'route',
  'rework',
  'retry',
  'defects',
  'policy',
  'resume',
];

// What a resumed run was rebuilt from, as recorded on the `resumed` line (R-P3-9).
export const TRAIL_FOUND = { STATE: 'state', ARTIFACTS: 'artifacts' };

// Each stage's handoff log filename — the file the driver waits on.
export const HANDOFF_FILE = {
  [STAGES.PLANNER]: 'planner.md',
  [STAGES.CODER]: 'coder.md',
  [STAGES.QA_REVIEWER]: 'qa-reviewer.md',
  [STAGES.TEST_WRITER]: 'test-writer.md',
  [STAGES.DOCS_WRITER]: 'docs-writer.md',
};

// Stage → artifacts it must produce, handoff log included (SC-artifact-1).
export const ARTIFACTS = {
  [STAGES.PLANNER]: [RUN_FILES.PLAN, HANDOFF_FILE[STAGES.PLANNER]],
  [STAGES.CODER]: [HANDOFF_FILE[STAGES.CODER]],
  [STAGES.QA_REVIEWER]: [RUN_FILES.REVIEW_FINDINGS, HANDOFF_FILE[STAGES.QA_REVIEWER]],
  [STAGES.TEST_WRITER]: [HANDOFF_FILE[STAGES.TEST_WRITER]],
  [STAGES.DOCS_WRITER]: [RUN_FILES.DOCS_UPDATES, HANDOFF_FILE[STAGES.DOCS_WRITER]],
};

// D8 / R-P3-1: the ledger key list, and what each cause means on screen. One
// budget per cause, because the old shared integer stood for four different
// loops and quit during normal work (F7).
//
// Each entry says what is being sent back (`stage`), which file the cap gate
// shows (`artifact`/`heading`), how the question names the loop in plain words
// (`plain`), and what `Proceed anyway` would concretely do (`advance_says`).
// The routing itself lives in machine.mjs, as for every gate.
export const REWORK_CAUSES = {
  planner_revise: {
    stage: STAGES.PLANNER,
    plain: 'The plan has been sent back for revision',
    artifact: RUN_FILES.PLAN,
    heading: 'Plan',
    advance_says: 'hand this plan to the coder with no further revision round',
  },
  planner_escalation: {
    stage: STAGES.PLANNER,
    plain: 'The coder has sent this work back to the planner',
    artifact: RUN_FILES.PLAN,
    heading: 'Plan',
    advance_says: 'send the coder\'s current work to the qa-reviewer without asking the planner again',
  },
  coder_clarify: {
    stage: STAGES.CODER,
    plain: 'The coder has been sent back for clarification',
    artifact: HANDOFF_FILE[STAGES.CODER],
    heading: 'Coder handoff',
    advance_says: 'send the coder\'s current work to the qa-reviewer without another clarification round',
  },
  coder_review_fix: {
    stage: STAGES.CODER,
    plain: 'The qa-reviewer has sent this work back to the coder',
    artifact: RUN_FILES.REVIEW_FINDINGS,
    heading: 'Review findings',
    advance_says: 'go to the test-writer with the review findings still open',
  },
  coder_user_fix: {
    stage: STAGES.CODER,
    plain: 'You have asked the coder to fix the same work',
    artifact: RUN_FILES.REVIEW_FINDINGS,
    heading: 'Review findings',
    advance_says: 'go to the test-writer with your fix instructions unverified',
  },
  coder_test_fix: {
    stage: STAGES.CODER,
    plain: 'The test-writer has sent a failing test back to the coder',
    artifact: HANDOFF_FILE[STAGES.TEST_WRITER],
    heading: 'Test-writer handoff',
    advance_says: 'go to the docs-writer with the tests still failing',
  },
  // D3: a review finding that names only test files cannot be worked by the coder, whose
  // definition bars it from `tests/`. The work goes to the stage that owns tests, and the
  // cause says so — a silent re-route would read as the pipeline ignoring the escalation.
  testwriter_review_fix: {
    stage: STAGES.TEST_WRITER,
    plain: 'The review findings name only test files, which the coder is barred from editing',
    artifact: RUN_FILES.REVIEW_FINDINGS,
    heading: 'Review findings',
    advance_says: 'go to the docs-writer with the review findings still open',
  },
};

// Id handles derived from the key list, so a handler map cannot name a cause the
// ledger does not track (same pattern as GATE_ID).
export const REWORK_CAUSE = Object.fromEntries(Object.keys(REWORK_CAUSES).map((id) => [id.toUpperCase(), id]));
export const REWORK_CAUSE_IDS = Object.keys(REWORK_CAUSES);

// R-P3-1: every cause gets 3 rounds. The number matches the handoff retry cap so
// a run has one ceiling to reason about, not two.
export const REWORK_CAP = 3;

// DRIVER: composeSummary log list — display order, each stage's artifact beside the
// log that produced it (plan with planner, review-findings with qa-reviewer,
// docs-updates with docs-writer), and only files that exist are listed.
// R-P3-7: the vocabulary of the `status` report, kept here so a host or a report
// can name these states without copying strings out of run.mjs.
// `aborted` is its own status, not `done`: a run a person ended and a run that produced
// its summary answer different questions (F-8).
export const RUN_STATUS = { RUNNING: 'running', DONE: 'done', ABORTED: 'aborted', NO_STATE: 'no_state' };

// `awaiting` in state is written for the machine; these are the words a human
// reads. The `null` key covers a finished run, which awaits nothing.
export const AWAITING_LABEL = { [AWAITING.USER_RESPONSE]: 'user', [AWAITING.AGENT_HANDOFF]: 'agent', null: 'none' };

// How the driver is invoked, for the "do this next" line of `status`.
export const CLI_COMMAND = 'node scripts/forge-driver.mjs';

export const SUMMARY_LOG_FILES = [
  HANDOFF_FILE[STAGES.PLANNER],
  RUN_FILES.PLAN,
  HANDOFF_FILE[STAGES.CODER],
  HANDOFF_FILE[STAGES.QA_REVIEWER],
  RUN_FILES.REVIEW_FINDINGS,
  HANDOFF_FILE[STAGES.TEST_WRITER],
  HANDOFF_FILE[STAGES.DOCS_WRITER],
  RUN_FILES.DOCS_UPDATES,
  // R-P3-11: the trail is part of what a run leaves behind, and a finished run is
  // where a reader looks for it.
  RUN_FILES.EVENTS,
];

// ---- handoff contract (SC-handoff-1..4) ---------------------------------

// AGENTS: each agent's "Part 1 — JSON front-matter" block.
// Required = present and non-null. The escalate trio is deliberately NOT here:
// master's own payload template shows it null in the normal case
// (`"escalate": false, "escalate_to": null`), so requiring a value would reject
// every healthy handoff. validateHandoff checks the trio for consistency instead
// — escalate:true demands the other two (R-P1-2).
//
// `agent` and `ts` stay required: four of the five specs list them in their payload block.
// planner.md alone hid them in prose above the block, so its first real run wrote the block
// and nothing else, and its handoff was rejected on a key the JSON never showed. AC-P0-4 now
// compares key-by-key against the block, which is what caught that spec as the outlier.
const COMMON_HANDOFF_REQUIRED = ['agent', 'ts', 'status', 'certainty', 'log_path'];
const COMMON_HANDOFF_CONDITIONAL = ['escalate', 'escalate_to', 'escalate_reason'];
const COMMON_HANDOFF_ENUMS = {
  status: [STATUS.DONE, STATUS.ESCALATE],
  certainty: [CERTAINTY.SURE, CERTAINTY.UNSURE, CERTAINTY.DONT_KNOW],
};

export const HANDOFF = {
  [STAGES.PLANNER]: {
    required: [...COMMON_HANDOFF_REQUIRED],
    optional: [...COMMON_HANDOFF_CONDITIONAL, 'source_doc'],
    // Sent by the spec, read by no one: the driver already knows where plan.md goes, and
    // R-P2-1 takes the plan's contents from the file rather than from a payload path.
    ignored: ['plan_path'],
    enums: { ...COMMON_HANDOFF_ENUMS },
  },
  [STAGES.CODER]: {
    required: [...COMMON_HANDOFF_REQUIRED, 'files_touched'],
    optional: [...COMMON_HANDOFF_CONDITIONAL],
    enums: { ...COMMON_HANDOFF_ENUMS },
  },
  [STAGES.QA_REVIEWER]: {
    required: [...COMMON_HANDOFF_REQUIRED, 'findings_path'],
    optional: [...COMMON_HANDOFF_CONDITIONAL],
    enums: { ...COMMON_HANDOFF_ENUMS },
  },
  [STAGES.TEST_WRITER]: {
    required: [...COMMON_HANDOFF_REQUIRED, 'test_files', 'test_result'],
    optional: [...COMMON_HANDOFF_CONDITIONAL],
    enums: { ...COMMON_HANDOFF_ENUMS, test_result: [TEST_RESULT.PASS, TEST_RESULT.FAIL] },
  },
  [STAGES.DOCS_WRITER]: {
    // AGENTS: docs-writer's front-matter has no escalate/escalate_to/escalate_reason —
    // it is the terminal human-flow stage and never hands back, so it does not inherit
    // COMMON_HANDOFF_FIELDS. Nothing in the machine reads an escalation from it
    // (processAfterDocsWriter goes straight to done).
    required: [
      'agent',
      'ts',
      'status',
      'certainty',
      'changelog',
      'docs_updated',
      'docs_pending',
      'design_doc',
      'design_doc_status',
      'design_doc_archived',
      'audit_log',
      'log_path',
    ],
    optional: [],
    // AGENTS: both are spelled `… | null` in the spec — a run with no source document, or one
    // whose project keeps no archive, answers with null legitimately. Requiring a value there
    // would reject an honest docs-writer handoff, which is the same mistake `ts` was.
    nullable: ['design_doc', 'design_doc_archived'],
    enums: {
      // AGENTS: docs-writer front-matter is fixed at "status": "done".
      status: [STATUS.DONE],
      certainty: [CERTAINTY.SURE, CERTAINTY.UNSURE, CERTAINTY.DONT_KNOW],
      design_doc_status: ['final', 'unchanged', 'n/a'],
    },
  },
};

// ---- sections shared by prompts and validators --------------------------

// AGENTS: narrative headings agents write and the driver quotes from.
export const SECTIONS = {
  DID: 'did',
  STATE: 'state',
  WHY_HANDOVER: 'why-handover',
  NEXT: 'next',
  OPEN_QUESTIONS: 'open questions',
  MODIFIED: 'modified',
  PENDING: 'pending',
};

// AGENTS: bullets inside the narrative "## state" block, read by deriveConcern
// when a stage hands over without a why-handover section.
export const NARRATIVE_FIELDS = {
  OPEN_ISSUES: 'open-issues',
  FILES_TOUCHED: 'files-touched',
  TESTS: 'tests',
};

// ---- prompt templates ---------------------------------------------------

// The 12 templates under scripts/prompts/. AC-P0-5 enumerates the directory
// against this map, so a template added or dropped without a contract edit is
// a test failure, not a surprise at the approval gate.
export const TEMPLATES = {
  PLANNER_IDEA_FIRST: 'planner-idea-first.md',
  PLANNER_DOC_FIRST: 'planner-doc-first.md',
  PLANNER_REVISE: 'planner-revise.md',
  PLANNER_ESCALATION: 'planner-escalation.md',
  CODER_IMPLEMENT: 'coder-implement.md',
  CODER_CLARIFY: 'coder-clarify.md',
  CODER_FIX_REVIEW: 'coder-fix-review.md',
  CODER_FIX_USER: 'coder-fix-user.md',
  CODER_FIX_TESTBUG: 'coder-fix-testbug.md',
  QA_REVIEWER: 'qa-reviewer.md',
  TEST_WRITER: 'test-writer.md',
  DOCS_WRITER: 'docs-writer.md',
};

// The template to re-invoke a stage with when state carries no record of what
// it was invoked with — hand-written state, or a run dir seeded before the
// invoke happened. Every normal transition passes the template the routing rule
// chose; this only answers "what would this stage's work have been called?".
// Planner is absent: its template depends on the run's mode, not its stage.
export const STAGE_DEFAULT_TEMPLATE = {
  [STAGES.CODER]: TEMPLATES.CODER_IMPLEMENT,
  [STAGES.QA_REVIEWER]: TEMPLATES.QA_REVIEWER,
  [STAGES.TEST_WRITER]: TEMPLATES.TEST_WRITER,
  [STAGES.DOCS_WRITER]: TEMPLATES.DOCS_WRITER,
};

// ---- gate options -------------------------------------------------------

// DRIVER: matchOption() compares these labels with startsWith. Order inside a
// gate's `options` list is host-visible; the labels themselves are shared.
export const OPTION = {
  APPROVE: 'Approve',
  REVISE: 'Revise',
  ABORT: 'Abort',
  PROCEED_ANYWAY: 'Proceed anyway',
  GO_BACK_TO_PLANNER: 'Go back to planner',
  CLARIFY: 'Clarify',
  FIX: 'Fix',
  FIX_ISSUE: 'Fix issue',
  RETRY: 'Retry',
  APPLY: 'Apply',
  SKIP: 'Skip',
  TREAT_AS_IDEA: 'Treat as an idea',
};

// D3: three consecutive failures for one stage, then the user decides. A cap of
// 3 matches the existing escalation caps, so a run has one ceiling to reason
// about rather than two.
export const RETRY_CAP = 3;

// R-P1-3: the block appended to a re-invoked prompt. A heading, not a prose
// sentence, because the agents are told to act on `##` sections.
export const CORRECTION_HEADING = '## Correction required';

// ---- gates --------------------------------------------------------------

export const GATES = {
  plan_approval: {
    header: 'Plan review',
    options: [OPTION.APPROVE, OPTION.REVISE, OPTION.ABORT],
    // What each choice does, in the driver's words, for the host to show beside it (F-11).
    help: {
      [OPTION.APPROVE]: 'Invoke the coder to implement plan.md as written.',
      [OPTION.REVISE]: 'Invoke the planner again with your correction. The plan is rewritten before any code is written.',
      [OPTION.ABORT]: 'Stop the run. Files written so far stay where they are and nothing further runs.',
    },
    followUp: 'What corrections should the planner make?',
    genericQuestion: 'Plan ready for review — how would you like to proceed?',
    artifact: RUN_FILES.PLAN,
    heading: 'Plan',
    stage: STAGES.PLANNER,
    // R-P1-7: what an unmatchable answer means here. A free-text reply at a
    // stage gate is the user giving feedback, so it takes the rework branch.
    free_text: OPTION.REVISE,
  },
  coder_unsure: {
    header: 'Coder uncertain',
    options: [OPTION.GO_BACK_TO_PLANNER, OPTION.PROCEED_ANYWAY, OPTION.CLARIFY],
    // What each choice does, in the driver's words, for the host to show beside it (F-11).
    help: {
      [OPTION.GO_BACK_TO_PLANNER]: "Invoke the planner with the coder's concern, so the plan changes before the code does.",
      [OPTION.PROCEED_ANYWAY]: 'Accept the work as it stands and invoke the qa-reviewer on it.',
      [OPTION.CLARIFY]: 'Send the coder an instruction you write, and invoke it again on the same plan.',
    },
    followUp: 'What clarification should the coder receive?',
    genericQuestion: 'The coder finished without full certainty. How would you like to proceed?',
    artifact: HANDOFF_FILE[STAGES.CODER],
    heading: 'Coder handoff',
    stage: STAGES.CODER,
    free_text: OPTION.CLARIFY,
  },
  review_approval: {
    header: 'Review approval',
    options: [OPTION.APPROVE, OPTION.FIX, OPTION.ABORT],
    // What each choice does, in the driver's words, for the host to show beside it (F-11).
    help: {
      [OPTION.APPROVE]: 'Accept the findings as they stand and invoke the test-writer.',
      [OPTION.FIX]: 'Send the findings back: to the coder, or to the test-writer if your answer names a test file.',
      [OPTION.ABORT]: 'Stop the run with the findings unaddressed. The findings file stays in the run directory.',
    },
    followUp: 'What fix instruction should the coder apply?',
    genericQuestion: 'Review findings ready — how would you like to proceed?',
    artifact: RUN_FILES.REVIEW_FINDINGS,
    heading: 'Review findings',
    stage: STAGES.QA_REVIEWER,
    free_text: OPTION.FIX,
  },
  // R-P3-2 / R-P3-3: one gate for every exhausted budget, so a host that does not
  // know the cause list can still match options. Five gates once said
  // essentially this sentence with five different headers and each took a
  // different option set. The cause, count and cap ride on the action and into
  // the event trail; the question names the loop in plain words and says what
  // `Proceed anyway` would do (R-P3-3).
  //
  // No `artifact` here: it comes from the cause, because the file worth reading
  // differs per loop (plan.md for a revision, review-findings.md for a fix).
  rework_cap: {
    header: 'Rework limit reached',
    options: [OPTION.RETRY, OPTION.PROCEED_ANYWAY, OPTION.ABORT],
    // What each choice does, in the driver's words, for the host to show beside it (F-11).
    help: {
      [OPTION.RETRY]: 'Give this loop one more round, then the limit returns. Names the artifact to fix first.',
      [OPTION.PROCEED_ANYWAY]: 'Move to the next stage with this loop still unresolved.',
      [OPTION.ABORT]: 'Stop the run. The artifact that hit the limit is left as it is.',
    },
    genericQuestion: 'The limit for this kind of rework has been reached. How would you like to proceed?',
    free_text: null,
  },
  testwriter_unsure: {
    header: 'Test-writer uncertain',
    options: [OPTION.PROCEED_ANYWAY, OPTION.FIX_ISSUE, OPTION.ABORT],
    // What each choice does, in the driver's words, for the host to show beside it (F-11).
    help: {
      [OPTION.PROCEED_ANYWAY]: 'Accept the tests as they are and invoke the docs-writer.',
      [OPTION.FIX_ISSUE]: 'Send the suspected product bug back to the coder, who must fix it or argue it away.',
      [OPTION.ABORT]: 'Stop the run with the doubt unresolved.',
    },
    genericQuestion: 'The test-writer finished without full certainty. How would you like to proceed?',
    artifact: HANDOFF_FILE[STAGES.TEST_WRITER],
    heading: 'Test-writer handoff',
    stage: STAGES.TEST_WRITER,
    free_text: OPTION.FIX_ISSUE,
  },
  agent_output_invalid: {
    header: 'Agent output invalid',
    options: [OPTION.RETRY, OPTION.PROCEED_ANYWAY, OPTION.ABORT],
    // What each choice does, in the driver's words, for the host to show beside it (F-11).
    help: {
      [OPTION.RETRY]: 'Invoke the same agent again with the defect list appended to its prompt.',
      [OPTION.PROCEED_ANYWAY]: 'Route on the best reading of the handoff that exists. Unverified fields go through as read.',
      [OPTION.ABORT]: 'Stop the run. The run directory is left as it is, for a person to read or repair.',
    },
    genericQuestion: `The last ${RETRY_CAP} handoffs for this stage were rejected. How would you like to proceed?`,
    // The artifact differs per stage, so this gate names no `artifact`: the
    // builder resolves it from the stage that was rejected (R-P2-4).
    heading: 'Rejected handoff',
    free_text: null,
  },
};

// R-P1-9. Deliberately NOT in `GATES`: every gate there is stored in state and
// answered by `next --run <dir>`, and mode ambiguity is decided *before* a run
// directory exists. It is answered by re-running the same `start` with the
// choice on stdin, so nothing has to be persisted to answer it.
export const AMBIGUITY_GATE = {
  id: 'mode_ambiguous',
  header: 'Ambiguous input',
  options: [OPTION.TREAT_AS_IDEA, OPTION.ABORT],
    // What each choice does, in the driver's words, for the host to show beside it (F-11).
    help: {
      [OPTION.TREAT_AS_IDEA]: 'Start a new run and let the planner interview you about the idea.',
      [OPTION.ABORT]: 'Do nothing. No run directory is created.',
    },
};

// R-P2-5: the docs gate is new to the auto path (P4 consumes it), so its option
// labels are exactly master's `Apply`/`Skip`/`Abort` — policy-auto.mjs maps them
// without a special case. `free_text` = Apply: a typed answer at this gate is an
// answer to the pending questions, which is what Apply means here.
GATES.docs_sync = {
  header: 'Docs sync',
  options: [OPTION.APPLY, OPTION.SKIP, OPTION.ABORT],
    // What each choice does, in the driver's words, for the host to show beside it (F-11).
    help: {
      [OPTION.APPLY]: 'Invoke the docs-writer to make the edits it listed, then finish the run.',
      [OPTION.SKIP]: 'Finish the run and leave the listed doc edits undone.',
      [OPTION.ABORT]: 'Stop the run before the summary. The docs update is neither applied nor dismissed.',
    },
  followUp: 'How should each pending document be updated?',
  genericQuestion: 'Living docs need a decision — how would you like to proceed?',
  artifact: RUN_FILES.DOCS_UPDATES,
  heading: 'Living-doc sync audit',
  stage: STAGES.DOCS_WRITER,
  free_text: OPTION.APPLY,
};

export const GATE_ID = Object.fromEntries(Object.keys(GATES).map((id) => [id, id]));

/**
 * The line to show beside each option (F-11).
 *
 * A picker tool needs a description per choice and prose wants the same line after the
 * label. The driver writes both, because a host that invents a description is authoring part
 * of the decision it is only meant to relay — and because the two presentation paths must
 * not end up showing the human different questions.
 */
export function optionsHelp(options, help = {}) {
  return options.map((label) => ({
    label,
    help: help[label] || 'The driver has no description for this option; the label is the answer.',
  }));
}

// ---- gate policy (R-P4-1) -------------------------------------------------

// How a gate gets answered. `human` asks; `auto` decides here. The value is
// chosen at `start`, written into state, and read back on every resume, so a run
// cannot change its mind halfway — and never stored anywhere else, because
// `state.gate` already records which gate the run is at.
export const POLICY = { HUMAN: 'human', AUTO: 'auto' };
export const POLICIES = [POLICY.HUMAN, POLICY.AUTO];

// R-P4-3: how many send-backs one gate may get from the auto policy in one run.
// One is enough to fix a mechanical problem; a second of the same kind is a
// disagreement, and a disagreement is the human's call.
export const AUTO_SEND_CAP = 1;

// The option that sends work back at each gate, so the policy can name an action
// without restating the gate table. A gate absent here has no send-back: auto
// either takes its default or aborts.
export const AUTO_SEND_BACK = {
  [GATE_ID.plan_approval]: OPTION.REVISE,
  [GATE_ID.review_approval]: OPTION.FIX,
  [GATE_ID.testwriter_unsure]: OPTION.FIX_ISSUE,
};

// What the auto policy may answer without a human. Kept as data so
// `tests/scripts/contract.test.mjs` can compare it with AC-P4-5's abort list:
// a gate added later that is in neither this table nor the send-back table falls
// through to the abort branch, which is the safe direction but must be a choice.
export const AUTO_DEFAULTS = {
  [AMBIGUITY_GATE.id]: OPTION.ABORT,
  [GATE_ID.plan_approval]: OPTION.APPROVE,
  [GATE_ID.review_approval]: OPTION.APPROVE,
  [GATE_ID.testwriter_unsure]: OPTION.PROCEED_ANYWAY,
  [GATE_ID.docs_sync]: OPTION.SKIP,
};

// R-P4-4: the reply shape every policy module returns. `choice` is a gate option
// label or an ABORT; `reason` is the one-line plain-English justification that
// goes to the trail and to the human preview.
export const AUTO_FIELDS = { CHOICE: 'choice', REASON: 'reason', SEND_BACK: 'send_back' };

// DRIVER: R-P3-4 — the verb a call runs under, recorded in every `events.jsonl`
// line. These are the CLI surface named in commands/forge.md; `resume` is also a
// MODE because resuming is both the verb you call and the way a run was entered.
export const VERB = { START: 'start', NEXT: 'next', RESUME: 'resume', STATUS: 'status', DOCTOR: 'doctor' };

// DRIVER: the verbs a host may call. `resume` is a mode and a trail value, not a verb —
// continuing a run is `next --run <dir>`, so a host that called `resume` would be told the
// truth rather than quietly routed.
//
// R-P5-1: this is also the list both executor templates must document. A verb added here and
// explained for one host only is the AC-P5-1 failure: the other host's model cannot call what
// its template never mentions.
export const CALLABLE_VERBS = [VERB.START, VERB.NEXT, VERB.STATUS, VERB.DOCTOR];

// DRIVER: R-P3-9 — a trail line that is not an action. `resumed` marks where a
// resume picked the run up, written before the line for what it answered with.
export const TRAIL_EVENT = { RESUMED: 'resumed' };

// DRIVER: doStart mode detection, stored in state.mode.
export const MODE = { IDEA_FIRST: 'idea-first', DOC_FIRST: 'doc-first', RESUME: VERB.RESUME };

// DRIVER: composeSummary line 2. Note "docs", not "docs-writer" — the summary
// names the deliverable, not the agent. Kept verbatim so the golden transcript
// survives the split.
export const SUMMARY_STAGES_LINE = 'stages: planner -> coder -> qa-reviewer -> test-writer -> docs';
export const GATE_IDS = Object.keys(GATES);

// DRIVER: GATE_HANDOFF_STAGE — gates that re-read a handoff to rebuild their
// question on resume. Cap gates carry no `stage` entry and therefore no
// question rebuild, which is why resume shows them generic. That asymmetry is
// F9; it stays exactly as-is until P1.
export const GATE_HANDOFF_STAGE = Object.fromEntries(
  Object.entries(GATES)
    .filter(([, gate]) => gate.stage !== undefined)
    .map(([id, gate]) => [id, gate.stage]),
);

// ---- artifact contracts (SC-planner / SC-coder / SC-qa / SC-test / SC-docs) --

// The stage whose gate a validated handoff faces. Validation failure opens THIS
// gate with the certainty reported as overridden (R-P2-2); it does not route
// anywhere else, and it does not reach `agent_output_invalid` — that gate is for
// handoffs the driver cannot read at all.
export const GATE_FOR_STAGE = {
  [STAGES.PLANNER]: GATE_ID.plan_approval,
  [STAGES.CODER]: GATE_ID.coder_unsure,
  [STAGES.QA_REVIEWER]: GATE_ID.review_approval,
  [STAGES.TEST_WRITER]: GATE_ID.testwriter_unsure,
  [STAGES.DOCS_WRITER]: GATE_ID.docs_sync,
};

// SC-planner-1. the nightly guard's list minus `Hazards`, which `agents/planner.md` requires
// ("never leave the section out"), so the agent spec decides: 8 sections.
export const PLAN_SECTIONS = [
  'Context',
  'Scope',
  'Reachability',
  'Hazards',
  'Requirements',
  'Implementation steps',
  'Out of scope',
  'Open questions',
];

// SC-planner-3: `## Hazards` either has rows or says this word. Not empty — the
// difference between "no obstacle" and "I did not look" is the whole section.
export const PLAN_HAZARDS_NONE = 'none';

// SC-planner-5, ported from the nightly guard's `grep -qP '^\s*[-*]\s*researcher\s*:'`.
export const PLAN_RESEARCHER_DISPATCH = /^\s*[-*]\s*researcher\s*:/;

// SC-planner-4. `[BLOCKING]` warns a human and blocks `sure`; it does not abort
// the run (R-P2-3 — the nightly guard aborted, with no human on the line).
export const OPEN_QUESTION_TAGS = { BLOCKING: '[BLOCKING]', VERIFY: '[VERIFY]' };

// SC-planner-2. the nightly guard counted a row as marked NO with `\bNO\b` in a table row;
// the plan template shows the cell as `**NO — add**`, so the match is on the word,
// case-insensitive, inside a `|`-delimited row.
export const REACHABILITY_VERDICT = { YES: 'yes', NO: 'no' };

// SC-qa-1..3. The plan index writes `## Verdict`; `agents/qa-reviewer.md` writes
// `## summary` with an `overall:` line, and the agent file is the authority, so
// these are its spellings (same call as the docs field names — align to master).
export const REVIEW = {
  SUMMARY: 'summary',
  OVERALL: 'overall',
  CLEAN: 'clean',
  ISSUES_FOUND: 'issues-found',
  PER_FILE: 'per-file',
  NEEDS_DEEPER_LOOK: 'needs-deeper-look',
  // AGENTS: qa-reviewer.md's per-file block. `status` says whether this file has a
  // problem; `issues` is where the problem is written out and is omitted when the file is
  // clean; `notes for test-writer` is always present and is coverage advice, not a finding.
  STATUS: 'status',
  ISSUES: 'issues',
  NOTES: 'notes for test-writer',
};

// SC-docs-3: the audit log's own sections (agents/docs-writer.md Part D).
export const DOCS_AUDIT_SECTIONS = {
  MODIFIED: 'modified',
  PENDING: 'pending',
  SKIPPED: 'skipped',
  DESIGN_DOC: 'design doc',
};

// SC-docs-1: the changelog lives in the changes directory, not the run directory.
// `{docs-dir}` is a bootstrap placeholder, so the check is on the directory
// component, not a project path.
export const CHANGELOG_DIR = '{docs-dir}/changes';

// A validator failure buys ONE correction round. A second failure goes to the
// human with the defect list (R-P2-2, AC-P2-6): a validator that is wrong about
// an artifact costs one extra subagent call, not `RETRY_CAP` of them.
export const VALIDATOR_STRIKES = 1;

// R-P2-8: findings ride under their own heading, ahead of the user's own
// correction, so a defect cannot be lost behind prose.
export const FINDINGS_HEADING = '## Validator findings';

// Which stage's contract findings belong in which rework prompt. The planner
// fixing a plan needs the plan's findings; the coder fixing review findings needs
// the review's — a repair agent that has to re-derive the defect re-derives it
// wrong.
export const FINDINGS_FOR_TEMPLATE = {
  [TEMPLATES.PLANNER_REVISE]: STAGES.PLANNER,
  // Every coder fix prompt names the findings it is a response to (R-P2-8): the
  // review the human is answering, or the test pass that failed. Findings are
  // refreshed on each accepted handoff, so what is mapped is what the stage saw.
  [TEMPLATES.CODER_FIX_REVIEW]: STAGES.QA_REVIEWER,
  [TEMPLATES.CODER_FIX_USER]: STAGES.QA_REVIEWER,
  [TEMPLATES.CODER_FIX_TESTBUG]: STAGES.TEST_WRITER,
};

// R-P2-5: the Apply path re-invokes docs-writer with the list it must resolve.
// The heading is a driver-side block, not a template placeholder, because the
// first pass has no pending list and an unfilled `{pending_docs}` would reach the
// agent literally.
export const PENDING_DOCS_HEADING = '## Pending documents';

// Digest bloat is a named phase hazard: problems and open questions, one line
// each, never file contents. Overflow is counted, not silently dropped.
export const DIGEST_MAX_LINES = 20;

// The `certainty_override` field value (R-P2-2). A function, so no source file
// outside this one carries the arrow.
export const CERTAINTY_OVERRIDE = (from, to) => `${from} -> ${to}`;


// ---------------------------------------------------------------------------
// Install health (R-P4-8)
// ---------------------------------------------------------------------------

/**
 * What a healthy install is, checked before a run starts and on `doctor` (F16).
 *
 * take 1's worst failures were never the pipeline's fault: a hook pointing at a file the
 * repository did not contain, an import broken by a partial copy, a skill folder whose
 * case differed from its own frontmatter. All of them surfaced as the same opaque
 * behaviour days later, because nothing checked the ground first.
 */
export const DOCTOR_CHECKS = {
  CONFIG: 'config',
  NODE: 'node',
  MODULES: 'modules',
  TEMPLATES: 'templates',
  AGENTS: 'agents',
  SKILLS: 'skills',
  WORKFLOW_DIR: 'workflow_dir',
  ARTIFACT_PATH: 'artifact_path',
  HOOK: 'hook',
};

/** Every module the driver loads. A partial copy is the failure this catches. */
export const DRIVER_MODULES = [
  'config',
  'contract',
  'doctor',
  'gates',
  'handoff',
  'interpret',
  'ledger',
  'log',
  'machine',
  'paths',
  'policy-auto',
  'policy-human',
  'render',
  'run',
  'state',
  'util',
  'validators',
];

export const DOCTOR_STATUS = { OK: 'ok', FAIL: 'fail' };

/**
 * The Node floor, documented in README and bootstrap.md. Below it the driver's ESM
 * resolution and `node --test` usage are unsupported, and the symptom looks like a
 * pipeline bug rather than a runtime too old to run it.
 */
export const NODE_FLOOR_MAJOR = 20;

/**
 * Placeholders the driver fills when it renders a prompt (R-P4-8: "renders with no
 * leftover tokens"). Hyphenated names — `{docs-dir}`, `{workflow-dir}` — belong to
 * install-time substitution and are deliberately not driver placeholders.
 */
export const TEMPLATE_PLACEHOLDERS = [
  'run_dir',
  'ts',
  'args',
  'correction',
  'escalate_reason',
  'clarification',
  'instruction',
];
