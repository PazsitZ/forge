# A spec example must satisfy its own contract — only a real run proves it

Date: 2026-10-31

`agents/planner.md` shows a handoff payload example. It omitted `agent` and `ts`, both required by
`COMMON_HANDOFF_REQUIRED`. The first live run on a second host therefore had its planner handoff
**rejected by the driver for obeying its own spec**. Nothing in 155 passing tests could see it:
fixtures are written by the author of the code under test, and they are written from the contract
module, not from the prose an agent reads.

Two rules follow:

- An example in a spec is normative. If the spec shows a payload, a test should compare that
  payload's keys against the contract (`phase-0` does this now) — otherwise the example is the bug.
- Before claiming a port or an integration works, run it end to end on the real host once and keep
  the artifacts. That single run also produced two machine defects (clean-review notes counted as
  findings; a policy refusal worded as an invented answer) that no harness scenario had reached.
