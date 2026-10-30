// Records golden transcripts for AC-P0-2 against the CURRENT driver on disk.
//
// Run this ONLY at a parity baseline (pre-split, and never after a deliberate
// behavior change). `node --test` compares live output to what it wrote here.
//
//   node tests/scripts/record-golden.mjs
//
// Goldens are normalized: `<TS>`, `<RUN>`, `<WF>` replace the two clock values
// and the unsubstituted `{workflow-dir}` token. Everything else is byte-exact.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, GOLDEN_NAMES, runScenario } from './fake-host.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_DIR = path.join(__dirname, 'golden');

fs.mkdirSync(GOLDEN_DIR, { recursive: true });

for (const name of GOLDEN_NAMES) {
  const { transcript, error } = runScenario(SCENARIOS[name]);
  if (error) {
    process.stderr.write(`FAIL ${name}: ${error}\n`);
    process.exitCode = 1;
    continue;
  }
  const out = path.join(GOLDEN_DIR, `${name}.jsonl`);
  fs.writeFileSync(out, `${transcript}\n`, 'utf8');
  const steps = transcript.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const last = steps.at(-1)?.action?.action ?? 'none';
  process.stdout.write(`wrote ${path.relative(process.cwd(), out)} (${steps.length} steps, ends: ${last})\n`);
}
