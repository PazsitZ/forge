// interpret.mjs — reading a human answer as a gate option.
//
// `interpret.answer` is total: every string produces a decision or an explicit
// "I could not read this". Nothing in here throws and nothing in here is fatal,
// because the caller's alternative to reading an answer used to be `error` (F2),
// which killed runs over a word choice.
//
// Resolution order (R-P1-7, and D6's "never a positive-word list"), first match wins:
//   1. exact label           — the host sent back what it was shown
//   2. case-insensitive prefix — the documented "Fix: do X" form, remainder kept
//   3. keyword               — a phrase naming a branch of this gate
//   4. ordinal               — "2", "#3", "second", "second one"
//   5. free text             — the gate's own rework branch, or no match at all
//
// Steps 3-5 report an `interpretation`: a judgment call the user did not make
// explicitly must be visible in the action before the next agent runs.
//
// Why keywords precede ordinals: "one more time" starts with a word that reads as
// option 1, and at `plan_approval` option 1 is Approve. An ordinal is only a
// position, so it may never outrank a phrase with meaning (D6).
//
// Three guards on the keyword step, each learned from an answer that was read wrong:
//   * whole words only. `includes` matched "ok" inside "br-ok-en", so a report of
//     a broken build approved the plan.
//   * a refusal cue anywhere in the answer vetoes the branch it appears in — not
//     only an approval. "not ok" and "do not proceed" contain approval words;
//     "no, don't fix it" contains a fix needle. A cue that is the branch's own
//     vocabulary does not veto it: "cancel" is how a person asks for Abort, not a
//     refusal of it.
//   * an affirmative keyword needs an unqualified yes. "yes, but the retry loop is
//     wrong" carries an approval word and an objection, and the objection is the
//     answer; "ok, and log the timings too" carries an instruction that an Approve
//     would silently drop. Those go to the gate's rework branch with the text kept
//     verbatim, which costs a rework round and cannot approve anything.
//
// A prefix match must end at a boundary. "Fixing that is wrong" starts with the
// label "Fix", and a label that matches inside a longer word is a substring, not
// an answer.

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

// The two options that let a run move on or let a known problem through. A read
// of either one is only safe if the answer asked for it.
const AFFIRMATIVE = [OPTION.APPROVE, OPTION.PROCEED_ANYWAY];

// Refusal cues. Deliberately not a parser: "not bad, go ahead" reads as a rework
// round, which is the expensive direction and the reversible one.
const NEGATION = /\b(?:not|no|none|never|neither|dont|do not|does not|cannot|cant|wont|hold|hold off|wait|stop|cancel|abort|reject)\b/i;

// Words that mean "and also" or "except": an answer carrying one of these next to an
// approval word is not a bare yes.
const OBJECTION = /\b(?:but|however|though|although|except|unless|instead|apart|besides|once|when|if)\b/i;

// Everything a person types around a yes that asks for nothing: "yeah that works for
// me", "sounds good to me", "ok thanks". Anything left over is an instruction.
// One string split into words, on purpose: spelled as individual literals, entries like
// `done` and `sure` would duplicate contract values, and the single-source guard
// (p0_contract_single_source) is right to forbid that.
const ACK_FILLER = new Set(
  ('yes yeah yep yup yeh sure ok okay kk fine alright good great perfect cool lgtm sounds sound looks ' +
  'look that this it is am me my i we you your u all set go ahead thanks thank please do so and of ' +
  'course now here works work with on away ship proceed approved approve anyway ' +
  // function words, so an acknowledgement does not read as an instruction just because it is
  // a sentence. Nouns and verbs stay out: "ok, the tests are broken" must not approve.
  'the a an to in at are was were be been has have had too as than then its very really done ready')
    .split(/\s+/),
);

const ORDINAL_WORDS = {
  first: 1, one: 1, 1: 1,
  second: 2, two: 2, 2: 2,
  third: 3, three: 3, 3: 3,
  fourth: 4, four: 4, 4: 4,
};

// "second", "second option", "second: rename it" are ordinals. "one more time" is not:
// the phrase is the ordinal and its optional noun, and what follows must be nothing
// or punctuation.
const ORDINAL_PHRASE = /^(first|second|third|fourth|one|two|three|four)\b(?:\s+(?:one|options?|choice))?/i;
const ORDINAL_TAIL = /^\s*(?:$|[:.\-])/;

// Escaped so a needle with punctuation stays literal.
function wholeWord(needle) {
  return new RegExp(`\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
}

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
  //    swallowed by "Fix". Everything after the label is the follow-up value. The
  //    label has to end at a boundary first, or "Fixing that is wrong" answers "Fix".
  const sorted = [...options].sort((a, b) => b.length - a.length);
  for (const opt of sorted) {
    if (!trimmed.toLowerCase().startsWith(opt.toLowerCase())) continue;
    const boundary = trimmed.slice(opt.length);
    if (boundary && !/^[:.\-\s]/.test(boundary)) continue;
    return { matched: opt, followUp: boundary.replace(/^[:.\-\s]+/, '').trim(), interpretation: null };
  }

  // 3. keyword — whole-word needles, a refusal cue vetoes the branch it colours, and
  //    an affirmative needs a yes with nothing else in it.
  const lower = trimmed.toLowerCase();
  for (const branch of KEYWORD_BRANCHES) {
    if (!options.includes(branch.label)) continue;
    const needles = [branch.label.toLowerCase(), ...branch.words];
    if (!needles.some((w) => wholeWord(w).test(lower))) continue;
    if (refusalCues(lower).some((cue) => !needles.some((w) => w.includes(cue)))) continue;

    if (AFFIRMATIVE.includes(branch.label)) {
      const instruction = contentBeyond(trimmed, needles);
      if (instruction.length) {
        return freeTextPass(
          trimmed, options, freeTextOption,
          `"${trimmed}" says "${branch.label.toLowerCase()}" and asks for something beyond an ` +
          `acknowledgement (${instruction.join(', ')}). Nothing was approved; the text was passed ` +
          `on verbatim, which is the direction that can still be corrected.`,
        );
      }
    }
    return {
      matched: branch.label,
      followUp: '',
      interpretation: `"${trimmed}" was read as "${branch.label}".`,
    };
  }

  // 4. ordinal — "2", "#2", "second", "second: the plan". Not "one more time".
  const ordinal = readOrdinal(trimmed, options);
  if (ordinal) {
    return {
      matched: ordinal.label,
      followUp: trimmed.slice(ordinal.consumed).replace(/^[:.\-\s]+/, '').trim(),
      interpretation: `"${trimmed}" selected option ${ordinal.index} of ${options.length} by position.`,
    };
  }

  // 5. free text
  return freeTextPass(
    trimmed, options, freeTextOption,
    `"${trimmed}" matched no option label, so it was passed on as the ${freeTextOption} instruction. ` +
    `The options were: ${options.join(', ')}.`,
  );
}

// Hand the whole answer to the gate's rework branch, or say plainly that this gate has
// nowhere to put it. `why` is written by the caller: the caller is the one who knows
// whether the text matched nothing, or matched something it must not be read as.
function freeTextPass(trimmed, options, freeTextOption, why) {
  if (freeTextOption && options.includes(freeTextOption)) {
    return { matched: freeTextOption, followUp: trimmed, interpretation: why };
  }
  return {
    matched: null,
    followUp: '',
    interpretation: `${why} This gate has no free-text branch. The options were: ${options.join(', ')}.`,
  };
}

function refusalCues(lower) {
  return [...lower.matchAll(new RegExp(NEGATION.source, 'gi'))].map((m) => m[0]);
}

// The words of the answer that survive removing the branch's own vocabulary and the
// filler people type around a yes. What is left is an instruction, and an instruction
// answered by "Approve" is an instruction nobody carried out.
function contentBeyond(trimmed, needles) {
  let rest = trimmed.toLowerCase();
  for (const needle of needles) rest = rest.replace(wholeWord(needle), ' ');
  if (OBJECTION.test(rest)) return rest.split(/[^a-z0-9']+/).filter(Boolean); // "but" itself is content
  return rest.split(/[^a-z0-9']+/).filter((w) => w && !ACK_FILLER.has(w));
}

// Returns the option an ordinal points at, or null when the answer is not an
// ordinal or points past the end of the list — "9" at a three-option gate is not
// a match, it is an answer this gate cannot honour.
function readOrdinal(trimmed, options) {
  let index = null;
  let consumed = 0;
  const digits = trimmed.match(/^#?\s*(\d+)\b/);
  if (digits) {
    // A leading digit is a deliberate act, so "2 the second file" still counts and
    // the remainder rides on as the follow-up instruction.
    index = Number(digits[1]);
    consumed = digits[0].length;
  } else {
    // A word ordinal counts on its own ("second"), with a noun ("second option"),
    // or with the instruction attached ("second: the plan") — but not in mid-
    // sentence, because "one more time" is a request, not a position.
    const word = trimmed.toLowerCase().match(ORDINAL_PHRASE);
    if (word && ORDINAL_TAIL.test(trimmed.slice(word[0].length))) {
      index = ORDINAL_WORDS[word[1]];
      consumed = word[0].length;
    }
  }
  if (!index || index < 1 || index > options.length) return null;
  return { label: options[index - 1], index, consumed };
}
