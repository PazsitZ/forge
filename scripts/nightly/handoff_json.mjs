#!/usr/bin/env node
// handoff_json.mjs — the nightly's window into a run directory.
//
// `report.py` used to carry its own regex for the handoff front-matter. That regex was a
// second parser: it matched the fenced shape only, so a bare-JSON handoff — legal since
// F17, and what a model writes when nobody tells it otherwise — read as an empty payload,
// and the report showed a stage that ran with no fields. Two parsers drift; there is one.
//
// This file adds no pipeline logic. It calls the driver's own parser and prints JSON, so
// what the morning report reads is what the driver read the night the run happened.
//
//   node scripts/nightly/handoff_json.mjs <run_dir> [stage ...]
//
// Output: `{"<stage>": <payload>, ...}` for the stages present. A handoff that is present
// but unreadable appears as `{..., "_error": "..."}` rather than being dropped: a missing
// stage in the report looks exactly like a stage that never ran, and those are different
// facts worth telling apart.

import fs from 'node:fs';
import path from 'node:path';

import { HANDOFF_FILE, STAGES } from '../forge/contract.mjs';
import { parseHandoff, validateHandoff } from '../forge/handoff.mjs';

const STAGE_ORDER = [
  STAGES.PLANNER,
  STAGES.CODER,
  STAGES.QA_REVIEWER,
  STAGES.TEST_WRITER,
  STAGES.DOCS_WRITER,
];

/**
 * Parse one stage's handoff through the driver's parser.
 *
 * @returns {object|null} the payload plus `_form` (and `_error` / `_defects` when the
 *   file is damaged), or null when the stage wrote nothing at all.
 */
function readOne(runDir, stage) {
  const file = path.join(runDir, HANDOFF_FILE[stage] ?? `${stage}.md`);
  if (!fs.existsSync(file)) return null;

  const parsed = parseHandoff(file);
  if (!parsed.ok) {
    return { _error: parsed.error, _form: parsed.form };
  }

  // Defects ride along so the report can show a handoff that parsed but broke its field
  // rules — the case that used to render as a clean stage.
  const { defects, normalized } = validateHandoff(parsed.payload, stage);
  return {
    ...normalized,
    _form: parsed.form,
    ...(defects.length ? { _defects: defects } : {}),
  };
}

function main(argv) {
  const runDir = argv[0];
  if (!runDir) {
    process.stderr.write('usage: handoff_json.mjs <run_dir> [stage ...]\n');
    return 2;
  }
  const wanted = argv.length > 1 ? argv.slice(1) : STAGE_ORDER;
  const out = {};
  for (const stage of wanted) {
    const payload = readOne(runDir, stage);
    if (payload !== null) out[stage] = payload;
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
  return 0;
}

process.exit(main(process.argv.slice(2)));
