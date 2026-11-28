// Unit tests for scripts/forge/interpret.mjs — reading a human answer as a gate option.
//
// These are unit-level on purpose. The question here is not what the machine does with a
// resolution (the phase suites cover that through the CLI); it is whether a sentence means
// what the driver is about to act on. OPEN-2 was a gate-integrity bug, and a gate-integrity
// bug is cheapest to pin at the function that made it.
//
// The rule the cases defend: a rejection may never resolve to a branch that lets the run
// move on, and an answer that carries an instruction may never be answered by an approval
// that drops it. Falling through to the gate's rework branch costs a round and is visible;
// approving something the human objected to is neither.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { OPTION } from '../../scripts/forge/contract.mjs';
import { answer } from '../../scripts/forge/interpret.mjs';

// plan_approval as the contract defines it: Approve first, Revise the rework branch.
const PLAN = [OPTION.APPROVE, OPTION.REVISE, OPTION.ABORT];
const PLAN_FREE = OPTION.REVISE;
// review_approval: Fix is the rework branch.
const REVIEW = [OPTION.APPROVE, OPTION.FIX, OPTION.ABORT];
const REVIEW_FREE = OPTION.FIX;

function says(text, options = PLAN, free = PLAN_FREE) {
  return answer(text, options, free);
}

test('an exact label is the answer, with no interpretation attached', () => {
  for (const label of PLAN) {
    assert.deepEqual(says(label), { matched: label, followUp: '', interpretation: null });
  }
});

test('a label typed in another case still answers the gate', () => {
  const r = says('approve');
  assert.equal(r.matched, OPTION.APPROVE);
  assert.equal(r.interpretation, null);
});

test('"Label: instruction" keeps the instruction', () => {
  const r = says('Revise: the timer name is wrong');
  assert.equal(r.matched, OPTION.REVISE);
  assert.equal(r.followUp, 'the timer name is wrong');
});

// ---- OPEN-2: a label is not a substring ----------------------------------------------

test('a label inside a longer word is not an answer', () => {
  // "Fixing" begins with "Fix". A prefix read would strip nothing and hand the coder a
  // blank instruction while pretending the human asked for a fix round.
  const r = says('Fixing that is wrong is not worth it', REVIEW, REVIEW_FREE);
  assert.equal(r.followUp, 'Fixing that is wrong is not worth it', 'the text must ride on verbatim');
  assert.notEqual(r.interpretation, null, 'a prefix read would carry no interpretation');
});

// ---- OPEN-2: negation ----------------------------------------------------------------

test('a refusal cue vetoes an approval reading', () => {
  for (const text of ['not ok', 'do not proceed', 'no, that is not fine', "don't go ahead", 'nope']) {
    const r = says(text);
    assert.notEqual(r.matched, OPTION.APPROVE, `"${text}" must not approve`);
    assert.equal(r.followUp, text, `"${text}" must reach the rework branch verbatim`);
  }
});

test('a refusal cue vetoes the other branches too, not only approval', () => {
  // "no, do not fix it" contains a fix needle. Reading it as Fix would start a fix round
  // the human just refused. It lands on the same label by fall-through, so the assertion
  // is on the record: the driver must not claim it read the answer as Fix.
  const r = says('no, do not fix it', REVIEW, REVIEW_FREE);
  assert.equal(r.followUp, 'no, do not fix it');
  assert.ok(!/"was read as"/.test(r.interpretation), `must not claim a keyword read: ${r.interpretation}`);
});

test('a refusal word that is the branchs own vocabulary does not veto it', () => {
  // "cancel", "stop", "abort" are in the refusal list and are also legitimate answers at
  // this gate. A blanket veto would make Abort unanswerable in prose.
  for (const text of ['cancel', 'stop', 'abort', 'never mind', 'shut it down']) {
    const r = says(text);
    assert.equal(r.matched, OPTION.ABORT, `"${text}" should reach Abort`);
  }
});

// ---- OPEN-2: approval words plus content ---------------------------------------------

test('an approval word with an objection attached approves nothing', () => {
  for (const text of [
    'yes, but the retry loop is wrong',
    'ok, though the naming is off',
    'fine except the timer unit',
  ]) {
    const r = says(text);
    assert.notEqual(r.matched, OPTION.APPROVE, `"${text}" must not approve`);
    assert.equal(r.matched, OPTION.REVISE, `"${text}" must go to the rework branch`);
    assert.equal(r.followUp, text, `"${text}" must be carried verbatim`);
    assert.match(r.interpretation, /nothing was approved/i, `"${text}" must say so plainly`);
  }
});

test('an approval word with an instruction attached carries the instruction', () => {
  const r = says('ok, and log the timings too');
  assert.notEqual(r.matched, OPTION.APPROVE);
  assert.equal(r.followUp, 'ok, and log the timings too');
  assert.match(r.interpretation, /log/);
});

test('a bare yes still approves', () => {
  for (const text of ['yes', 'ok', 'okay', 'lgtm', 'yep, sounds good', 'fine, go ahead', 'good to go', 'ship it']) {
    const r = says(text);
    assert.equal(r.matched, OPTION.APPROVE, `"${text}" should approve`);
  }
});

test('"looks good, go ahead" approves', () => {
  // The case phase-1 pins through the CLI. Two approval phrases and nothing else is an
  // answer, not an instruction.
  const r = says('looks good, go ahead');
  assert.equal(r.matched, OPTION.APPROVE);
});

// ---- ordinals and fall-through (unchanged behaviour, now pinned) ---------------------

test('a digit answers by position, and the remainder rides on', () => {
  const r = says('2: rename it');
  assert.equal(r.matched, OPTION.REVISE);
  assert.equal(r.followUp, 'rename it');
  assert.match(r.interpretation, /option 2 of 3 by position/);
});

test('"one more time" is a request, not position one', () => {
  const r = says('one more time', [OPTION.RETRY, OPTION.ABORT], OPTION.RETRY);
  assert.equal(r.matched, OPTION.RETRY);
});

test('an answer past the end of the list is not a match', () => {
  const r = says('9');
  assert.equal(r.matched, OPTION.REVISE, 'falls through to the free-text branch');
  assert.equal(r.followUp, '9');
});

test('a gate with no free-text branch says it cannot honour the answer', () => {
  const r = answer('yes, but the naming is off', [OPTION.APPROVE, OPTION.ABORT], null);
  assert.equal(r.matched, null);
  assert.match(r.interpretation, /no free-text branch/);
  assert.match(r.interpretation, new RegExp(OPTION.APPROVE), 'and must list what it could accept');
});

test('empty input is not an answer', () => {
  for (const blank of ['', '   ', null, undefined]) {
    assert.deepEqual(says(blank), { matched: null, followUp: '', interpretation: null });
  }
});
