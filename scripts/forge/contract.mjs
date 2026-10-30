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

// DRIVER: seedState escalations key list. docs-writer never escalates.
export const ESCALATION_STAGES = [STAGES.PLANNER, STAGES.CODER, STAGES.QA_REVIEWER, STAGES.TEST_WRITER];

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

// P2 introduces cause-based rework (D5). Declared now so P2 adds a rule rather
// than a new vocabulary; P0 does not read this.
export const REWORK_CAUSES = [
  'scope-change',
  'infeasible',
  'missing-context',
  'contradiction',
  'user-pivot',
  'artifact-missing',
  'test-failed',
  'doc-sync-failed',
  'unclear',
];

// ---- run files ----------------------------------------------------------

// Files the driver names, whether or not it reads them.
export const RUN_FILES = {
  PLAN: 'plan.md',
  REVIEW_FINDINGS: 'review-findings.md',
  DOCS_UPDATES: 'docs-updates.md',
  STATE: '.forge-state.json',
};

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

// DRIVER: composeSummary log list — display order, each stage's artifact beside the
// log that produced it (plan with planner, review-findings with qa-reviewer,
// docs-updates with docs-writer), and only files that exist are listed.
export const SUMMARY_LOG_FILES = [
  HANDOFF_FILE[STAGES.PLANNER],
  RUN_FILES.PLAN,
  HANDOFF_FILE[STAGES.CODER],
  HANDOFF_FILE[STAGES.QA_REVIEWER],
  RUN_FILES.REVIEW_FINDINGS,
  HANDOFF_FILE[STAGES.TEST_WRITER],
  HANDOFF_FILE[STAGES.DOCS_WRITER],
  RUN_FILES.DOCS_UPDATES,
];

// ---- handoff contract (SC-handoff-1..4) ---------------------------------

// AGENTS: each agent's "Part 1 — JSON front-matter" block.
// Required = present and non-null. The escalate trio is deliberately NOT here:
// master's own payload template shows it null in the normal case
// (`"escalate": false, "escalate_to": null`), so requiring a value would reject
// every healthy handoff. validateHandoff checks the trio for consistency instead
// — escalate:true demands the other two (R-P1-2).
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
    followUp: 'What corrections should the planner make?',
    genericQuestion: 'Plan ready for review — how would you like to proceed?',
    artifact: RUN_FILES.PLAN,
    heading: 'Plan',
    stage: STAGES.PLANNER,
    // R-P1-7: what an unmatchable answer means here. A free-text reply at a
    // stage gate is the user giving feedback, so it takes the rework branch.
    free_text: OPTION.REVISE,
  },
  // The cap gates list no `free_text` on purpose (R-P2-7): there is no rework left
  // to interpret an unmatchable answer into, so it is refused and the gate is
  // re-emitted. Writing `null` says that was decided, not forgotten.
  plan_revise_cap: {
    header: 'Plan revision limit reached',
    options: [OPTION.PROCEED_ANYWAY, OPTION.ABORT],
    genericQuestion: 'The plan revision limit (3) has been reached. How would you like to proceed?',
    free_text: null,
  },
  planner_escalation_cap: {
    header: 'Escalation limit reached',
    options: [OPTION.PROCEED_ANYWAY, OPTION.ABORT],
    genericQuestion: 'The planner escalation limit (3) has been reached. How would you like to proceed?',
    free_text: null,
  },
  coder_unsure: {
    header: 'Coder uncertain',
    options: [OPTION.GO_BACK_TO_PLANNER, OPTION.PROCEED_ANYWAY, OPTION.CLARIFY],
    followUp: 'What clarification should the coder receive?',
    genericQuestion: 'The coder finished without full certainty. How would you like to proceed?',
    artifact: HANDOFF_FILE[STAGES.CODER],
    heading: 'Coder handoff',
    stage: STAGES.CODER,
    free_text: OPTION.CLARIFY,
  },
  coder_clarify_cap: {
    header: 'Clarify limit reached',
    options: [OPTION.PROCEED_ANYWAY, OPTION.ABORT],
    genericQuestion: 'The coder clarify limit (3) has been reached. How would you like to proceed?',
    free_text: null,
  },
  review_approval: {
    header: 'Review approval',
    options: [OPTION.APPROVE, OPTION.FIX, OPTION.ABORT],
    followUp: 'What fix instruction should the coder apply?',
    genericQuestion: 'Review findings ready — how would you like to proceed?',
    artifact: RUN_FILES.REVIEW_FINDINGS,
    heading: 'Review findings',
    stage: STAGES.QA_REVIEWER,
    free_text: OPTION.FIX,
  },
  coder_fix_cap: {
    header: 'Fix limit reached',
    options: [OPTION.PROCEED_ANYWAY, OPTION.ABORT],
    genericQuestion: 'The coder fix limit (3) has been reached. How would you like to proceed?',
    free_text: null,
  },
  testwriter_cap: {
    header: 'Fix limit reached',
    options: [OPTION.PROCEED_ANYWAY, OPTION.ABORT],
    genericQuestion: 'The test-writer fix limit (3) has been reached. How would you like to proceed?',
    free_text: null,
  },
  testwriter_unsure: {
    header: 'Test-writer uncertain',
    options: [OPTION.PROCEED_ANYWAY, OPTION.FIX_ISSUE, OPTION.ABORT],
    genericQuestion: 'The test-writer finished without full certainty. How would you like to proceed?',
    artifact: HANDOFF_FILE[STAGES.TEST_WRITER],
    heading: 'Test-writer handoff',
    stage: STAGES.TEST_WRITER,
    free_text: OPTION.FIX_ISSUE,
  },
  agent_output_invalid: {
    header: 'Agent output invalid',
    options: [OPTION.RETRY, OPTION.PROCEED_ANYWAY, OPTION.ABORT],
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
};

// R-P2-5: the docs gate is new to the auto path (P4 consumes it), so its option
// labels are exactly master's `Apply`/`Skip`/`Abort` — policy-auto.mjs maps them
// without a special case. `free_text` = Apply: a typed answer at this gate is an
// answer to the pending questions, which is what Apply means here.
GATES.docs_sync = {
  header: 'Docs sync',
  options: [OPTION.APPLY, OPTION.SKIP, OPTION.ABORT],
  followUp: 'How should each pending document be updated?',
  genericQuestion: 'Living docs need a decision — how would you like to proceed?',
  artifact: RUN_FILES.DOCS_UPDATES,
  heading: 'Living-doc sync audit',
  stage: STAGES.DOCS_WRITER,
  free_text: OPTION.APPLY,
};

export const GATE_ID = Object.fromEntries(Object.keys(GATES).map((id) => [id, id]));

// DRIVER: doStart mode detection, stored in state.mode.
export const MODE = { IDEA_FIRST: 'idea-first', DOC_FIRST: 'doc-first', RESUME: 'resume' };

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

// SC-planner-1. gate.sh's list minus `Hazards`, which `agents/planner.md` requires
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

// SC-planner-5, ported from gate.sh's `grep -qP '^\s*[-*]\s*researcher\s*:'`.
export const PLAN_RESEARCHER_DISPATCH = /^\s*[-*]\s*researcher\s*:/;

// SC-planner-4. `[BLOCKING]` warns a human and blocks `sure`; it does not abort
// the run (R-P2-3 — gate.sh aborts, and it has no human on the line).
export const OPEN_QUESTION_TAGS = { BLOCKING: '[BLOCKING]', VERIFY: '[VERIFY]' };

// SC-planner-2. gate.sh counts a row as marked NO with `\bNO\b` in a table row;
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
