# A health check cannot import the module it is checking

**Date:** 2026-10-31 · **Context:** `scripts/forge/doctor.mjs`, `AC-P4-9`

## Symptom

`doctor` claims to check that every module in `DRIVER_MODULES` exists. The test for a broken install
expected `doctor` to report the missing module — and instead got a raw `ERR_MODULE_NOT_FOUND` stack with
exit 1 and no JSON at all.

## Cause

The modules are static imports, so a missing one kills the process while the entry point is still
resolving, before `doctor` runs. The check is not useless — it catches a module that exists but is empty,
unreadable or renamed since `DRIVER_MODULES` was written — but the loudest failure mode happens upstream of
it, in an order no check can observe.

Reporting exit 1 with a stack trace is also not the shape `doctor` promises: one JSON action, `status`,
named checks.

## Rule

Split the guarantee by mechanism. `doctor` verifies what it can observe from inside a live process
(present, readable, non-empty, listed in the contract). An import failure is verified by asserting the
**process**: non-zero exit and the module name on stderr — which is what a nightly preflight actually
branches on, and a preflight is the reason `doctor` is allowed to exit non-zero at all.

General form: when a diagnostic reports on X, ask whether X's failure mode prevents the diagnostic from
starting. If it does, the assertion belongs at the exit-code boundary, not in the report.
