// validators.mjs — the stage artifact contracts (SC-planner … SC-docs), read-only.
//
// Each function answers one question: does what this stage left in the run
// directory meet the criteria in docs/todo/forge-driver-v2-plan.md? A validator
// READS and REPORTS. It never writes, repairs, or normalizes an artifact — the
// agent owns the file, the driver owns the verdict.
//
// Every function returns `{ok, problems, ...}` where `problems` is a list of
// one-line strings destined for a gate digest and a `## Validator findings`
// block. Section names, verdict words and tags all come from contract.mjs, so
// `agents/*.md` stays the only authority for the spellings (D2).
//
// Validators are not the recovery ladder. A handoff the driver cannot read is
// machine.mjs's problem; a handoff that reads fine but describes a thin artifact
// is this file's problem, and the two have different ceilings on purpose
// (VALIDATOR_STRIKES vs RETRY_CAP).

import fs from 'node:fs';
import path from 'node:path';
import {
  CERTAINTY,
  CHANGELOG_DIR,
  DOCS_AUDIT_SECTIONS,
  NARRATIVE_FIELDS,
  SECTIONS,
  HANDOFF_FILE,
  OPEN_QUESTION_TAGS,
  PLAN_HAZARDS_NONE,
  PLAN_RESEARCHER_DISPATCH,
  PLAN_SECTIONS,
  REACHABILITY_VERDICT,
  REVIEW,
  RUN_FILES,
  STAGES,
  STATUS,
  TEST_RESULT,
} from './contract.mjs';
import { extractLooseField, extractSection, extractSectionLoose, parseHandoff } from './handoff.mjs';

// ---- shared reads ---------------------------------------------------------

function readText(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/** `{payload, narrative}` from a stage handoff; nulls when the file is absent or unreadable. */
function readStageLog(runDir, stage) {
  const filePath = path.join(runDir, HANDOFF_FILE[stage]);
  const text = readText(filePath);
  if (text === null) return { filePath, text: null, payload: null };
  const parsed = parseHandoff(filePath);
  return { filePath, text, payload: parsed.ok ? parsed.payload : null };
}

/**
 * A handoff that cannot be read is not a contract finding.
 *
 * The recovery ladder already owns that case: it counted the attempt, told the
 * agent, and has its own ceiling (RETRY_CAP). Reporting it here as a defect would
 * double-punish one mistake under two different budgets, and the gate would
 * accuse a stage of a contract breach the driver never let it finish committing.
 * So the validator says "nothing to grade" and stays out of the way.
 */
function nothingToGrade(stage) {
  return { ok: true, unreadable: true, problems: [], note: `${HANDOFF_FILE[stage]} could not be read at validation time` };
}

/** Table rows of a markdown section, separator rows dropped, cells trimmed. */
function tableRows(sectionText) {
  return sectionText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    .filter((line) => !/^\|[\s|:|-]+$/.test(line))
    .map((line) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()));
}

// `**NO — add**` is the plan template's own cell; strip the emphasis, then read
// the leading word. Anything else is "no verdict", not "no".
function verdictOf(cell) {
  const bare = String(cell || '')
    .replace(/\*/g, '')
    .trim()
    .toLowerCase();
  if (bare.startsWith(REACHABILITY_VERDICT.NO)) return REACHABILITY_VERDICT.NO;
  if (bare.startsWith(REACHABILITY_VERDICT.YES)) return REACHABILITY_VERDICT.YES;
  return null;
}

// Strip markup, not identifiers: backticks and wrapping asterisks go, underscores stay,
// because our symbols and paths are full of them (`most_common_word`, `docs-updates.md`).
// Dropping `_` made every validator message read as a typo — "Reachability row for
// "mostcommonword"" — which is the sentence a human or a fix-prompt has to act on.
const stripMd = (s) => s.replace(/`/g, '').replace(/^\*+|\*+$/g, '').trim();

// ---- SC-planner-1..6 ------------------------------------------------------

/**
 * The planner's artifact contract, ported from the nightly guard script
 * (R-P2-9) with two changes the v2 design requires:
 *   - `## Hazards` is required, because `agents/planner.md` requires it even
 *     though the guard's list predates it;
 *   - `[BLOCKING]` reports instead of aborting. The guard had no human on the
 *     line; the pipeline does (R-P2-3), so a blocking item blocks `sure` and a
 *     human may still approve despite it.
 */
export function validatePlan(runDir) {
  const problems = [];
  const planPath = path.join(runDir, RUN_FILES.PLAN);
  const plan = readText(planPath);

  if (plan === null) {
    return { ok: false, problems: [`plan.md does not exist at ${planPath}`], blocking: 0, openQuestions: [], blockingQuestions: [] };
  }

  // (1) every required section present and non-empty (SC-planner-1, SC-planner-6)
  const sections = {};
  for (const name of PLAN_SECTIONS) {
    const body = extractSection(plan, name);
    sections[name] = body;
    if (!new RegExp(`^##\\s+${escapeRe(name)}\\s*$`, 'im').test(plan)) {
      problems.push(`missing required section: ## ${name}`);
    } else if (!body) {
      problems.push(`section is empty: ## ${name}`);
    }
  }

  // (2) Reachability: real rows, each with a verdict, none marked NO (SC-planner-2)
  const reach = tableRows(sections['Reachability'] || '');
  // The first row is the column header (`| Symbol | Read / called at | In scope? |`).
  const reachData = reach.slice(1);
  if (!reachData.length) {
    problems.push('Reachability table has no data rows — every touched symbol must have one');
  }
  const noRows = [];
  for (const row of reachData) {
    const symbol = stripMd(row[0] || '');
    const verdict = verdictOf(row[row.length - 1]);
    if (verdict === null) {
      problems.push(`Reachability row for "${symbol}" carries no yes/no verdict`);
    } else if (verdict === REACHABILITY_VERDICT.NO) {
      noRows.push(symbol);
    }
  }
  if (noRows.length) {
    problems.push(
      `Reachability has ${noRows.length} row(s) marked NO — unreachable code must not be planned (rows: ${noRows.map((s) => `"${s}"`).join(', ')}; extend scope or justify in Out of scope)`
    );
  }

  // (3) Hazards: rows that name a file:line and a resolution, or the word none
  //     (SC-planner-3). An unconfirmed suspicion belongs in Open questions, so a
  //     row without coordinates is a suspicion written as a fact.
  const hazards = (sections['Hazards'] || '').trim();
  if (hazards && hazards.toLowerCase() !== PLAN_HAZARDS_NONE) {
    const hazardRows = tableRows(hazards).slice(1);
    if (!hazardRows.length) {
      problems.push('## Hazards has text but no rows — write "none" or fill the table');
    }
    for (const row of hazardRows) {
      const joined = row.join(' ');
      if (!/\w[\w./-]*:\d+/.test(joined)) {
        problems.push(`## Hazards row "${stripMd(row[0] || '')}" names no file:line — an unconfirmed obstacle is a [VERIFY] open question, not a row`);
      }
    }
  }

  // (4) Open questions: tagged, and [BLOCKING] reported (SC-planner-4)
  const openQuestions = [];
  // R-P4-5: the blocking items are kept as their own list, because the auto policy
  // has to name each one in its abort, not just how many there were.
  const blockingQuestions = [];
  for (const line of (sections['Open questions'] || '').split('\n')) {
    const bullet = line.trim().match(/^[-*]\s+(.*)$/);
    if (!bullet) continue;
    const text = bullet[1].trim();
    if (!text) continue;
    openQuestions.push(text);
    if (text.includes(OPEN_QUESTION_TAGS.BLOCKING)) {
      blockingQuestions.push(text);
    } else if (!text.includes(OPEN_QUESTION_TAGS.VERIFY)) {
      problems.push(`open question "${truncate(text)}" carries no ${OPEN_QUESTION_TAGS.BLOCKING} or ${OPEN_QUESTION_TAGS.VERIFY} tag`);
    }
  }
  const blocking = blockingQuestions.length;
  if (blocking) {
    problems.push(`${blocking} ${OPEN_QUESTION_TAGS.BLOCKING} item(s) in the plan — genuinely unresolvable, cannot proceed`);
  }

  // (5) the planner must record the researcher dispatch (SC-planner-5)
  const plannerPath = path.join(runDir, HANDOFF_FILE[STAGES.PLANNER]);
  const plannerText = readText(plannerPath);
  if (plannerText === null) {
    problems.push(`planner.md handoff log does not exist at ${plannerPath}`);
  } else {
    const did = extractSection(plannerText, SECTIONS.DID);
    if (!did.split('\n').some((line) => PLAN_RESEARCHER_DISPATCH.test(line))) {
      problems.push(`planner.md '## did' records no '- researcher:' dispatch — the plan was written without codebase verification`);
    }
  }

  // (6) the nightly gate's autopilot rule, ported so P4 does not need a second
  //     implementation: low-confidence guesses are a finding, not a shrug.
  const autopilot = extractSection(plan, 'Autopilot decisions');
  if (autopilot) {
    const rows = tableRows(autopilot).slice(1);
    const confidence = (row) => stripMd(row[row.length - 1] || '').toLowerCase();
    const low = rows.filter((row) => confidence(row) === 'low').length;
    const medium = rows.filter((row) => confidence(row) === 'medium').length;
    if (low) problems.push(`${low} autopilot decision(s) recorded at LOW confidence — re-resolve each against docs/lessons/, AGENTS.md, or the researcher subagent before settling`);
    if (medium) problems.push(`${medium} autopilot decision(s) at medium confidence — cite a concrete source for each or downgrade the claim`);
  }

  return { ok: problems.length === 0, problems, blocking, openQuestions, blockingQuestions };
}

// ---- SC-coder-2..4 --------------------------------------------------------

export function validateCoder(runDir) {
  const problems = [];
  const { text, payload } = readStageLog(runDir, STAGES.CODER);
  if (payload === null) return nothingToGrade(STAGES.CODER);

  const escalated = payload.status === STATUS.ESCALATE;
  const files = Array.isArray(payload.files_touched) ? payload.files_touched : null;

  // SC-coder-2: silence is only acceptable when the coder handed the work back.
  if (!escalated && (!files || files.length === 0)) {
    problems.push('files_touched is empty — the coder changed nothing and escalated nothing');
  }

  // SC-coder-3: an escalation to the planner must point at the plan section that
  // cannot be implemented, or the planner has nothing to revise.
  if (escalated && payload.escalate_to === STAGES.PLANNER) {
    const reason = String(payload.escalate_reason || '');
    if (!/plan\.md|##\s|\bsection\b/i.test(reason)) {
      problems.push('escalation to the planner does not name the plan section that cannot be implemented');
    }
  }

  // SC-coder-4: the handoff must state the test/documentation position. The
  // agent's own `## state` block is where master puts it (`- tests: not-run`).
  if (text !== null) {
    const state = extractSection(text, SECTIONS.STATE);
    if (!extractLooseField(state, NARRATIVE_FIELDS.TESTS)) {
      problems.push(`coder.md '## state' states no "tests:" line — the coder must say whether it ran tests and whether it touched test or documentation files`);
    }
  }

  return { ok: problems.length === 0, problems };
}

// ---- SC-qa-1..4 -----------------------------------------------------------

// Bullets that carry a line reference — the loose reading, used only as a fallback below.
function scanLineReferenceBullets(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+L?\d+/.test(line) || /^[-*]\s+.*\w[\w./-]*:\d+/.test(line));
}

/**
 * The findings a review actually declared: bullets inside a `**issues**` block of a `### path`
 * section whose `status:` is not clean (agents/qa-reviewer.md).
 *
 * A bullet with a line reference in it is not a finding. Every per-file section carries
 * `**notes for test-writer**`, always, and those notes quote code by path and line by design.
 * Reading them as findings turned a review verdict of `overall: clean` into "3 finding(s)
 * open" in P5's first real pi run, which sent test-file work back to a coder whose spec
 * forbids editing `tests/`, which came back as `files_touched: []`, which the coder validator
 * then reported as a coder that did nothing. Three honest components, one wrong premise.
 *
 * A review that says `issues-found` is never read as having nothing to fix: when no section
 * declares a bullet, the loose scan runs instead, because under-reporting is the dangerous
 * direction.
 */
function declaredIssues(text, overall) {
  const issuesMark = `**${REVIEW.ISSUES}**`.toLowerCase();
  const sections = [];
  let current = null;
  let inIssues = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const file = line.match(/^###\s+(\S+)/);
    if (file) {
      current = { file: file[1], hasIssues: false, bullets: [] };
      sections.push(current);
      inIssues = false;
      continue;
    }
    if (/^##\s+/.test(line)) { current = null; inIssues = false; continue; }
    if (!current) continue;
    const status = line.match(new RegExp(`^${REVIEW.STATUS}\s*:\s*(.+)$`, 'i'));
    if (status) {
      current.hasIssues = status[1].trim().toLowerCase() !== REVIEW.CLEAN;
      inIssues = false;
      continue;
    }
    if (line.startsWith('**')) { inIssues = line.toLowerCase().startsWith(issuesMark); continue; }
    if (inIssues && /^[-*]\s+\S/.test(line)) current.bullets.push(line);
  }
  const flagged = sections.filter((s) => s.hasIssues);
  const lines = flagged.flatMap((s) => s.bullets);
  const silent = flagged.filter((s) => s.bullets.length === 0).map((s) => s.file);
  if (lines.length || overall !== REVIEW.ISSUES_FOUND) return { lines, silent };
  return { lines: scanLineReferenceBullets(text), silent };
}

/**
 * `agents/qa-reviewer.md` writes `## summary` with `overall: clean|issues-found`
 * and a `## per-file` block of `### path` entries. The plan index calls that
 * verdict `## Verdict`; the agent file decides the spelling, as everywhere else.
 */
export function validateReview(runDir) {
  const problems = [];
  const findingsPath = path.join(runDir, RUN_FILES.REVIEW_FINDINGS);
  const findings = readText(findingsPath);
  const { payload } = readStageLog(runDir, STAGES.QA_REVIEWER);

  if (findings === null) {
    return { ok: false, problems: [`review-findings.md does not exist at ${findingsPath} — qa-reviewer did not complete its contract`] };
  }

  const summary = extractSection(findings, REVIEW.SUMMARY);
  const overall = extractLooseField(summary, REVIEW.OVERALL).toLowerCase();
  if (overall !== REVIEW.CLEAN && overall !== REVIEW.ISSUES_FOUND) {
    problems.push(`review-findings.md '## ${REVIEW.SUMMARY}' states no ${REVIEW.OVERALL} verdict (${REVIEW.CLEAN} | ${REVIEW.ISSUES_FOUND})`);
  }

  const { lines: issueLines, silent } = declaredIssues(findings, overall);
  const reviewedFiles = (findings.match(/^###\s+\S+/gm) || []).length;

  // A file can only be sent back for an issue that is written out. `status: issues` with an
  // empty `**issues**` block is the reviewer asserting a problem it cannot describe.
  for (const file of silent) {
    problems.push(`review-findings.md states ${REVIEW.STATUS}: ${REVIEW.ISSUES} for ${file} but lists no ${REVIEW.ISSUES} bullet — say what to change, with a line`);
  }

  // SC-qa-2: something was found, or the review says clean and shows its work.
  if (overall === REVIEW.ISSUES_FOUND && issueLines.length === 0) {
    problems.push(`overall is ${REVIEW.ISSUES_FOUND} but the report lists no finding with a file:line`);
  }
  if (overall === REVIEW.CLEAN && reviewedFiles === 0) {
    problems.push(`overall is ${REVIEW.CLEAN} with no per-file section — a clean verdict has to name what was reviewed`);
  }

  // SC-qa-3: the empty approval. A confident reviewer that reviewed nothing is a
  // defect, not a pass.
  if (payload && payload.certainty === CERTAINTY.SURE && issueLines.length === 0 && reviewedFiles === 0) {
    problems.push(`certainty is ${CERTAINTY.SURE} but the findings list is empty — an empty review is not an approval`);
  }

  // SC-qa-4: an escalation has to carry what the coder can act on verbatim.
  if (payload && payload.status === STATUS.ESCALATE && payload.escalate_to === STAGES.CODER) {
    if (!String(payload.escalate_reason || '').trim()) {
      problems.push('escalation to the coder carries no escalate_reason');
    }
    if (issueLines.length === 0) {
      problems.push(`escalation to the coder has no itemized finding — the coder prompt needs each fix written out (found: 0)`);
    }
  }

  // `findings` are the actionable lines the reviewer reported — R-P4-2 reads the
  // count, and the abort reason quotes them, so they have to survive the call.
  return { ok: problems.length === 0, problems, overall, findingsPath, findings: issueLines };
}

// ---- SC-test-1..4 ---------------------------------------------------------

export function validateTests(runDir) {
  const problems = [];
  const { text, payload } = readStageLog(runDir, STAGES.TEST_WRITER);
  if (payload === null) return nothingToGrade(STAGES.TEST_WRITER);

  // SC-test-1 is enforced by handoff validation; this is the belt for a validator
  // called on its own (and for a payload that arrived normalized from elsewhere).
  const result = String(payload.test_result || '').toLowerCase();
  if (result !== TEST_RESULT.PASS && result !== TEST_RESULT.FAIL) {
    problems.push(`test_result "${payload.test_result ?? ''}" is not pass or fail`);
  }

  // SC-test-2: name the files, or say none and why. The plan index calls the
  // field `tests_updated`; the agent's payload field is `test_files`.
  const testFiles = Array.isArray(payload.test_files) ? payload.test_files : null;
  if ((!testFiles || testFiles.length === 0) && text !== null) {
    const reason = extractLooseField(extractSection(text, SECTIONS.STATE), NARRATIVE_FIELDS.TESTS);
    if (!reason) problems.push('test_files is empty and the handoff states no reason — "none" needs a cause');
  }

  if (result === TEST_RESULT.FAIL) {
    const narrative = text === null ? '' : text;
    const detail = [
      payload.escalate_reason,
      extractSection(narrative, SECTIONS.WHY_HANDOVER),
      extractLooseField(extractSection(narrative, SECTIONS.STATE), NARRATIVE_FIELDS.OPEN_ISSUES),
    ]
      .filter(Boolean)
      .join(' ');

    // SC-test-3: the failing test and the cause, or the coder is guessing.
    if (!detail.trim()) {
      problems.push('test_result is fail but the handoff names no failing test');
    }
    if (!/\bsource\b|\btest\b/i.test(detail)) {
      problems.push('test_result is fail but the handoff does not say whether the cause is the source or the test');
    }

    // SC-test-4: a source-bug verdict hands over to the coder.
    if (/\bsource\b/i.test(detail) && !payload.escalate_reason && payload.status !== STATUS.ESCALATE) {
      problems.push('a source-bug verdict must escalate to the coder with the reason');
    }
  }

  // R-P4-2: `result` is what the auto policy reads at the test gate, so it has to
  // survive the call instead of being re-parsed there.
  return { ok: problems.length === 0, problems, result };
}

// ---- SC-docs-1..5 ---------------------------------------------------------

export function validateDocs(runDir) {
  const problems = [];
  const { payload } = readStageLog(runDir, STAGES.DOCS_WRITER);
  if (payload === null) return nothingToGrade(STAGES.DOCS_WRITER);

  // SC-docs-1: a changelog under the changes directory, named for the run.
  const changelog = String(payload.changelog || '');
  if (!changelog) {
    problems.push('changelog is empty — the run left no history entry');
  } else if (!changelog.includes(CHANGELOG_DIR) && !changelog.includes('changes/')) {
    problems.push(`changelog "${changelog}" is not under ${CHANGELOG_DIR}`);
  } else if (!/\d{8}/.test(changelog.split('/').pop() || '')) {
    problems.push(`changelog "${changelog}" carries no run date in its file name`);
  }

  // SC-docs-2: both lists present, empty allowed. A missing key means the
  // candidates were never graded.
  for (const key of ['docs_updated', 'docs_pending']) {
    if (!Array.isArray(payload[key])) {
      problems.push(`${key} is not a list — every living-doc candidate must be graded, and an empty list is a valid answer`);
    }
  }

  // SC-docs-3: the audit record exists in the run directory.
  const auditPath = path.join(runDir, RUN_FILES.DOCS_UPDATES);
  const audit = readText(auditPath);
  if (audit === null) {
    problems.push(`docs-updates.md was not written to the run directory at ${auditPath}`);
  } else {
    // Loose match: the agent's audit heading carries its own prose
    // (`## pending — needs user decision`), and a heading the validator cannot
    // find would report every pending doc as unexplained.
    const pending = extractSectionLoose(audit, DOCS_AUDIT_SECTIONS.PENDING);
    const pendingDocs = Array.isArray(payload.docs_pending) ? payload.docs_pending : [];
    // The payload and the audit have to agree, or the gate asks about a list the
    // audit log contradicts.
    for (const doc of pendingDocs) {
      if (!pending.includes(stripMd(String(doc)))) {
        problems.push(`docs_pending lists ${doc} but docs-updates.md '## pending' has no entry for it`);
      }
    }
  }

  // SC-docs-4: the design doc line, present and consistent.
  const designDoc = payload.design_doc;
  const status = payload.design_doc_status;
  if (designDoc === undefined || status === undefined) {
    problems.push('design_doc and design_doc_status must both be reported, null and "n/a" included');
  } else if (designDoc === null && status !== 'n/a') {
    problems.push(`design_doc is null so design_doc_status must be "n/a", not "${status}"`);
  } else if (designDoc && !['final', 'unchanged'].includes(status)) {
    problems.push(`design_doc_status "${status}" is not final or unchanged for a doc that exists`);
  } else if (status === 'final' && payload.design_doc_archived === undefined) {
    problems.push('design_doc_archived must be reported when the design doc is marked final — path or the reason it was not archived');
  }

  return { ok: problems.length === 0, problems, pending: Array.isArray(payload.docs_pending) ? payload.docs_pending : [] };
}

// ---- registry -------------------------------------------------------------

export const VALIDATORS = {
  [STAGES.PLANNER]: validatePlan,
  [STAGES.CODER]: validateCoder,
  [STAGES.QA_REVIEWER]: validateReview,
  [STAGES.TEST_WRITER]: validateTests,
  [STAGES.DOCS_WRITER]: validateDocs,
};

/** Run the stage's validator; a validator that throws is never allowed to kill a run. */
export function validateStage(runDir, stage) {
  const validate = VALIDATORS[stage];
  if (!validate) return { ok: true, problems: [] };
  try {
    return validate(runDir);
  } catch (e) {
    return { ok: true, problems: [], error: `${stage} validator failed: ${e.message}` };
  }
}

// ---- small text helpers ---------------------------------------------------

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function truncate(text, max = 80) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
