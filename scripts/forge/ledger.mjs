// ledger.mjs — rework budgets, counted by cause (R-P3-1, D8).
//
// take 1 kept one integer per stage (`state.escalations`) and nine places in
// machine.mjs incremented whichever one happened to be nearest. A stage that
// both clarified and took review fixes spent one budget on two different jobs,
// so the gate fired during ordinary work (F7).
//
// Here a cause is the unit: `coder_review_fix` is "the qa-reviewer sent this
// work back", `coder_user_fix` is "the user asked for a fix", and they no longer
// compete. Each cause caps at REWORK_CAP (3), the only change to the number being
// what it is now counted against.
//
// This module is deliberately dumb — read, add, reset, compare. Which cause a
// site reports, and what Retry or Proceed anyway then does, stays in machine.mjs
// with the rest of the routing.
//
// Cause-by-cause mapping from the nine take-1 increments (R-P3-1), so the move
// can be checked rather than re-derived:
//
// | take-1 site (machine.mjs)                                  | was            | cause              |
// |------------------------------------------------------------|----------------|--------------------|
// | `plan_approval` → Revise                                    | planner        | `planner_revise`    |
// | `coder_unsure` → Go back to planner                        | planner        | `planner_escalation`|
// | `coder_unsure` → Clarify                                    | coder          | `coder_clarify`     |
// | `processAfterCoder` → escalate to planner                  | planner        | `planner_escalation`|
// | `review_approval` → Fix                                     | coder          | `coder_user_fix`    |
// | `processAfterQaReviewer` → escalate to coder                | coder          | `coder_review_fix`  |
// | `processAfterTestWriter` → failed tests                     | coder          | `coder_test_fix`    |
// | `testwriter_unsure` → Fix it                                | coder          | `coder_test_fix`    |
// | `seedState` initialisation of the counters                  | —              | `seedLedger()`      |
//
// The four loops that shared `escalations.coder` now hold their own budget, which
// is the behaviour change D8 asks for. `RETIRE: state.escalations` — nothing reads
// it any more, and the ledger replaces it rather than running beside it.

import { REWORK_CAP, REWORK_CAUSE_IDS, REWORK_CAUSES } from './contract.mjs';
import { loadConfig } from './config.mjs';

/** A fresh budget per cause. Every run starts with all of them full. */
export function seedLedger() {
  return Object.fromEntries(REWORK_CAUSE_IDS.map((cause) => [cause, 0]));
}

/**
 * The budget for one cause. An unknown cause is a programming error, not a user
 * condition: silently returning 0 would hand an unlimited budget to a typo.
 */
function requireCause(cause) {
  if (!Object.prototype.hasOwnProperty.call(REWORK_CAUSES, cause)) {
    throw new Error(`unknown rework cause "${cause}" — add it to REWORK_CAUSES or fix the call site`);
  }
}

/**
 * The cap for one cause (R-P3-1: 3 for all of them today).
 *
 * The number can be configured (R-P4-7 `maxRework`), but a run that started under one
 * setting must not have its ceiling moved halfway through: the value recorded in state at
 * `start` wins over the value on disk now.
 */
export function reworkCap(cause, state = null) {
  requireCause(cause);
  return REWORK_CAUSES[cause].cap ?? state?.max_rework ?? loadConfig().values.maxRework ?? REWORK_CAP;
}

/** How many rounds of this cause have been spent. */
export function reworkCount(state, cause) {
  requireCause(cause);
  return state?.ledger?.[cause] ?? 0;
}

/**
 * Spend one round and report the new count.
 *
 * The count climbs to the cap and stops there: a gate at "4 of 3" would describe
 * a budget that does not exist.
 */
export function bumpRework(state, cause) {
  requireCause(cause);
  if (!state.ledger) state.ledger = seedLedger();
  const count = Math.min(reworkCount(state, cause) + 1, reworkCap(cause, state));
  state.ledger[cause] = count;
  return count;
}

/** True when this cause has no round left, i.e. the cap gate owns the next step. */
export function reworkExhausted(state, cause) {
  return reworkCount(state, cause) >= reworkCap(cause, state);
}

/**
 * Refund one cause. Called by `Retry` at `rework_cap`, which is the user saying
 * "this loop is worth another pass" — the other budgets are untouched, so buying
 * a round for one loop cannot spend a round on another.
 */
export function resetRework(state, cause) {
  requireCause(cause);
  if (!state.ledger) state.ledger = seedLedger();
  state.ledger[cause] = 0;
  return 0;
}

/** What the run has spent, for `status` and the cap gate's digest. Causes at 0 are included so the shape is stable. */
export function ledgerSnapshot(state) {
  const out = {};
  for (const cause of REWORK_CAUSE_IDS) {
    out[cause] = { count: reworkCount(state, cause), cap: reworkCap(cause, state) };
  }
  return out;
}
