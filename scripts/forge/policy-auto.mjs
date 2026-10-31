// policy-auto.mjs — the unattended policy: every gate resolves from the descriptor,
// never from a model (R-P4-2).
//
// The table below is the whole policy, stated in code so that `nightly` runs are
// reproducible. It is a port of the rules the deleted nightly guard script applied in
// shell, with three differences that were not expressible there:
//
//   * the send-back cap is one per gate (R-P4-3), and the count lives in
//     `state.auto_sends`, not in a log file the caller has to remember to write;
//   * `[BLOCKING]` plan items abort instead of being approved (R-P4-5), because
//     take-1's R10 approved a plan whose own text said it could not be built;
//   * `docs_sync` is in the table (R-P4-2). take-1 had no such gate, so an
//     unattended run either stopped or silently rewrote living docs.
//
// A gate absent from the table aborts (AC-P4-5). That is deliberate: a gate added
// later has no tested auto behaviour, and guessing is exactly what made take-1
// untrustworthy.

import {
  AMBIGUITY_GATE,
  AUTO_DEFAULTS,
  AUTO_SEND_BACK,
  AUTO_SEND_CAP,
  GATE_ID,
  OPEN_QUESTION_TAGS,
  OPTION,
  POLICY,
  TEST_RESULT,
} from './contract.mjs';

export const id = POLICY.AUTO;

/**
 * Decide a gate.
 *
 * @param {object} d - descriptor built by the machine: `{id, stage, run_dir, artifact,
 *   problems, blocking, blockingQuestions, reported, testResult, docsPending,
 *   certaintyOverride, sends, sendCap}`.
 * @returns {{choice: string, reason: string, send_back?: boolean}}
 */
export function resolve(d) {
  const gate = d?.id;
  const rule = RULES[gate];
  if (!rule) return cannotAnswer(d);
  return rule(d);
}

// ---- the table -------------------------------------------------------------

const RULES = {
  // Decided before a run directory exists, so there is no state to park it in and
  // nothing to resume. Aborting is the only answer that invents no run.
  [AMBIGUITY_GATE.id]: (d) => ({
    choice: AUTO_DEFAULTS[AMBIGUITY_GATE.id],
    reason: `"${d?.args ?? ''}" is neither an existing run directory nor an existing document, and only a person can say which was meant`,
  }),

  [GATE_ID.plan_approval]: (d) => {
    if (d.blocking > 0) {
      return {
        choice: OPTION.ABORT,
        reason: `${GATE_ID.plan_approval}: the plan carries ${d.blocking} ${OPEN_QUESTION_TAGS.BLOCKING} open question(s), which are by definition not resolvable without the user — ${quoteList(d.blockingQuestions)}`,
      };
    }
    if (d.problems.length) return sendBackOrAbort(d, `the plan validator reported ${d.problems.length} problem(s): ${quoteList(d.problems)}`);
    return { choice: AUTO_DEFAULTS[GATE_ID.plan_approval], reason: 'the plan validator reported no problems' };
  },

  [GATE_ID.review_approval]: (d) => {
    // Both kinds of problem count, and both are quoted by line: `overall: issues-found`
    // with nothing quoted is the take-1 shape where a reviewer's summary overrode the
    // findings file it was supposed to be describing.
    const open = [...d.findings, ...d.problems];
    if (open.length) {
      return sendBackOrAbort(d, `the review left ${open.length} finding(s) open: ${quoteList(open)}`);
    }
    if (d.reportedIssues) {
      return sendBackOrAbort(d, 'the review reported issues but named no finding to fix');
    }
    return {
      choice: AUTO_DEFAULTS[GATE_ID.review_approval],
      reason: 'the review reported no findings and the findings file meets its contract',
    };
  },

  // Failing tests are the one case take-1 was allowed to bounce, once. A second
  // failure on the same run means the coder cannot fix it without a decision.
  [GATE_ID.testwriter_unsure]: (d) => {
    const failing = d.testResult && d.testResult !== TEST_RESULT.PASS;
    if (failing || d.problems.length) {
      const what = failing ? `tests reported ${d.testResult}` : `the test-writer handoff has ${d.problems.length} contract problem(s)`;
      return sendBackOrAbort(d, `${what}: ${quoteList(d.findings.length ? d.findings : d.problems)}`);
    }
    return {
      choice: AUTO_DEFAULTS[GATE_ID.testwriter_unsure],
      reason: `tests passed (${d.testResult || TEST_RESULT.PASS}) — uncertainty about test quality does not block an unattended run`,
    };
  },

  // R-P4-2: skipping is not a failure, so the pending list is recorded and the run
  // finishes. The summary and the trail both carry the list, so the work shows up
  // in the morning rather than being written by a model at 03:00.
  [GATE_ID.docs_sync]: (d) => ({
    choice: AUTO_DEFAULTS[GATE_ID.docs_sync],
    reason: d.docsPending.length
      ? `auto policy leaves living docs to the user — ${d.docsPending.length} document(s) recorded as skipped: ${quoteList(d.docsPending)}`
      : 'auto policy leaves living docs to the user and none were pending',
  }),
};

// ---- helpers ---------------------------------------------------------------

// One send-back per gate per run (R-P4-3). `why` is the sentence that names the
// condition; it appears in the trail for both the send-back and the abort.
function sendBackOrAbort(d, why) {
  const sends = Number(d.sends) || 0;
  const cap = d.sendCap ?? AUTO_SEND_CAP;
  const back = AUTO_SEND_BACK[d.id];
  if (!back) return cannotAnswer(d);
  if (sends < cap) {
    return { choice: back, reason: `${d.id}: ${why} — sending it back once (auto policy, send-back ${sends + 1} of ${cap})`, send_back: true };
  }
  return {
    choice: OPTION.ABORT,
    reason: `${d.id}: ${why} — already sent back ${sends} time(s), and the auto policy allows ${cap}. Refusing to loop, so this goes to a person.`,
  };
}

// AC-P4-5: name the gate, the artifact a person would read, and why the run
// stopped. An abort that says only "auto policy aborted" is the failure mode this
// whole rewrite exists to remove.
//
// `abort: true` says the policy is ending the run, not picking a gate option. Without it the
// machine ran this answer through the same membership test it uses for gate labels and reported
// an abstention as an invalid choice, on top of this reason — two sentences arguing with each
// other in the one line the morning report shows.
function cannotAnswer(d) {
  const parts = [`auto policy has no rule for gate "${d?.id || 'unknown'}" — stopping rather than guessing`];
  if (d?.stage) parts.push(`stage ${d.stage}`);
  if (d?.artifact) parts.push(`read ${d.artifact}`);
  if (d?.defects?.length) parts.push(`defects: ${quoteList(d.defects)}`);
  else if (d?.digest?.length) parts.push(`gate digest: ${quoteList(d.digest)}`);
  if (d?.options?.length) parts.push(`the answer had to be one of: ${d.options.join(' | ')}`);
  parts.push('the run directory is intact — this gate needs a person, not a default');
  return { choice: OPTION.ABORT, abort: true, reason: parts.join('; ') };
}

function quoteList(items) {
  const list = (items || []).map((item) => String(item).trim()).filter(Boolean);
  if (!list.length) return '(nothing recorded)';
  return list.map((item) => `"${truncate(item)}"`).join(', ');
}

function truncate(text) {
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}
