// gates.mjs — turning a user reply into a decision, and rebuilding an open
// gate's question after a resume.
//
// Gate DATA (id, header, options, question, artifact) is contract.mjs. What
// lives here is the two pieces of logic that operate on it.

import { CERTAINTY, GATES, GATE_HANDOFF_STAGE, GATE_ID, HANDOFF_FILE } from './contract.mjs';
import { deriveConcernFromHandoff, readHandoffJson } from './handoff.mjs';
import path from 'node:path';

/**
 * Prefix match, longest option first so "Fix issue" cannot be swallowed by
 * "Fix". The remainder after the label is the follow-up value.
 */
export function matchOption(response, options) {
  if (!response) return { matched: null, followUp: '' };
  const trimmed = response.trim();
  const sorted = [...options].sort((a, b) => b.length - a.length);
  for (const opt of sorted) {
    if (trimmed.toLowerCase().startsWith(opt.toLowerCase())) {
      let rest = trimmed.slice(opt.length);
      rest = rest.replace(/^[:.\-\s]+/, '').trim();
      return { matched: opt, followUp: rest };
    }
  }
  return { matched: null, followUp: '' };
}

/**
 * Rebuild the question for a gate that is still open in state.
 *
 * Only gates with a `stage` entry in the contract get a rebuilt question; cap
 * gates fall through to their generic question, which is why a resumed cap gate
 * loses the escalation detail it was first shown with. That asymmetry is F9 and
 * is left intact until P1.
 */
export function resumeGateQuestion(runDir, gateName) {
  const stage = GATE_HANDOFF_STAGE[gateName];
  if (!stage) return undefined;
  let handoff;
  try {
    handoff = readHandoffJson(path.join(runDir, HANDOFF_FILE[stage]));
  } catch {
    return undefined;
  }
  const concern = deriveConcernFromHandoff(runDir, stage);
  switch (gateName) {
    case GATE_ID.plan_approval: {
      let question = GATES[gateName].genericQuestion;
      if (handoff.certainty !== CERTAINTY.SURE) {
        question += ` Note: planner flagged certainty=${handoff.certainty} — ${concern}`;
      }
      return question;
    }
    case GATE_ID.coder_unsure:
      return `The coder finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`;
    case GATE_ID.review_approval: {
      let question = GATES[gateName].genericQuestion;
      if (handoff.certainty !== CERTAINTY.SURE) {
        question += ` Note: qa-reviewer flagged a high-risk concern (certainty=${handoff.certainty}) — ${concern}`;
      }
      return question;
    }
    case GATE_ID.testwriter_unsure:
      return `The test-writer finished with certainty=${handoff.certainty}. ${concern} How would you like to proceed?`;
    default:
      return undefined;
  }
}
