// gates.mjs — human gates: what the human is shown, in one place.
//
// `gateView` is the ONLY place a gate question, digest or `present_first` is
// composed. The live path calls it when it opens the gate; the resume path calls
// it with nothing but the state, so the re-rendered question is byte-identical to
// the one the human never answered (R-P2-12, AC-P2-15). The old shape had one
// builder live and a paragraph of reconstruction on resume, which is how F9, the
// lost `waitingFor`, and the gate-label drift all happened.
//
// A view is derived, never remembered-with-favouritism: it reads the same
// artifacts and runs the same validators as the live path, so a handoff the
// reviewer edited between sessions changes the view — and says so.
import fs from 'node:fs';
import path from 'node:path';
import {
  CERTAINTY,
  CERTAINTY_OVERRIDE,
  DIGEST_MAX_LINES,
  GATES,
  HANDOFF_FILE,
  REWORK_CAUSES,
  RUN_FILES,
  STAGES,
  STATUS,
} from './contract.mjs';
import { deriveConcern, fingerprint, hasDetail, parseHandoff } from './handoff.mjs';
import { ledgerSnapshot, reworkCap, reworkCount } from './ledger.mjs';
import { validateStage } from './validators.mjs';

const HOW_ONWARD = 'How would you like to proceed?';

// A concern of "none" reads as a sentence with a hole in it, so it is dropped
// rather than quoted. The set lives with the function that produces it.
function concernPhrase(concern) {
  if (!hasDetail(concern)) return '';
  // The concern is quoted, not paraphrased — but it ends mid-sentence here, so a
  // trailing period from the agent would leave "...edge case.. How would you".
  return `: ${String(concern).trim().replace(/\.+$/, '')}`;
}

// ---- inputs to a view -----------------------------------------------------

function stageOf(state, gateName) {
  const gate = GATES[gateName] || {};
  // `agent_output_invalid` names no stage: the stage that was rejected is the one
  // the state was last working on.
  return gate.stage ?? state.current_stage;
}

function stagePayload(state, stage) {
  if (!stage || !state.run_dir) return null;
  const parsed = parseHandoff(path.join(state.run_dir, HANDOFF_FILE[stage]));
  return parsed.ok ? parsed.payload : null;
}

/** The narrative half of a stage handoff — prose only, for concern phrasing. */
function narrative(state, stage) {
  try {
    const text = fs.readFileSync(path.join(state.run_dir || '', HANDOFF_FILE[stage]), 'utf8');
    const divider = text.search(/^---\s*$/m);
    return divider === -1 ? text : text.slice(divider);
  } catch {
    return '';
  }
}

// ---- digest ---------------------------------------------------------------

/** One line per problem, never file contents, with the overflow counted (R-P2-1). */
function capDigest(lines) {
  const clean = lines.filter((line) => String(line || '').trim()).map((line) => String(line).trim());
  if (clean.length <= DIGEST_MAX_LINES) return clean;
  return [...clean.slice(0, DIGEST_MAX_LINES), `+${clean.length - DIGEST_MAX_LINES} more`];
}

function findingsFor(state, stage) {
  if (!stage || !state.run_dir) return { problems: [], blocking: 0, verdict: null };
  const verdict = validateStage(state.run_dir, stage);
  return { problems: verdict.problems || [], blocking: verdict.blocking || 0, verdict };
}

// ---- per-gate views -------------------------------------------------------

function contractPhrase(count, override) {
  const found = `${count} contract finding${count === 1 ? '' : 's'}`;
  return `The artifact does not meet its contract (${found}${override ? ` — certainty ${override}` : ''}). ${HOW_ONWARD}`;
}

function overrideFor(payload, problems) {
  if (!problems.length || !payload) return null;
  return payload.certainty === CERTAINTY.SURE ? CERTAINTY_OVERRIDE(CERTAINTY.SURE, CERTAINTY.UNSURE) : null;
}

const VIEW_BUILDERS = {
  plan_approval(state) {
    const payload = stagePayload(state, STAGES.PLANNER);
    const { problems, blocking, verdict } = findingsFor(state, STAGES.PLANNER);
    const override = overrideFor(payload, problems);
    const digest = [...problems];
    for (const question of verdict.openQuestions || []) {
      digest.push(`open question: ${question}`);
    }
    let question;
    if (problems.length) question = contractPhrase(problems.length, override);
    else if (payload?.certainty === CERTAINTY.UNSURE) {
      question =
        `The planner is not fully confident${blocking ? ` and flags ${blocking} blocking item(s)` : ''}${concernPhrase(deriveConcern(narrative(state, STAGES.PLANNER)))}. ${HOW_ONWARD}`;
    } else question = GATES.plan_approval.genericQuestion;
    return { question, digest, certainty_override: override };
  },

  coder_unsure(state) {
    const payload = stagePayload(state, STAGES.CODER);
    const { problems } = findingsFor(state, STAGES.CODER);
    const override = overrideFor(payload, problems);
    const concern = payload?.escalate_reason || deriveConcern(narrative(state, STAGES.CODER));
    const question = problems.length
      ? contractPhrase(problems.length, override)
      : `The coder finished without full certainty${concernPhrase(concern)}. ${HOW_ONWARD}`;
    return { question, digest: problems, certainty_override: override };
  },

  review_approval(state) {
    const payload = stagePayload(state, STAGES.QA_REVIEWER);
    const { problems, verdict } = findingsFor(state, STAGES.QA_REVIEWER);
    const override = overrideFor(payload, problems);
    const overall = verdict.overall || 'unknown';
    const digest = [`review verdict: ${overall}`, ...problems];
    let question;
    const concern = payload?.escalate_reason || deriveConcern(narrative(state, STAGES.QA_REVIEWER));
    if (payload?.status === STATUS.ESCALATE && payload?.escalate_reason) {
      question = `qa-reviewer escalated to the coder: ${payload.escalate_reason}. ${HOW_ONWARD}`;
    } else if (problems.length) question = contractPhrase(problems.length, override);
    else if (payload && payload.certainty !== CERTAINTY.SURE) {
      question = `The review is in (${overall}) but the reviewer is not fully confident${concernPhrase(concern)}. ${HOW_ONWARD}`;
    } else question = `The review is in (${overall}). ${HOW_ONWARD}`;
    return { question, digest, certainty_override: override };
  },

  testwriter_unsure(state) {
    const payload = stagePayload(state, STAGES.TEST_WRITER);
    const { problems } = findingsFor(state, STAGES.TEST_WRITER);
    const override = overrideFor(payload, problems);
    const concern = payload?.escalate_reason || deriveConcern(narrative(state, STAGES.TEST_WRITER));
    const result = payload?.test_result ? `test result: ${payload.test_result}` : null;
    const digest = [...(result ? [result] : []), ...problems];
    const question = problems.length
      ? contractPhrase(problems.length, override)
      : `The test-writer finished without full certainty${concernPhrase(concern)}. ${HOW_ONWARD}`;
    return { question, digest, certainty_override: override };
  },

  docs_sync(state) {
    const payload = stagePayload(state, STAGES.DOCS_WRITER);
    const { problems } = findingsFor(state, STAGES.DOCS_WRITER);
    const override = overrideFor(payload, problems);
    const pending = Array.isArray(payload?.docs_pending) ? payload.docs_pending : [];
    const audit = path.join(state.run_dir || '', RUN_FILES.DOCS_UPDATES);
    const digest = [`needs a decision: ${pending.length || 'see audit'}`, ...pending.map((doc) => `pending: ${doc}`), ...problems];
    const question = pending.length
      ? `${pending.length} living document${pending.length === 1 ? '' : 's'} left pending after this run. ${HOW_ONWARD}`
      : GATES.docs_sync.genericQuestion;
    // The audit log holds the question for each pending doc, so the gate points
    // at the file rather than pasting its prose into the digest.
    return { question, digest, certainty_override: override, artifactOverride: audit };
  },

  /**
   * R-P3-3: the question names the loop in plain words and spells out what each
   * option does — including what `Proceed anyway` concretely hands over, because
   * "proceed" is not a decision a human can weigh.
   *
   * Everything comes from `state.rework_gate` plus the cause table, so a resumed
   * cap gate shows the same sentence: neither view reads an artifact or a clock.
   */
  rework_cap(state) {
    const pending = state.rework_gate || {};
    const cause = REWORK_CAUSES[pending.cause];
    if (!cause) return { question: GATES.rework_cap.genericQuestion, digest: ledgerDigest(state) };
    const count = pending.count ?? reworkCount(state, pending.cause);
    const cap = pending.cap ?? reworkCap(pending.cause);
    const question =
      `${cause.plain} ${count} times — the limit is ${cap}. ` +
      `\`Retry\` gives it another round. \`Proceed anyway\` would ${cause.advance_says}. ${HOW_ONWARD}`;
    // The reason that triggered the loop is the most useful line here, and the
    // vars are exactly what the blocked round would have sent to the agent.
    const reason = [pending.vars?.escalate_reason, pending.vars?.correction, pending.vars?.instruction, pending.vars?.clarification]
      .find((text) => hasDetail(text));
    const digest = [...ledgerDigest(state), ...(reason ? [`last reason: ${String(reason).trim()}`] : [])];
    return { question, digest, heading: cause.heading, artifactOverride: state.run_dir ? path.join(state.run_dir, cause.artifact) : null };
  },

  agent_output_invalid(state) {
    const stage = stageOf(state, 'agent_output_invalid');
    // `last_defects` is what the recovery ladder accumulates, so the gate lists
    // everything the agent was told and still did not fix — after a resume too.
    const defects = Array.isArray(state.last_defects?.list) ? state.last_defects.list : [];
    const digest = [...defects, ...findingsFor(state, stage).problems];
    const question = GATES.agent_output_invalid.genericQuestion;
    return { question, digest, artifactOverride: stage ? path.join(state.run_dir || '', HANDOFF_FILE[stage]) : null };
  },
};

/**
 * What the run has spent, one line per cause with a budget in use. Shown at a cap
 * gate so the human can see that refunding this loop does not shorten another
 * (R-P3-3), and stable in shape because causes at zero are left out.
 */
function ledgerDigest(state) {
  const snapshot = ledgerSnapshot(state);
  return Object.entries(snapshot)
    .filter(([, entry]) => entry.count > 0)
    .map(([cause, entry]) => `rework spent — ${cause}: ${entry.count}/${entry.cap}`);
}

// ---- the view -------------------------------------------------------------

/**
 * Compose what the human sees: `question`, `digest`, `present_first`, and
 * `certainty_override` when the contract contradicts a confident handoff.
 *
 * Pure with respect to the run directory — same artifacts in, same bytes out,
 * which is what makes the resumed question provably identical.
 */
export function gateView(state, gateName) {
  const gate = GATES[gateName];
  if (!gate) throw new Error(`unknown gate "${gateName}"`);
  const build = VIEW_BUILDERS[gateName];
  const built = build ? build(state) : { question: gate.genericQuestion, digest: [] };

  const artifact = built.artifactOverride || (gate.artifact && state.run_dir ? path.join(state.run_dir, gate.artifact) : null);
  const view = {
    question: built.question || gate.genericQuestion,
    digest: capDigest(built.digest || []),
  };
  // A builder may name its own heading, because the artifact can come from the
  // state rather than the gate table (the cap gate picks its file per cause).
  if (artifact) view.present_first = { path: artifact, heading: built.heading || gate.heading || 'Artifact' };
  if (built.certainty_override) view.certainty_override = built.certainty_override;
  return view;
}

/**
 * The view a resume should show. Rebuilt when the artifact changed since the gate
 * opened (a reviewer who edited their own findings while the run sat idle gets
 * their own edits, not a stale digest); reused byte-for-byte otherwise, which
 * covers an artifact with no file behind it at all.
 */
export function resumeGateView(state, gateName) {
  const stored = state.gate_view;
  const fresh = gateView(state, gateName);
  if (stored && stored.gate === gateName && stored.fingerprint === artifactFingerprint(fresh)) {
    return {
      question: stored.question,
      digest: Array.isArray(stored.digest) ? [...stored.digest] : [],
      ...(stored.present_first ? { present_first: stored.present_first } : {}),
      ...(stored.certainty_override ? { certainty_override: stored.certainty_override } : {}),
    };
  }
  return fresh;
}

export function artifactFingerprint(view) {
  return view?.present_first?.path ? fingerprint(view.present_first.path) : null;
}

// ---- pending docs (R-P2-5) ------------------------------------------------

/** The pending list from the docs-writer payload — the gate and the summary share it. */
export function pendingDocs(state) {
  const payload = stagePayload(state, STAGES.DOCS_WRITER);
  return Array.isArray(payload?.docs_pending) ? payload.docs_pending : [];
}

