// policy-human.mjs — the default policy: a person answers, so this module decides
// nothing (R-P4-1).
//
// Its whole job is to say "not me" in the shape the auto policy uses. The machine
// treats a null choice as "leave the gate waiting", which is the pre-P4 behaviour
// byte for byte: the gate action goes out, the run parks, `next` answers it.
//
// Keeping the refusal in a module rather than in an `if (policy === 'auto')` inside
// the routing is what makes the policy set extensible (R-P4-1): a third policy is a
// file here, not another branch in `machine.mjs`.

import { POLICY } from './contract.mjs';

export const id = POLICY.HUMAN;

/**
 * @param {object} descriptor - the gate, see `gateDescriptor` in machine.mjs
 * @returns {{choice: null, reason: string}}
 */
export function resolve(descriptor) {
  return { choice: null, reason: `${descriptor?.id || 'this decision'} is for the user to answer` };
}
