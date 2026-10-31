// log.mjs — the decision trail, and the only door to stdout (R-P3-4, R-P3-5).
//
// take 1 kept state in one file that every step overwrote, so a run that ended
// badly left no record of the steps that led there; and it wrote its action to
// stdout from four places, so a path could be added that produced an unlogged
// decision. Both problems are closed here: `emit()` is the sole writer of stdout
// and the sole author of `<run>/events.jsonl`, one JSON object per emitted action.
//
// Two rules make that safe rather than noisy:
//
//   - **Writing the trail cannot break the run.** A failed append is swallowed and
//     the action still reaches the host. The trail is a diagnostic; a read-only
//     filesystem must not abort a pipeline that is otherwise fine.
//   - **Context is collected, not repeated at eight call sites.** The verb wrapper
//     opens a trace, the code along the path adds what it learns (answer,
//     interpretation, route, defects, ledger change), and `emit` merges it when it
//     happens to be called. Nothing on a routing path has to remember to log.
//
// The record carries: ts, verb, action, stage, gate, template invoked, answer text,
// interpretation decision, route decision, and any validator defect list (R-P3-5).
// It holds no file contents — a defect list is a line of prose per finding, which
// is what makes the file safe to read after the fact.
//
// Run: imported by run.mjs (verbs, resume) and forge-driver.mjs (the one door).

import fs from 'node:fs';
import path from 'node:path';

import { EVENT_KEYS as TRACE_KEYS } from './contract.mjs';
import { EVENTS_FILENAME } from './paths.mjs';
import { nowIso } from './util.mjs';

// Keys copied from the per-call trace into the event record, in the order they
// read best when the file is opened.
// The field list lives in contract.mjs (EVENT_KEYS): a trail a reader cannot
// predict is a trail nobody reads.

// A defect list comes from a validator and can be long; the trail keeps enough to
// diagnose and points at the state file for the rest.
const DEFECT_LINES_KEPT = 10;

let current = null; // one driver call per process, so a module-level cell is enough
const annotations = new WeakMap();

/** Open the trace for one driver call. `traced()` does this; direct callers need not. */
export function beginTrace(fields = {}) {
  current = { ...fields };
  return current;
}

/**
 * Add to the current trace. A no-op outside a traced call, so unit tests that call
 * the machine directly do not need a logging harness.
 */
export function trace(fields) {
  if (!current) return null;
  Object.assign(current, fields);
  return current;
}

/** Close the trace. Safe to call twice. */
export function endTrace() {
  current = null;
}

/**
 * Wrap a verb so everything it and its callees record lands on the action it
 * returns, and therefore in the event line the entry point emits.
 *
 * The context travels in a WeakMap keyed by the returned object rather than as a
 * property on the action: the host contract defines what an action looks like, and
 * `ts`, `answer` and `verb` are not part of it.
 */
export function traced(fn) {
  return (...args) => {
    beginTrace({ verb: fn.verb ?? null });
    try {
      const action = fn(...args);
      if (action && typeof action === 'object') {
        const context = { ...current };
        for (const key of TRACE_KEYS) {
          if (action[key] !== undefined && context[key] === undefined) context[key] = action[key];
        }
        annotations.set(action, context);
      }
      return action;
    } finally {
      endTrace();
    }
  };
}

/** Name a traced verb, since a wrapper loses `fn.name` and the trail wants the verb. */
export function verb(name, fn) {
  Object.defineProperty(fn, 'name', { value: name });
  fn.verb = name;
  return traced(fn);
}

/** The event record for an action: what the driver decided, plus why it could decide it. */
export function eventRecord(action) {
  const context = annotations.get(action) || {};
  const record = { ts: nowIso(), verb: context.verb ?? null, action: action?.action ?? null };
  for (const key of TRACE_KEYS) {
    if (context[key] === undefined || context[key] === null) continue;
    record[key] = key === 'defects' ? capDefects(context[key]) : context[key];
  }
  // Every action says who it is addressed to — an agent, a gate, or nobody. That
  // is the route, so a record is never missing the one field a reader wants most.
  if (record.route === undefined) {
    const route = routeOf(action);
    if (route) record.route = route;
  }
  return record;
}

function routeOf(action) {
  if (!action?.action) return null;
  if (action.agent) return `${action.action}:${action.agent}`;
  if (action.gate) return `${action.action}:${action.gate}`;
  return action.action;
}

function capDefects(defects) {
  if (!Array.isArray(defects)) return defects;
  if (defects.length <= DEFECT_LINES_KEPT) return defects;
  return [...defects.slice(0, DEFECT_LINES_KEPT), `+${defects.length - DEFECT_LINES_KEPT} more`];
}

/**
 * Send an action to the host and record that it was sent.
 *
 * @param {object} action  the action to print
 * @param {{trail?: boolean}} options  `trail: false` prints without appending —
 *   used by `status`, which reports a run and decides nothing (R-P3-7).
 */
export function emit(action, { trail = true } = {}) {
  if (trail) {
    const runDir = annotations.get(action)?.run_dir ?? (typeof action?.run_dir === 'string' ? action.run_dir : null);
    appendEvent(runDir, eventRecord(action));
  }
  process.stdout.write(`${JSON.stringify(action)}\n`);
  return action;
}

/**
 * Append one event line. Returns whether it landed; a failure is never thrown, and
 * the caller keeps going, because the trail is written for later readers and not
 * for the run in progress.
 */
export function appendEvent(runDir, record) {
  if (!runDir || typeof runDir !== 'string') return false;
  try {
    fs.appendFileSync(path.join(runDir, EVENTS_FILENAME), `${JSON.stringify(record)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the trail. Malformed or unreadable lines are skipped and counted — a trail
 * that got half a line from a killed process still says what happened before it.
 */
export function readEvents(runDir, { limit = null } = {}) {
  const result = { events: [], malformed: 0, missing: false };
  let text;
  try {
    text = fs.readFileSync(path.join(runDir, EVENTS_FILENAME), 'utf8');
  } catch {
    result.missing = true;
    return result;
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      result.events.push(JSON.parse(line));
    } catch {
      result.malformed += 1;
    }
  }
  if (limit !== null) result.events = result.events.slice(-limit);
  return result;
}
