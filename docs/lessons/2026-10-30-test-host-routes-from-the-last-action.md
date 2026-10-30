# A test host must route from the action it just got

A scenario helper that "drives to stage N" cached the action from `startRun()` and answered *that*
later, so `Approve` was sent while the driver waited for a qa handoff. Result: 13 of 16 acceptance
tests failed, and the failure text (`+ 'qa-reviewer' - 'test-writer'`) read like a routing bug in the
driver. It was not — the helper had answered a gate that was already closed, the driver re-emitted the
pending invoke, and every later step shifted by one.

Same shape in the opposite direction: a helper that returned `{host}` instead of the action it
produced, hiding which step a scenario stood on.

## Rule

In a harness, derive every step from the action the previous call returned. Keep the current action in
one variable, thread it forward, and assert on it at each transition
(`assert.equal(action.agent, STAGES.CODER)`), so a wrong state fails at the step that caused it and
names the stage — not three steps later, as an apparent defect in the code under test.

Store state only when it *is* state (a run directory, a cwd). An action is not state: it is the
position, and it goes stale on the next call.
