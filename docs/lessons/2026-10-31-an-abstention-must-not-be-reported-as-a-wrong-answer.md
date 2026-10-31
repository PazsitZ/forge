# An abstention must not be reported as a wrong answer

Date: 2026-10-31

The unattended policy aborts on a gate it has no rule for. That was implemented by returning the
`Abort` label and letting the caller's option-membership check fall through — so the log carried two
contradictory statements in one reason: the policy answered the gate *"with `Abort`, which is not one
of its options"* and, three lines later, *"has no rule for gate `coder_unsure`"*. The second is true.
The first accuses the policy of inventing an answer it never invented, and sends whoever reads it to
debug option matching instead of writing the missing rule.

Fix: a policy resolution carries an explicit `abort` flag, the caller branches on it **before**
validating membership, and the reason is one sentence naming stage, artifact, defects, the gate's
real options, and that the run directory is intact.

Rule: "the machine did not know" and "the machine answered wrongly" are different failures and must
not share an error string. Represent refusal in the return value, not in a value chosen to fall
through a check.
