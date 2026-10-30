# A failed multi-edit call applies none of its edits

`edit` with several `edits[]` entries is atomic. When one `oldText` fails to match, the whole call is
rejected — including the entries that would have matched.

## What happened

Working on `scripts/forge/machine.mjs`, one call carried three edits: two for `machine.mjs`, one whose
text actually lived in a test file. The error named only `edits[2]`. Two changes were assumed to have
landed, the code was re-read assuming them, and a debug cycle went nowhere before
`grep` showed the old lines still in place.

The same trap bites when an edit targets the wrong file: the error names the index, not the file, and
the index that failed is often not the one that was wrong.

## Rule

After any `edit` error, re-read the file (or `grep` the target lines) before reasoning about the
code's behavior. Nothing was applied. Split edits per file, and when a call carries many entries,
verify with grep rather than trusting the count of "Successfully replaced N blocks" against a
partial expectation.
