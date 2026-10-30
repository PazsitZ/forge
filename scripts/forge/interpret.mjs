// interpret.mjs — reading a human answer as a gate option.
//
// `interpret.answer` is total: every string produces a decision or an explicit
// "I could not read this". Nothing in here throws and nothing in here is fatal,
// because the caller's alternative to reading an answer used to be `error` (F2),
// which killed runs over a word choice.
//
// Resolution order (R-P1-7), first match wins:
//   1. exact label           — the host sent back what it was shown
//   2. case-insensitive prefix — the documented "Fix: do X" form, remainder kept
//   3. ordinal               — "2", "second", "#3"
//   4. keyword               — plain-language synonyms for a label
//   5. free text             — the gate's own rework branch, or no match at all
//
// Steps 3-5 report an `interpretation`: a judgment call the user did not make
// explicitly must be visible in the action before the next agent runs.

import { OPTION } from './contract.mjs';

// Ordered, most specific first: "Fix issue" must be tried before "Fix", and
// "Proceed anyway" before anything that would read "proceed" as approval.
//
// `words` are extra substrings matched against the lowercased answer. The label
// itself is always a needle too — spelled from OPTION, never retyped here, so a
// rename in the contract cannot leave a keyword pointing at a dead label
// (p0_contract_single_source enforces exactly that).
const KEYWORD_BRANCHES = [
  {
    label: OPTION.GO_BACK_TO_PLANNER,
    words: ['back to planner', 'go back to the plan', 'ask the planner', 'planner should', 'replan', 're-plan'],
  },
  {
    label: OPTION.PROCEED_ANYWAY,
    words: ['ship anyway', 'continue anyway', 'ignore the warning', 'regardless'],
  },
  { label: OPTION.FIX_ISSUE, words: ['fix the issue', 'fix it'] },
  { label: OPTION.FIX, words: ['repair', 'address the', 'correct the'] },
  { label: OPTION.CLARIFY, words: ['explain', 're-explain', 'what do you mean'] },
  { label: OPTION.RETRY, words: ['try again', 'one more time', 'run it again'] },
  { label: OPTION.REVISE, words: ['rework', 'change the plan', 'different approach', 'another approach'] },
  {
    label: OPTION.APPROVE,
    words: ['approved', 'lgtm', 'looks good', 'look good', 'go ahead', 'ship it', 'sounds good', 'yes', 'ok', 'okay', 'fine', 'good to go', 'proceed'],
  },
  { label: OPTION.ABORT, words: ['cancel', 'stop', 'quit', 'give up', 'never mind', 'shut it down'] },
];

const ORDINAL_WORDS = {
  first: 1, one: 1, 1: 1,
  second: 2, two: 2, 2: 2,
  third: 3, three: 3, 3: 3,
  fourth: 4, four: 4, 4: 4,
};

/**
 * @param {string} text         the answer, verbatim
 * @param {string[]} options    the gate's option labels, in shown order
 * @param {string|null} freeTextOption  the gate's rework branch (contract `free_text`)
 * @returns {{matched: string|null, followUp: string, interpretation: string|null}}
 */
export function answer(text, options, freeTextOption = null) {
  const raw = text === undefined || text === null ? '' : String(text);
  const trimmed = raw.trim();
  if (!trimmed) return { matched: null, followUp: '', interpretation: null };

  // 1. exact
  for (const opt of options) {
    if (trimmed === opt) return { matched: opt, followUp: '', interpretation: null };
  }

  // 2. case-insensitive prefix, longest label first so "Fix issue" is not
  //    swallowed by "Fix". Everything after the label is the follow-up value.
  const sorted = [...options].sort((a, b) => b.length - a.length);
  for (const opt of sorted) {
    if (trimmed.toLowerCase().startsWith(opt.toLowerCase())) {
      const rest = trimmed.slice(opt.length).replace(/^[:.\-\s]+/, '').trim();
      return { matched: opt, followUp: rest, interpretation: null };
    }
  }

  // 3. ordinal — "2", "#2", "second one"
  const ordinal = readOrdinal(trimmed, options);
  if (ordinal) {
    return {
      matched: ordinal.label,
      followUp: trimmed.slice(ordinal.consumed).replace(/^[:.\-\s]+/, '').trim(),
      interpretation: `"${trimmed}" selected option ${ordinal.index} of ${options.length} by position.`,
    };
  }

  // 4. keyword
  const lower = trimmed.toLowerCase();
  for (const branch of KEYWORD_BRANCHES) {
    if (!options.includes(branch.label)) continue;
    const needles = [branch.label.toLowerCase(), ...branch.words];
    if (needles.some((w) => lower.includes(w))) {
      return {
        matched: branch.label,
        followUp: '',
        interpretation: `"${trimmed}" was read as "${branch.label}".`,
      };
    }
  }

  // 5. free text
  if (freeTextOption && options.includes(freeTextOption)) {
    return {
      matched: freeTextOption,
      followUp: trimmed,
      interpretation:
        `"${trimmed}" matched no option label, so it was passed on as the ${freeTextOption} instruction. ` +
        `The options were: ${options.join(', ')}.`,
    };
  }

  return {
    matched: null,
    followUp: '',
    interpretation: `"${trimmed}" matched no option and this gate has no free-text branch. The options were: ${options.join(', ')}.`,
  };
}

// Returns the option an ordinal points at, or null when the answer is not an
// ordinal or points past the end of the list — "9" at a three-option gate is not
// a match, it is an answer this gate cannot honour.
function readOrdinal(trimmed, options) {
  let index = null;
  let consumed = 0;
  const digits = trimmed.match(/^#?\s*(\d+)\b/);
  if (digits) {
    index = Number(digits[1]);
    consumed = digits[0].length;
  } else {
    const word = trimmed.toLowerCase().match(/^(first|second|third|fourth|one|two|three|four)\b/);
    if (word) {
      index = ORDINAL_WORDS[word[1]];
      consumed = word[0].length;
    }
  }
  if (!index || index < 1 || index > options.length) return null;
  return { label: options[index - 1], index, consumed };
}
