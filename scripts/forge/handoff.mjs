// handoff.mjs — reading what an agent wrote about itself.
//
// Two shapes are read here: the JSON block the driver routes on, and the
// narrative sections it quotes to the user when it escalates. The narrative is
// the human-facing half; `deriveConcern` is what turns it into a sentence.

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { CERTAINTY, HANDOFF, HANDOFF_FILE, NARRATIVE_FIELDS, SECTIONS, STATUS, TEST_RESULT } from './contract.mjs';
import { DriverError } from './util.mjs';

// How a payload was found. Reported so a run can tell whether an agent followed
// SC-handoff-1 or got rescued by a fallback; only `none` is a defect.
export const FORM = {
  BARE: 'bare-object',
  FENCED_BEFORE_DIVIDER: 'fenced-before-divider',
  FENCED_ANYWHERE: 'fenced-anywhere',
};

/**
 * Read the handoff payload an agent wrote.
 *
 * SC-handoff-1 as the agents actually specify it (`agents/planner.md`: "the
 * `## handoff-payload` JSON below ... then `---`, then") is a bare JSON object
 * followed by a line containing only `---`. `scripts/nightly/report.py` has read
 * runs in exactly that shape all along; the fenced block is what master's
 * *template* shows, so both are accepted — the fenced form first looked for in
 * the region before the divider, then anywhere as a last resort.
 *
 * Never throws on content: a handoff that cannot be understood is a defect the
 * caller reports to the agent, not an exception that kills the run (R-P1-2).
 */
export function parseHandoff(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    return { ok: false, form: null, payload: null, error: `expected handoff file ${filePath} is unreadable: ${e.message}` };
  }

  const divider = text.search(/^---\s*$/m);
  const head = divider === -1 ? text : text.slice(0, divider);

  // 1. leading bare object, looked for only outside fenced regions — otherwise a
  //    fenced payload would be reported as bare, because the first `{` in the
  //    head is the one inside the fence.
  const bare = firstJsonObject(stripFences(head));
  const fencedHead = fencedJson(head);
  const fencedAll = fencedJson(text);

  if (bare) {
    const parsed = parseJson(bare.json);
    if (parsed.value) return { ok: true, form: FORM.BARE, payload: parsed.value, error: null };
  }

  // 2. fenced block inside the head region (the shape master's templates show)
  if (fencedHead) {
    const parsed = parseJson(fencedHead);
    if (parsed.value) return { ok: true, form: FORM.FENCED_BEFORE_DIVIDER, payload: parsed.value, error: null };
  }

  // 3. fenced block anywhere — the pre-v2 shape, kept so an old run directory
  //    still resumes; deprecated, so the caller logs the form it settled for.
  if (fencedAll) {
    const parsed = parseJson(fencedAll);
    if (parsed.value) return { ok: true, form: FORM.FENCED_ANYWHERE, payload: parsed.value, error: null };
  }

  const sawBraces = Boolean(bare || fencedHead || fencedAll);
  return {
    ok: false,
    form: null,
    payload: null,
    error: sawBraces
      ? `handoff JSON in ${filePath} is not valid JSON`
      : `no handoff JSON found in ${filePath}`,
  };
}

function stripFences(text) {
  return text.replace(/```[\s\S]*?```/g, '');
}

function parseJson(raw) {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? { value } : { value: null };
  } catch {
    return { value: null };
  }
}

// Scan for the first balanced {...} object, honouring strings and escapes so a
// brace inside a quoted path does not end the scan early.
function firstJsonObject(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { json: text.slice(start, i + 1), index: start };
    }
  }
  return null;
}

function fencedJson(text) {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return m ? m[1] : null;
}

/**
 * Validate a payload against the stage's contract row.
 *
 * Returns a defect list. Nothing here throws and nothing here guesses an
 * identity: an `agent` field naming another stage is a defect that stops
 * routing, because accepting it is what let stages run out of order (F1).
 */
export function validateHandoff(payload, stage) {
  const defects = [];
  if (!payload || typeof payload !== 'object') {
    return { ok: false, defects: ['handoff payload is not a JSON object'], normalized: {} };
  }

  const spec = HANDOFF[stage];
  if (!spec) return { ok: true, defects: [], normalized: { ...payload } };

  if (payload.agent !== undefined && payload.agent !== stage) {
    defects.push(`handoff was written by "${payload.agent}" but read for stage "${stage}"`);
  }

  const nullable = spec.nullable || [];
  for (const field of spec.required) {
    // `certainty` is listed as required by the contract but handled below: an
    // absent one is normalised to unsure rather than rejected (R-P1-2), so the
    // generic presence check must not fire for it.
    if (field === 'certainty') continue;
    // A field the spec writes as `… | null` answers "there is none" with null, and that is
    // present. Only an absent key is missing there.
    if (nullable.includes(field)) {
      if (payload[field] === undefined) defects.push(`missing required field "${field}" (null is an acceptable value)`);
      continue;
    }
    if (payload[field] === undefined || payload[field] === null || payload[field] === '') {
      defects.push(`missing required field "${field}"`);
    }
  }

  const normalized = { ...payload };

  // `status` drives routing, so an unknown value is a defect rather than a
  // default to something safe-looking.
  if (payload.status !== undefined && payload.status !== null) {
    if (!Object.values(STATUS).includes(payload.status)) {
      defects.push(`"status" value "${payload.status}" is not one of ${Object.values(STATUS).join(', ')}`);
    }
  }

  // A missing certainty is treated as unsure (R-P1-2): the run stops at a gate
  // rather than advancing on an unstated confidence. An *unknown* value is a
  // defect, because silently mapping "maybe" to "sure" would be worse.
  if (payload.certainty === undefined || payload.certainty === null || payload.certainty === '') {
    normalized.certainty = CERTAINTY.UNSURE;
  } else if (!Object.values(CERTAINTY).includes(payload.certainty)) {
    defects.push(`"certainty" value "${payload.certainty}" is not one of ${Object.values(CERTAINTY).join(', ')}`);
  }

  if (payload.test_result !== undefined && payload.test_result !== null) {
    const folded = foldTestResult(payload.test_result);
    if (folded) normalized.test_result = folded;
    else defects.push(`"test_result" value "${payload.test_result}" is not one of ${Object.values(TEST_RESULT).join(', ')}`);
  }

  if (payload.escalate === true) {
    if (!payload.escalate_to) defects.push('"escalate" is true but "escalate_to" is missing');
    if (!payload.escalate_reason) defects.push('"escalate" is true but "escalate_reason" is missing');
  }

  return { ok: defects.length === 0, defects, normalized };
}

// "PASSED", "passed", "Passed", "ok" all mean the same thing to a router.
function foldTestResult(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === TEST_RESULT.PASS || v === 'passed' || v === 'ok' || v === 'passing') return TEST_RESULT.PASS;
  if (v === TEST_RESULT.FAIL || v === 'failed' || v === 'failing') return TEST_RESULT.FAIL;
  if (v === TEST_RESULT.SKIP || v === 'skipped' || v === 'n/a') return TEST_RESULT.SKIP;
  return null;
}

/**
 * R-P1-4: "size:first-16-hex-of-sha256" for a file, or null when the file does
 * not exist. Cheap, and it changes whenever the agent actually wrote anything —
 * which is exactly the question a stale handoff asks. mtime is not used: a copy
 * or a sync can move it without changing a byte, and a re-run of the same agent
 * can rewrite identical bytes, which is still "nothing new".
 */
export function fingerprint(filePath) {
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch {
    return null;
  }
  return `${buf.length}:${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}`;
}

export function readHandoffJson(filePath) {
  const parsed = parseHandoff(filePath);
  if (!parsed.ok) throw new DriverError(parsed.error);
  return parsed.payload;
}

export function extractSection(text, heading) {
  const lines = text.split('\n');
  const startIdx = lines.findIndex((l) => l.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (startIdx === -1) return '';
  const body = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join('\n').trim();
}

// The audit log's own headings carry trailing prose (`## pending — needs user
// decision`), which the exact matcher above cannot see. Prefix match, same
// case-insensitivity, first hit wins.
export function extractSectionLoose(text, heading) {
  const want = `## ${heading.toLowerCase()}`;
  const lines = text.split('\n');
  const startIdx = lines.findIndex((l) => l.trim().toLowerCase().startsWith(want));
  if (startIdx === -1) return '';
  const body = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join('\n').trim();
}

export function extractField(text, field) {
  const re = new RegExp(`^-\\s*${field}\\s*:\\s*(.*)$`, 'mi');
  const m = text.match(re);
  return m ? m[1].trim() : '';
}

/**
 * `key: value` whether it is a bullet or bare prose.
 *
 * The agent templates use both shapes — `agents/qa-reviewer.md` writes
 * `overall: clean` under `## summary`, `agents/coder.md` writes `- tests: not-run`
 * under `## state` — and a validator that only recognises one reports the other
 * as missing.
 */
export function extractLooseField(text, field) {
  const re = new RegExp(`^[-*]?\\s*${field}\\s*:\\s*(.*)$`, 'mi');
  const m = String(text ?? '').match(re);
  return m ? m[1].trim() : '';
}

// The things `deriveConcern` says when there is nothing to say. A gate question
// or a fix prompt that quotes one of these reads as a sentence with a hole in
// it, so callers that would show it test against this set instead.
export const NO_DETAIL = new Set(['none', '', 'no further detail provided', 'no further detail available']);

export function hasDetail(text) {
  return !NO_DETAIL.has(String(text ?? '').trim().toLowerCase());
}

export function deriveConcern(narrativeText) {
  const why = extractSection(narrativeText, SECTIONS.WHY_HANDOVER);
  if (why) return why;
  const issues = extractField(narrativeText, NARRATIVE_FIELDS.OPEN_ISSUES);
  if (hasDetail(issues)) return issues;
  return 'no further detail provided';
}

export function deriveConcernFromHandoff(runDir, stage) {
  try {
    const text = fs.readFileSync(path.join(runDir, HANDOFF_FILE[stage] || `${stage}.md`), 'utf8');
    return deriveConcern(text);
  } catch {
    return 'no further detail available';
  }
}
