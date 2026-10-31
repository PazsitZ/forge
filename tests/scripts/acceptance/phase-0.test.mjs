// acceptance/phase-0.test.mjs — AC-P0-1..8 (docs/todo/phases/phase-0-rebase-and-contract.md)
//
// Scenario ids follow R-P0-6: `p0_<slug>`, matching the harness column of the AC table.
// A phase begins by unskipping these and ends with none skipped.
//
// Scope note: these are acceptance checks over the tree, not unit tests. The contract's
// internal cross-table consistency lives in ../contract.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as C from '../../../scripts/forge/contract.mjs';
import { loadTemplate, renderTemplate } from '../../../scripts/forge/render.mjs';
import { GOLDEN_NAMES, SCENARIOS, runScenario } from '../fake-host.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const GOLDEN_DIR = path.join(ROOT, 'tests', 'scripts', 'golden');
const PROMPTS_DIR = path.join(ROOT, 'scripts', 'prompts');

function git(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  } catch {
    return null; // no git, or no `master` ref (e.g. a shallow CI clone)
  }
}

// ---- AC-P0-1 --------------------------------------------------------------

// AC-P5-4 retires "dispatcher" from the live agent specs, so "byte-identical to master" is
// now "identical except the edits P5 declares". Both halves are still enforced: no other file
// may drift, and a changed line may only be one of the two edits below — an agent spec whose
// routing prose was rewritten under cover of a rename is the failure this catches.
//   1. word sweep — "dispatcher" names a component that no longer exists, so the word may
//      change while the instruction may not;
//   2. planner.md moving `agent` and `ts` from prose into its handoff-payload block, as its
//      four sibling specs already do. The driver required both keys all along; only the
//      planner's JSON hid them, and the first real pi run wrote the block verbatim and had
//      its handoff rejected for a key the block never showed.
const P5_WORD_SWEEP = /^agents\/(coder|planner|qa-reviewer|test-writer)\.md$/;
const P5_ADDED_PAYLOAD_KEYS = new Set(['  "agent": "planner",', '  "ts": "{ISO-timestamp}",']);

function p5AgentEditAllowed(file, oldLine, newLine) {
  if (oldLine.includes('dispatcher') && /\bdriver\b/.test(newLine)) return true;
  if (file !== 'agents/planner.md') return false;
  // The prose that used to carry the two keys, and the trimmed line that replaced it.
  if (oldLine.includes('`, then `---`, then:') && newLine === '`---`, then:') return true;
  return (
    oldLine.includes('handoff-payload` JSON below plus') &&
    newLine.includes('handoff-payload` JSON below')
  );
}

function p0_agents_match_master() {
  const changed = git(['diff', '--name-only', 'master', '--', 'agents/']);
  if (changed === null) return; // cannot check without a master ref
  const list = changed.split('\n').filter(Boolean);
  const unexpected = list.filter((f) => f !== 'agents/dispatcher.md' && !P5_WORD_SWEEP.test(f));
  assert.deepEqual(
    unexpected,
    [],
    `agents/ must be byte-identical to master apart from the dispatcher deletion and the P5 word sweep; changed: ${unexpected.join(', ')}`
  );

  for (const file of list.filter((f) => P5_WORD_SWEEP.test(f))) {
    const before = git(['show', `master:${file}`]);
    if (before === null) continue;
    const oldLines = before.split('\n');
    // Set the two payload keys aside so the rest can be compared line by line.
    const newLines = fs
      .readFileSync(path.join(ROOT, file), 'utf8')
      .split('\n')
      .filter((l) => !(file === 'agents/planner.md' && P5_ADDED_PAYLOAD_KEYS.has(l)));
    assert.equal(newLines.length, oldLines.length, `${file}: the P5 edits must not add or drop instructions`);
    oldLines.forEach((line, i) => {
      if (line === newLines[i]) return;
      assert.ok(
        p5AgentEditAllowed(file, line, newLines[i]),
        `${file}:${i + 1} changed in a way P5 did not declare:\n  ${line}\n  -> ${newLines[i]}`
      );
    });
  }
}

// ---- AC-P0-2 --------------------------------------------------------------

function p0_parity_golden_run() {
  for (const name of GOLDEN_NAMES) {
    const goldenPath = path.join(GOLDEN_DIR, `${name}.jsonl`);
    assert.ok(fs.existsSync(goldenPath), `no golden transcript for "${name}" — run node tests/scripts/record-golden.mjs at a parity baseline`);
    const expected = fs.readFileSync(goldenPath, 'utf8').trimEnd();
    const { transcript, error } = runScenario(SCENARIOS[name]);
    assert.ok(!error, `scenario "${name}" failed: ${error}`);
    assert.equal(
      transcript.trimEnd(),
      expected,
      `scenario "${name}" diverged from the golden transcript recorded before the module split`
    );
  }
}

// ---- AC-P0-3 --------------------------------------------------------------

function collectStrings(value, out = new Set()) {
  if (typeof value === 'string') out.add(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectStrings(v, out);
  return out;
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
}

function p0_contract_single_source() {
  const owned = collectStrings({
    STAGES: C.STAGES,
    ACTIONS: C.ACTIONS,
    AWAITING: C.AWAITING,
    AFTER_PLANNER: C.AFTER_PLANNER,
    CERTAINTY: C.CERTAINTY,
    STATUS: C.STATUS,
    TEST_RESULT: C.TEST_RESULT,
    REWORK_CAUSES: C.REWORK_CAUSES,
    RUN_FILES: C.RUN_FILES,
    OPTION: C.OPTION,
    GATE_IDS: C.GATE_IDS,
    MODE: C.MODE,
    SECTIONS: C.SECTIONS,
    NARRATIVE_FIELDS: C.NARRATIVE_FIELDS,
  });

  // The entry point's verbs are CLI surface from commands/forge.md, not pipeline
  // vocabulary, and `next` collides with the future gate option of the same name.
  const CLI_SURFACE = new Set(['start', 'next']);
  const ENTRY = 'forge-driver.mjs';

  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue;
      if (full.endsWith(path.join('forge', 'contract.mjs'))) continue;
      const src = stripComments(fs.readFileSync(full, 'utf8'));
      for (const raw of src.match(/'([^'\\\n]*)'|`([^`\\$]*)`/g) || []) {
        const inner = raw.slice(1, -1);
        if (!owned.has(inner)) continue;
        if (entry.name === ENTRY && CLI_SURFACE.has(inner)) continue;
        offenders.push(`${path.relative(ROOT, full)}: '${inner}'`);
      }
    }
  };
  walk(path.join(ROOT, 'scripts'));

  assert.deepEqual(offenders, [], `these literals duplicate contract values and will drift:\n${offenders.join('\n')}`);
}

// ---- AC-P0-4 --------------------------------------------------------------

// The JSON keys in the agent spec's *file* block — the authoritative list of what that stage
// writes into its handoff. Anchored on "Part 1 — JSON front-matter" (four specs) or
// "## handoff-payload" (planner.md), because each spec also carries a second, response-shaped
// block later under "Response to orchestrator" that the driver never reads and that omits the
// identity keys — anchoring on the wrong one would bless the wrong field set.
// Keys only: the spec's values are prose like "done | escalate", not JSON.
function specPayloadFields(stage) {
  const doc = fs.readFileSync(path.join(ROOT, 'agents', `${stage}.md`), 'utf8');
  const anchor = doc.search(/\*\*Part 1\b|^##\s*handoff-payload\b/m);
  if (anchor === -1) return null;
  const block = doc.slice(anchor).match(/```json\s*([\s\S]*?)```/);
  if (!block) return null;
  return new Set([...block[1].matchAll(/^\s*"([a-z_]+)"\s*:/gm)].map((m) => m[1]));
}

function p0_contract_agents() {
  for (const stage of C.STAGE_ORDER) {
    const spec = C.HANDOFF[stage];
    if (!spec) continue; // researcher has no handoff contract
    const docPath = path.join(ROOT, 'agents', `${stage}.md`);
    assert.ok(fs.existsSync(docPath), `contract declares stage "${stage}" but agents/${stage}.md does not exist`);
    const doc = fs.readFileSync(docPath, 'utf8');

    // Compare against the field names in the spec's handoff-payload block, not against the
    // whole document: `doc.includes('ts')` matched "tests" and let a contract field that no
    // agent was ever told to write pass for two phases (see P5's first real pi run).
    const declared = new Set([...spec.required, ...(spec.optional || [])]);
    const sentBySpec = specPayloadFields(stage);
    assert.ok(sentBySpec, `agents/${stage}.md has no "## handoff-payload" JSON block to check the contract against`);

    const invented = [...declared].filter((f) => !sentBySpec.has(f));
    assert.deepEqual(
      invented,
      [],
      `agents/${stage}.md never puts field(s) the contract requires in its payload: ${invented.join(', ')} — either the spec changed or the contract invented a field`
    );

    const unexpected = [...sentBySpec].filter(
      (f) => !declared.has(f) && !(spec.ignored || []).includes(f)
    );
    assert.deepEqual(
      unexpected,
      [],
      `agents/${stage}.md sends field(s) the contract knows nothing about: ${unexpected.join(', ')} — declare them (in required/optional, or in "ignored" if nothing reads them)`
    );

    // Contract metadata must point at real payload keys, or "ignored" becomes a place to hide
    // a field the spec stopped writing.
    const staleMeta = [...(spec.ignored || []), ...(spec.nullable || [])].filter((f) => !sentBySpec.has(f));
    assert.deepEqual(
      staleMeta,
      [],
      `HANDOFF[${stage}] carries ignored/nullable entries no longer in agents/${stage}.md's payload: ${staleMeta.join(', ')}`
    );

    const sections = Object.values(C.SECTIONS[stage] || {});
    const missingSections = sections.filter((s) => !new RegExp(`^\\s*#+\\s*${s.replace(/\s+/g, '\\s+')}`, 'im').test(doc));
    assert.deepEqual(
      missingSections,
      [],
      `agents/${stage}.md has no heading for contract section(s): ${missingSections.join(', ')}`
    );
  }
}

// ---- AC-P0-5 --------------------------------------------------------------

// Tokens render.mjs is allowed to receive. Anything else in a template is a new
// token the driver never supplies, so it survives into the prompt as literal text.
const RUNTIME_TOKENS = new Set(['run_dir', 'ts', 'args', 'escalate_reason', 'correction', 'clarification', 'instruction']);

function p0_contract_templates() {
  const knownArtifacts = new Set([
    ...Object.values(C.ARTIFACTS).flat(),
    ...Object.values(C.RUN_FILES),
    ...Object.values(C.HANDOFF_FILE),
  ]);

  for (const [key, name] of Object.entries(C.TEMPLATES)) {
    const text = loadTemplate(name);

    // Bootstrap placeholders ({docs-dir}, {workflow-dir}) are hyphenated and owned by
    // the install step; only snake_case tokens are the driver's to fill.
    const tokens = new Set([...text.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]));
    const unknown = [...tokens].filter((t) => !RUNTIME_TOKENS.has(t));
    assert.deepEqual(unknown, [], `${name}: token(s) ${unknown.join(', ')} are not in the shared var list (R-P0-4) — the driver will never fill them`);

    const vars = Object.fromEntries([...tokens].map((t) => [t, `<${t}>`]));
    const rendered = renderTemplate(text, vars);
    const leftover = rendered.match(/\{([a-z_]+)\}/g) || [];
    assert.deepEqual(leftover, [], `${name}: rendered with leftover token(s) ${leftover.join(', ')}`);

    const mdRefs = [...new Set([...text.matchAll(/\b([a-z][a-z0-9-]*\.md)\b/g)].map((m) => m[1]))];
    const unknownArtifacts = mdRefs.filter((f) => !knownArtifacts.has(f));
    assert.deepEqual(unknownArtifacts, [], `${name}: references ${unknownArtifacts.join(', ')} which no stage produces per contract ARTIFACTS`);

    assert.match(
      text,
      /handoff|front-matter|```json/i,
      `${name}: must instruct the agent to write its handoff log (SC-handoff-1)`
    );
    assert.ok(key, 'template key must be non-empty');
  }
}

// ---- AC-P0-6 --------------------------------------------------------------

function p0_suite_discovery() {
  // Node's test runner discovers `<name>.test.mjs`. The legacy suite was named
  // `test_forge-driver.mjs` and was invisible to discovery until P0.
  const dir = path.join(ROOT, 'tests', 'scripts');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs'));
  const legacyUndiscoverable = files.filter((f) => /^test[-_].*\.mjs$/.test(f));
  assert.deepEqual(legacyUndiscoverable, [], `files named test_* are not discovered by node --test: ${legacyUndiscoverable.join(', ')}`);

  for (const required of ['forge-driver.test.mjs', 'contract.test.mjs']) {
    assert.ok(fs.existsSync(path.join(dir, required)), `missing ${required}`);
  }

  // Run the legacy suite as a single file. Spawning the whole directory from inside
  // a test would make every suite re-enter itself.
  //
  // NODE_TEST_CONTEXT must be removed, not blanked: the runner reads its mere
  // presence as "I am a nested child" and swallows the TAP summary this check reads.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync('node', ['--test', path.join(dir, 'forge-driver.test.mjs')], { cwd: ROOT, encoding: 'utf8', env });
  const failed = out.match(/^# fail (\d+)$/m);
  assert.ok(failed, 'legacy suite produced no summary line');
  assert.equal(failed[1], '0', 'legacy suite has failures');
}

// ---- AC-P0-7 --------------------------------------------------------------

function p0_autopilot_marked_dead() {
  assert.ok(!fs.existsSync(path.join(ROOT, 'agents', 'dispatcher.md')), 'agents/dispatcher.md must not exist (routing is the driver\'s)');
  const autopilot = path.join(ROOT, 'commands', 'forge-autopilot.md');
  if (!fs.existsSync(autopilot)) return; // retired outright; nothing left to mark
  const head = fs.readFileSync(autopilot, 'utf8').split('\n').slice(0, 12).join('\n');
  assert.match(head, /deprecat/i, 'commands/forge-autopilot.md must open with a deprecation header (R-P0-8)');
  assert.match(head, /P4/, 'the deprecation header must name P4 as the phase that restores unattended mode');
}

// ---- AC-P0-8 --------------------------------------------------------------

function p0_bootstrap_modules_documented() {
  const doc = fs.readFileSync(path.join(ROOT, 'bootstrap.md'), 'utf8');
  assert.match(doc, /scripts\/forge\//, 'bootstrap.md must document the scripts/forge/ module directory');
  assert.match(doc, /scripts\/forge\.json/, 'bootstrap.md must account for scripts/forge.json');
  assert.match(doc, /cp -R .*scripts\/forge/, 'bootstrap.md must give a copy step that installs the module directory');
  assert.match(doc, /\{driver-script\}/, '{driver-script} stays as the entry path');
}

const SCENARIOS_TO_RUN = {
  p0_agents_match_master,
  p0_parity_golden_run,
  p0_contract_single_source,
  p0_contract_agents,
  p0_contract_templates,
  p0_suite_discovery,
  p0_autopilot_marked_dead,
  p0_bootstrap_modules_documented,
};

for (const [id, fn] of Object.entries(SCENARIOS_TO_RUN)) {
  test(id, fn);
}
