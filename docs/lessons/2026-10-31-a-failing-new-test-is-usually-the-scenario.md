# A failing new test is usually the scenario, not the code

Adding the D3 routing guard, the first two versions of the new scenario failed with exactly the old
behaviour — the coder invoked where the test-writer should have been. Both times the router was right
and the scenario was wrong.

1. The findings fixture was written from memory: `overall: issues_found`. The contract spells it
   `issues-found` (`contract.mjs:REVIEW.ISSUES_FOUND`), so the validator saw no verdict, the handoff
   never validated, and no routing decision was ever reached.
2. The scenario parked at the wrong stage. `Host.atCoder()` ends with the coder *invoked*; the review
   file I then wrote was read against a coder handoff, and the driver correctly reported a coder defect.
   `atReviewer()` was the helper that ends where a `qa-reviewer` handoff is expected.

A third, quieter version of the same error: the follow-up list claimed the pipeline diagram had no
correctness check at all. `p5_diagram_matches_contract` already asserted every stage name appears in the
SVG — the real gap was only the generator's own table. The claim came from my earlier notes rather than
from the test file.

## Rule

When a new test fails in the shape of the bug it is meant to catch, check the scenario before the
source:

- copy the fixture from a passing sibling test instead of writing the format from memory, then change
  only the parts under test;
- confirm which stage the host helper actually parks at — read its body, not its name — before
  asserting where the next action goes;
- when reusing an old audit note as a claim about current code, re-read that file first; a gap that is
  already half-guarded costs a day of work that buys nothing.
