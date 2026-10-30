> **Superseded by P2 of the forge-driver v2 rewrite** (`docs/todo/phases/phase-2-correctness.md`,
> R-P2-1/R-P2-9). What this document asks for exists now: `scripts/forge/validators.mjs` runs
> the checks below before the gate is built, the override it predicts is the gate's
> `certainty_override`, and `scripts/nightly/gate.sh` shares the rules through
> `scripts/forge/contract.mjs`. Kept for the reasoning behind the design.

Strict gating — the real fix
Your gate already exists but is fed by the model's self-report. forge-driver.mjs:128:


if (handoff.certainty !== 'sure') {
  question += ` Note: planner flagged certainty=${handoff.certainty} — ${concern}`;
E said sure, so the gate asked a generic question with no warning. A wrongly-confident model routes around the whole mechanism. Instructions in planner.md have the same weakness — they're advisory.

Add a validator before the plan_approval gate that overrides the self-report:


const plan = readFileSync(planPath, 'utf8');
const required = ['## Context','## Scope','## Requirements','## Implementation steps',
                  '## Reachability','## Existing patterns to reuse','## Out of scope','## Open questions'];
const missing     = required.filter(h => !plan.includes(h));
const unreachable = /\|\s*\*\*NO/.test(plan);
const openQs      = (plan.split('## Open questions')[1] || '')
                      .split('\n').filter(l => l.trim().startsWith('-')).length;

if (missing.length || unreachable || (openQs && handoff.certainty === 'sure')) {
  handoff.certainty = 'unsure';          // ← the important line
  concern = [ missing.length && `missing sections: ${missing}`,
              unreachable   && 'unreachable symbols in scope',
              openQs        && `${openQs} open questions` ].filter(Boolean).join('; ');
}
~20 lines, model-independent, and it's the only check in the pipeline that doesn't trust the agent. Everything in planner.md is a request; this is enforcement.