// acceptance/phase-5.test.mjs — AC-P5-1..9 (docs/todo/phases/phase-5-hosts-hygiene.md)
//
// P5 claims two things: the machine is host-neutral, and the documents describe the machine
// that shipped. Neither is testable by driving stages — they are tested here by reading the
// surfaces against `contract.mjs`, and by holding up one real run on a host that is not Claude
// Code. A test in this file that could be satisfied by deleting the thing it checks is a bug in
// the test: P5's own hazard note says so.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ACTIONS,
  CALLABLE_VERBS,
  DOCTOR_CHECKS,
  RUN_FILES,
  STAGES,
  STATE_VERSION,
  TEMPLATE_PLACEHOLDERS,
} from '../../../scripts/forge/contract.mjs';
import { runScenario } from '../fake-host.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const EXECUTORS = {
  claude: path.join(REPO, 'scripts/prompts/executors/claude.md'),
  pi: path.join(REPO, 'scripts/prompts/executors/pi.md'),
};

const read = (...parts) => fs.readFileSync(path.join(REPO, ...parts), 'utf8');
const tracked = () => {
  const res = spawnSync('git', ['ls-files'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ls-files failed: ${res.stderr}`);
  return res.stdout.split('\n').filter(Boolean);
};

/** The one example run committed under `examples/workflow/`. */
function examples() {
  const base = path.join(REPO, 'examples/workflow');
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base).filter((name) => name.startsWith('run-'));
}
const exampleDir = () => examples().map((name) => path.join(REPO, 'examples/workflow', name));

// ---- AC-P5-1 ---------------------------------------------------------------

/**
 * Two hosts, one protocol. The templates are allowed to differ where the hosts genuinely
 * differ (Task vs subagent, Skill tool vs reading a file); they are not allowed to differ
 * about what the driver says. Everything compared here comes out of `contract.mjs`, so adding
 * an action or a verb and documenting it for one host only fails this test rather than
 * surprising a user at the gate.
 */
function p5_executor_parity() {
  const docs = {};
  for (const [host, file] of Object.entries(EXECUTORS)) {
    assert.ok(fs.existsSync(file), `${host} executor template is missing: ${file}`);
    docs[host] = fs.readFileSync(file, 'utf8');
  }

  for (const verb of CALLABLE_VERBS) {
    for (const [host, text] of Object.entries(docs)) {
      assert.match(text, new RegExp(`\\{driver-script\\}\\s+${verb}\\b`), `${host} must document how to call \`${verb}\``);
    }
  }

  for (const action of Object.values(ACTIONS)) {
    for (const [host, text] of Object.entries(docs)) {
      assert.match(text, new RegExp('`' + action + '`'), `${host} must document the \`${action}\` action shape`);
    }
  }

  // The mechanics that were wrong often enough to be worth pinning: answers go in on stdin
  // with a quoted delimiter, the run is named on every call, the gate artifact is read before
  // the question is asked, and the agent prompt is passed through untouched.
  const mechanics = [
    [/<<'FORGE_ANSWER'/, 'an answer goes to stdin behind a quoted delimiter'],
    [/--run\b/, 'every call names the run directory'],
    [/present_first\.path/, 'the gate artifact is read before the question is asked'],
    [/verbatim/, 'the task prompt is passed to the agent unchanged'],
    [/exit[s]?\s+(non-zero|1)|exit status/, 'the exit-code rule is stated'],
  ];
  for (const [pattern, claim] of mechanics) {
    for (const [host, text] of Object.entries(docs)) {
      assert.match(text, pattern, `${host} must state that ${claim}`);
    }
  }

  // And the two things that differ per host must actually be per host, or one template was
  // copied and the other is fiction.
  assert.match(docs.pi, /agentScope/, 'the pi template must give pi its dispatch scope');
  assert.match(docs.claude, /Task\(/, 'the claude template must give Claude its subagent call');
}

// ---- AC-P5-2 ---------------------------------------------------------------

/**
 * The example is the evidence, so the test reads the example rather than re-creating it.
 * What it checks is that the committed run is a run of this contract: every action it recorded
 * is an action the contract defines, the stages are the contract's stages, and the run closed.
 */
function p5_pi_smoke_evidence() {
  const dirs = exampleDir();
  assert.equal(dirs.length, 1, 'P5 owes exactly one committed example run');
  const dir = dirs[0];

  const transcript = path.join(dir, 'host-transcript.jsonl');
  assert.ok(fs.existsSync(transcript), 'the example must carry the driver transcript');

  const actions = new Set(Object.values(ACTIONS));
  const seen = new Set();
  const lines = fs.readFileSync(transcript, 'utf8').trim().split('\n');
  for (const line of lines) {
    const entry = JSON.parse(line);
    const action = entry.action?.action;
    assert.ok(actions.has(action), `the transcript contains an action the contract does not define: ${action}`);
    seen.add(action);
    if (entry.action?.agent) assert.ok(Object.values(STAGES).includes(entry.action.agent), `unknown stage in the transcript: ${entry.action.agent}`);
  }
  assert.equal(JSON.parse(lines.at(-1)).action?.action, ACTIONS.DONE, 'the example run must end at done');
  assert.ok(seen.has(ACTIONS.INVOKE_AGENT), 'the transcript contains no dispatch at all');

  // The host it ran on is recorded, because "host-neutral" without a named host is a slogan.
  const notes = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  assert.match(notes, /\bpi\b/i, 'the example must say which host ran it');
  assert.match(notes, /executors\/pi\.md/, 'the example must name the executor template it followed');

  // The stages the run went through are the pipeline, not a subset of it.
  for (const stage of [STAGES.PLANNER, STAGES.CODER, STAGES.QA_REVIEWER, STAGES.TEST_WRITER, STAGES.DOCS_WRITER]) {
    assert.ok(fs.existsSync(path.join(dir, `${stage}.md`)), `the example is missing the ${stage} handoff`);
  }
  assert.ok(fs.existsSync(path.join(dir, RUN_FILES.PLAN)), 'the example is missing plan.md');
  assert.ok(fs.existsSync(path.join(dir, RUN_FILES.EVENTS)), 'the example is missing its event trail');

  // This run was unattended, so gates never reached the host as `ask_user` — the policy answered
  // them. They are still evidence: the trail records each decision and who made it.
  const trail = fs.readFileSync(path.join(dir, RUN_FILES.EVENTS), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const gates = trail.filter((event) => event.gate);
  assert.ok(gates.length > 0, 'the example records no gate decisions at all');
  assert.ok(gates.every((event) => event.policy && event.interpretation), 'every auto decision in the trail must say which policy made it and why');
}

// ---- AC-P5-3 ---------------------------------------------------------------

/**
 * Documents that describe verbs, flags or placeholders the code does not have are worse than
 * no documents: a user follows them once and stops trusting the rest. Every command in the
 * three user-facing files is checked against what the entry point actually parses.
 */
function p5_docs_commands_exist() {
  const entry = read('scripts/forge-driver.mjs') + read('scripts/forge/run.mjs');
  const flags = new Set([
    ...[...entry.matchAll(/flags\.([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)),
    ...[...entry.matchAll(/flags\['([a-z-]+)'\]/g)].map((m) => m[1]),
  ]);

  // Placeholders are declared once, in bootstrap.md: install-time names as their own heading, and
  // driver-time names in its tables. TEMPLATE_PLACEHOLDERS is the driver's side of the same list.
  // A brace outside both is text a reader will copy literally and nothing will ever fill.
  const bootstrap = read('bootstrap.md');
  const declared = new Set([
    ...[...bootstrap.matchAll(/^#{2,4}\s+`\{([a-z0-9-]+)\}`/gm)].map((m) => m[1]),
    // A table row may declare several tokens in one cell (`{filename}` / `{file}`), so take every
    // token on the row rather than only the first.
    ...[...bootstrap.matchAll(/^\|.*$/gm)]
      .flatMap((row) => [...row[0].matchAll(/\{([a-z0-9-]+)\}/g)].map((m) => m[1])),
  ]);
  const known = new Set([...TEMPLATE_PLACEHOLDERS, ...declared]);

  const docs = {
    'README.md': read('README.md'),
    'commands/forge.md': read('commands/forge.md'),
    'bootstrap.md': bootstrap,
  };

  for (const [name, text] of Object.entries(docs)) {
    // Only invocations, which is `node <path-to-driver> <verb>`. A copy command listing
    // `forge-driver.mjs <target>/scripts/prompts` is not a verb, and neither is a tree diagram.
    for (const match of text.matchAll(/\bnode\s+[^\s`]*\{?\{?driver-script\}?\}?[^\s`]*\s+([a-z][a-z-]*)|\bnode\s+[^\s`]*forge-driver\.mjs\s+([a-z][a-z-]*)/g)) {
      const verb = match[1] || match[2];
      assert.ok(CALLABLE_VERBS.includes(verb), `${name} documents a verb the CLI does not accept: ${verb}`);
    }
    for (const line of text.split('\n')) {
      // Only flags on a driver command line, since a guard description legitimately mentions
      // `git reset --hard` and a prose em-dash is not a flag either.
      const at = line.search(/\{driver-script\}|forge-driver\.mjs/);
      if (at < 0) continue;
      for (const match of line.slice(at).matchAll(/--([a-z][a-z0-9-]+)/g)) {
        assert.ok(flags.has(match[1]), `${name} documents a flag the driver never reads: --${match[1]}`);
      }
    }
    for (const match of text.matchAll(/\{([a-z][a-z0-9_-]*)\}/g)) {
      assert.ok(known.has(match[1]), `${name} uses a placeholder nothing fills: {${match[1]}}`);
    }
  }

  // The reverse direction, cheaply: a callable verb documented nowhere is a verb that does
  // not exist for the people using the tool.
  const documented = docs['README.md'] + docs['commands/forge.md'] + docs['bootstrap.md'];
  for (const verb of CALLABLE_VERBS) {
    assert.ok(new RegExp(`\\b${verb}\\b`).test(documented), `${verb} is callable but documented in none of README.md, commands/forge.md, bootstrap.md`);
  }
}

// ---- AC-P5-4 ---------------------------------------------------------------

/**
 * Names the pipeline retired must not survive in anything a user or an agent is asked to
 * follow. History is exempt, and deliberately: `docs/changelog/`, `docs/todo/`, `docs/lessons/`
 * and committed run records are append-only, and rewriting a record of a decision to satisfy a
 * word list replaces a stale word with a lie. Two test files are exempt for the same reason —
 * their job is to name the dead things so they stay dead.
 */
function p5_no_dead_references() {
  const DEAD = ['dispatcher', 'grill-me', 'forge-autopilot', 'gate.sh', '{changelog-dir}'];
  const APPEND_ONLY = [/^CHANGELOG\.md$/, /^docs\/changelog\//, /^docs\/todo\//, /^docs\/lessons\//, /^docs\/workflow\//];
  // Files whose job is to name the dead in order to keep it dead. Without this exemption the
  // hygiene test would delete the very assertions that stop the names coming back.
  const NAMES_THE_DEAD = [
    /^tests\/scripts\/acceptance\/phase-0\.test\.mjs$/,
    /^tests\/scripts\/acceptance\/phase-4\.test\.mjs$/,
    /^tests\/scripts\/acceptance\/phase-5\.test\.mjs$/,
    /^tests\/scripts\/forge-driver\.test\.mjs$/,
  ];
  // Narration about a rename is not a reference to a retired component: this file cites the old
  // name as evidence for why identity must be content-hashed. Nothing routes through it.
  const NARRATION = [/^skills\/curate-learnings\/references\/LEDGER-FORMAT\.md$/];

  const files = tracked().filter((file) => ![...APPEND_ONLY, ...NAMES_THE_DEAD, ...NARRATION].some((re) => re.test(file)));
  const offenders = [];
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(path.join(REPO, file), 'utf8');
    } catch {
      continue; // tracked but unreadable (deleted in the index, symlink into a host dir): not a document
    }
    for (const dead of DEAD) {
      if (text.toLowerCase().includes(dead)) offenders.push(`${file}: ${dead}`);
    }
  }
  assert.deepEqual(offenders, [], `retired names are still being shipped:\n${offenders.join('\n')}`);

  // The exemption has to cost something: without a history that still names the old machine,
  // a reader cannot tell what the rewrite replaced.
  const history = tracked().filter((file) => APPEND_ONLY.some((re) => re.test(file)));
  let named = 0;
  for (const file of history) {
    try {
      if (fs.readFileSync(path.join(REPO, file), 'utf8').toLowerCase().includes('dispatcher')) named += 1;
    } catch { /* unreadable history is not a live surface */ }
  }
  assert.ok(named > 0, 'history must still record what the pipeline used to be called');
}

// ---- AC-P5-5 ---------------------------------------------------------------

/**
 * The picture in the README is generated, so it is only true if it regenerates to the bytes on
 * disk and if the boxes agree with the contract's stages. Both halves are asserted: a diagram
 * that regenerates differently every run proves nothing, and a diagram that regenerates
 * perfectly can still be drawing the take-1 orchestrator.
 */
function p5_diagram_matches_contract() {
  const files = tracked();
  assert.ok(files.includes('assets/pipeline.py'), 'the diagram generator must be tracked — an untracked generator makes the committed SVGs unregenerable');

  const svgs = files.filter((file) => file.startsWith('assets/') && file.endsWith('.svg'));
  assert.ok(svgs.length >= 2, 'both the light and dark diagram must be committed');

  const before = new Map(svgs.map((file) => [file, fs.readFileSync(path.join(REPO, file))]));
  let stale = [];
  try {
    const render = spawnSync('python3', ['assets/pipeline.py'], { cwd: REPO, encoding: 'utf8' });
    assert.equal(render.status, 0, `the generator failed: ${render.stderr}`);
    for (const file of svgs) {
      const now = fs.readFileSync(path.join(REPO, file));
      if (!now.equals(before.get(file))) stale.push(file);
    }
  } finally {
    // The test compares; it does not leave the tree rewritten. Regeneration is a human call.
    for (const [file, bytes] of before) fs.writeFileSync(path.join(REPO, file), bytes);
  }
  assert.deepEqual(stale, [], `${stale.join(', ')} differ from a fresh render of assets/pipeline.py — regenerate them, do not hand-edit SVG`);

  for (const file of svgs) {
    const text = before.get(file).toString();
    assert.ok(!/dispatcher/i.test(text), `${file} still draws the retired orchestrator`);
    for (const stage of Object.values(STAGES)) {
      assert.ok(text.includes(stage), `${file} does not draw the ${stage} stage`);
    }
    assert.ok(/done/.test(text), `${file} does not show the run ending`);
  }

  // The SVG check above proves the picture contains the stage names. It does not prove the
  // generator still agrees with the contract: `pipeline.py` hand-authors its stage table and
  // never imports `contract.mjs`, so a renamed stage would keep regenerating a green diagram.
  // Compare the table itself — same names, same order, nothing extra drawn.
  const source = fs.readFileSync(path.join(REPO, 'assets/pipeline.py'), 'utf8');
  const drawn = source
    .split('\n')
    .filter((line) => /^\s*\(\s*"[a-z0-9]+",\s*"agent",/.test(line))
    .map((line) => line.split('"')[5]);
  assert.deepEqual(
    drawn,
    Object.values(STAGES),
    `assets/pipeline.py draws ${JSON.stringify(drawn)} but contract.mjs defines ${JSON.stringify(Object.values(STAGES))} — the diagram is drift, fix the table and re-render`,
  );
}

// ---- AC-P5-6 ---------------------------------------------------------------

/**
 * "We keep the documents" has to mean the machine cannot make a mess of them. An ideal run is
 * started inside this repository, and afterwards git must see nothing new under docs/. What ships
 * is the material a reader follows — guides, the workflow template, `assets/`; everything a run or a
 * development cycle generates is ignored by stance, not by accident.
 */
function p5_tracked_hygiene() {
  const before = spawnSync('git', ['status', '--porcelain', 'docs/'], { cwd: REPO, encoding: 'utf8' }).stdout;
  const run = runScenario([{ handoff: 'planner', payload: { status: 'done', certainty: 'sure', log_path: 'planner.md' } }], { cwd: REPO });
  try {
    assert.ok(run.runDir, 'the run should have started inside the repository');
    assert.ok(run.runDir.startsWith(path.join(REPO, 'docs', 'workflow')), `expected the run under docs/workflow, got ${run.runDir}`);
    const after = spawnSync('git', ['status', '--porcelain', 'docs/'], { cwd: REPO, encoding: 'utf8' }).stdout;
    assert.equal(after, before, 'a pipeline run left untracked files under docs/');
  } finally {
    if (run.runDir) fs.rmSync(run.runDir, { recursive: true, force: true });
  }

  // The nightly queue's README and template are documentation a reader follows, not queue state,
  // and the harness needs them: preflight refuses to run where `docs/nightly/` does not exist, so
  // a fresh clone that ignored the whole directory could not run a nightly at all.
  for (const needed of [
    'docs/pi-agentic-pipeline-guide.md', 'docs/workflow-template.md', 'assets/pipeline.py',
    'docs/nightly/README.md', 'docs/nightly/_TEMPLATE.md',
  ]) {
    assert.ok(tracked().includes(needed), `${needed} must be tracked`);
  }

  // The release stance: what a reader follows is versioned, what developing the forge generates is
  // not. Run directories, nightly logs, per-change entries, lessons and the planning inbox stay on
  // disk and out of git, so the guard checks the stance instead of checking that they shipped.
  for (const dev of ['docs/todo', 'docs/changelog', 'docs/changes', 'docs/lessons', 'docs/workflow', 'docs/nightly']) {
    const ignored = spawnSync('git', ['check-ignore', '-q', `${dev}/sample.md`], { cwd: REPO, encoding: 'utf8' });
    assert.equal(ignored.status, 0, `${dev}/ must be ignored: developing the forge is not documentation`);
  }

  // An index that misses a lesson is a lesson nobody reads. Measured on disk now that lessons are
  // not tracked: the rule protects the reader of the index, not the git object store.
  const lessonsDir = path.join(REPO, 'docs', 'lessons');
  const indexFile = path.join(lessonsDir, 'lessons.md');
  if (!fs.existsSync(indexFile)) {
    assert.ok(!fs.existsSync(lessonsDir) || fs.readdirSync(lessonsDir).length === 0,
      'lessons exist but the index that lists them does not');
    return;
  }
  const index = read('docs/lessons/lessons.md');
  const lessons = fs.readdirSync(lessonsDir).filter((f) => f.endsWith('.md') && f !== 'lessons.md');
  // Not `lessons.length > 0`: the record is not versioned, so a fresh clone legitimately has none.
  // The invariant is about the store a developer accumulates, not about the checkout.
  for (const lesson of lessons) {
    assert.ok(index.includes(lesson), `docs/lessons/${lesson} is not indexed in docs/lessons/lessons.md`);
  }
}

// ---- AC-P5-7 ---------------------------------------------------------------

/**
 * One example, not a directory of them: examples are maintained forever and read as normative.
 * It must be a complete run of the current state version, and it must contain nothing from the
 * project it happened to run in — an example that leaks a consumer path teaches the wrong thing
 * about privacy as well as about the pipeline.
 */
function p5_single_example() {
  const dirs = examples();
  assert.equal(dirs.length, 1, `expected exactly one example run, found: ${dirs.join(', ') || '(none)'}`);

  const dir = path.join(REPO, 'examples/workflow', dirs[0]);
  const files = fs.readdirSync(dir);
  for (const needed of [RUN_FILES.PLAN, RUN_FILES.EVENTS, RUN_FILES.STATE]) {
    assert.ok(files.includes(needed), `the example is missing ${needed}`);
  }

  const state = JSON.parse(fs.readFileSync(path.join(dir, RUN_FILES.STATE), 'utf8'));
  assert.equal(state.version, STATE_VERSION, `the example was produced by an older state format (${state.version}) — replace it rather than translate it`);
  assert.equal(state.completed, true, 'the committed example must be a finished run');

  const LEAKS = ['/home/', '/tmp/', '/Users/', 'C:\\', 'widgetizer', 'llama-swap'];
  const found = [];
  for (const name of files) {
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const leak of LEAKS) {
      if (text.includes(leak)) found.push(`${name}: ${leak}`);
    }
  }
  assert.deepEqual(found, [], `the example carries machine-specific content:\n${found.join('\n')}`);
}

// ---- AC-P5-8 ---------------------------------------------------------------

/**
 * A skill reference is a promise that a file exists at a fixed path, at a fixed case, and that
 * installing the pipeline copies it. All three are checked, because this exact chain broke once
 * (`skill.md` vs `SKILL.md`) and failed silently — the agent just wrote something else.
 */
function p5_skills_discoverable() {
  const sources = [
    ...fs.readdirSync(path.join(REPO, 'scripts/prompts'), { recursive: true })
      .filter((name) => String(name).endsWith('.md'))
      .map((name) => path.join('scripts/prompts', String(name))),
    ...fs.readdirSync(path.join(REPO, 'commands'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => path.join('commands', name)),
  ];

  const referenced = new Set();
  for (const file of sources) {
    const text = read(file);
    for (const m of text.matchAll(/skills\/([a-z0-9][a-z0-9-]*)\/(SKILL\.md|skill\.md)/g)) {
      assert.equal(m[2], 'SKILL.md', `${file} references skills/${m[1]}/${m[2]} — the file is skills/${m[1]}/SKILL.md`);
      referenced.add(m[1]);
    }
    for (const m of text.matchAll(/`([a-z][a-z0-9-]+)`\s+skill/g)) referenced.add(m[1]);
  }

  assert.ok(referenced.size >= 1, 'expected the shipped prompts to reference at least one skill');

  const shipped = fs.readdirSync(path.join(REPO, 'skills'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.ok(shipped.length >= 2, 'the skills directory looks empty or truncated');

  const bootstrap = read('bootstrap.md');
  for (const skill of new Set([...referenced, ...shipped])) {
    const at = `skills/${skill}/SKILL.md`;
    assert.ok(fs.existsSync(path.join(REPO, ...at.split('/'))), `${skill} is shipped or referenced but ${at} does not exist at that exact case`);
    assert.ok(tracked().includes(at), `${at} must be tracked`);
    assert.match(bootstrap, new RegExp(`skills/${skill}`), `bootstrap.md never installs ${at}`);
  }
}

// ---- AC-P5-9 ---------------------------------------------------------------

/**
 * The host checklist exists for a person who has never seen this install. If it drifts from what
 * `doctor` actually checks, the person follows a list that no longer describes reality — so both
 * sides are compared against `DOCTOR_CHECKS`, which is also what `doctor` reports.
 */
function p5_host_checklist_matches_doctor() {
  const command = read('commands/forge.md');
  const checks = Object.values(DOCTOR_CHECKS);
  assert.ok(checks.length >= 6, 'the doctor check list looks empty or truncated');

  for (const check of checks) {
    assert.match(command, new RegExp('`' + check + '`'), `commands/forge.md has no checklist item for the "${check}" check`);
  }

  const rows = command.split('\n').filter((line) => checks.some((check) => line.includes(`\`${check}\``)));
  assert.ok(rows.length >= checks.length, 'each doctor check needs its own checklist row — one row cannot carry nine checks');

  const res = spawnSync('node', ['scripts/forge-driver.mjs', 'doctor'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(res.status, 0, `doctor should pass on a healthy checkout: ${res.stdout}${res.stderr}`);
  const report = JSON.parse(res.stdout);
  const reported = report.checks.map((check) => check.name);
  assert.deepEqual([...reported].sort(), [...checks].sort(), 'doctor reports a different check set than the contract declares');
}

/**
 * [F-15] A metered night adds up. The nightly stops on a dollar total, and the total comes from
 * the host's own envelopes; a host that reports nothing must stay `null`, because a `0` in the
 * report reads as "free" to whoever sums a week of them.
 */
function p5_metered_cost_summed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-cost-'));
  const log = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, body);
    return file;
  };
  const run = (file) => {
    const res = spawnSync('python3', [path.join(REPO, 'scripts', 'nightly', 'cost.py'), file], {
      cwd: REPO,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `cost.py should read the log: ${res.stderr}`);
    return res.stdout.trim();
  };

  assert.equal(
    run(log('mixed.log', [
      '{"type":"system","subtype":"init"}',
      '{"result":"ok","total_cost_usd":0.25}',
      'agent prose, not json',
      '{"result":"ok","total_cost_usd":1.5}',
      '{"truncated and unterminated',
    ].join('\n'))),
    '1.7500',
    'each session envelope counts once',
  );
  assert.equal(run(log('silent.log', 'no envelopes here at all\n')), 'null', 'pi reports nothing: absence, not 0');
  assert.equal(run(log('empty.log', '')), 'null');
  fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * [F-6] The nightly drives a host, not a hard-coded CLI.
 *
 * `nightly-forge.sh` named `claude` and its flags inside the story loop, so the unattended
 * path could only be tested by waiting for a night on one machine — and a machine with the
 * wrong CLI logged out produced morning logs, not a failure at start. The host is now a
 * profile the script can be asked about, which is what makes an unattended run anywhere other
 * than Claude Code testable at all.
 */
function p5_nightly_host_profile() {
  const script = path.join(REPO, 'scripts', 'nightly', 'nightly-forge.sh');
  const printHost = (env = {}) => {
    const res = spawnSync('bash', [script, '--print-host'], {
      cwd: REPO,
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
    assert.equal(res.status, 0, `--print-host must answer, even with no story queue: ${res.stderr}`);
    return Object.fromEntries(
      res.stdout.trim().split('\n').map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at), line.slice(at + 1)];
      }),
    );
  };

  const claude = printHost();
  assert.equal(claude.FORGE_HOST, 'claude', 'the default stays claude: an existing timer unit needs no edit');
  assert.match(claude.FORGE_HOST_ARGV, /-p\b/);
  assert.match(claude.FORGE_HOST_ARGV, /--permission-mode dontAsk/, 'unattended flags must come with the host');
  assert.match(claude.FORGE_HOST_ARGV, /--output-format json/);

  const pi = printHost({ FORGE_HOST: 'pi', FORGE_HOST_MODEL: 'provider/model' });
  assert.equal(pi.FORGE_HOST, 'pi');
  assert.match(pi.FORGE_HOST_ARGV, /--no-session/, 'a nightly must not leave a session file per stage');
  assert.match(pi.FORGE_HOST_ARGV, /--model provider\/model/);

  const wrapped = printHost({ FORGE_HOST: 'pi', FORGE_HOST_CMD: '/tmp/forge-host-wrap' });
  assert.equal(wrapped.FORGE_HOST_BIN, '/tmp/forge-host-wrap', 'FORGE_HOST_CMD overrides the binary, not the host');

  // A metered host: same unattended shape as the subscription path, plus a price and a model,
  // and the guard hook — an API key is a way to authenticate, not a licence to run unguarded.
  const metered = printHost({ FORGE_HOST: 'claude-api', FORGE_HOST_MODEL: 'claude-sonnet-4-5' });
  assert.match(metered.FORGE_HOST_ARGV, /--permission-mode dontAsk/, 'the API host runs unattended the same way');
  assert.match(metered.FORGE_HOST_ARGV, /nightly-settings\.json/, 'the tool-guard hook loads on every claude host');
  assert.match(metered.FORGE_HOST_ARGV, /--max-budget-usd \S+/, 'a metered session stops itself');
  assert.match(metered.FORGE_HOST_ARGV, /--model claude-sonnet-4-5/);

  // The credential: status reported, value never. A key printed by a diagnostic is a key that
  // ends up in a pipeline log, a pasted transcript, and then in a rotation at 03:00.
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-key-'));
  const keyFile = path.join(keyDir, 'anthropic-api-key');
  fs.writeFileSync(keyFile, 'sk-SENTINEL-never-echo-this\n', { mode: 0o600 });
  const withKey = printHost({ FORGE_HOST: 'claude-api', FORGE_API_KEY_FILE: keyFile });
  assert.match(withKey.FORGE_HOST_KEY, /\(present\)/);
  assert.ok(!withKey.FORGE_HOST_KEY.includes('SENTINEL') && !withKey.FORGE_HOST_ARGV.includes('SENTINEL'),
    '--print-host must report the key file, never its contents');

  const checkHost = (env) => spawnSync(
    'bash', [script, '--check-host'], { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...env } },
  );
  // /bin/true stands in for a CLI so the check is testable on a machine with neither installed.
  const okPi = checkHost({ FORGE_HOST: 'pi', FORGE_HOST_CMD: '/bin/true' });
  assert.equal(okPi.status, 0, `an unmetered host needs nothing but its binary: ${okPi.stdout}${okPi.stderr}`);
  const okMetered = checkHost({ FORGE_HOST: 'claude-api', FORGE_HOST_CMD: '/bin/true', FORGE_API_KEY_FILE: keyFile });
  assert.equal(okMetered.status, 0, `key present and 600 should pass: ${okMetered.stdout}`);
  const noKey = checkHost({ FORGE_HOST: 'claude-api', FORGE_HOST_CMD: '/bin/true', FORGE_API_KEY_FILE: path.join(keyDir, 'absent') });
  assert.notEqual(noKey.status, 0, 'a metered host with no credential must fail at start, not per story');
  assert.match(noKey.stdout + noKey.stderr, /anthropic-api-key|FORGE_API_KEY_FILE/);
  fs.chmodSync(keyFile, 0o644);
  const looseKey = checkHost({ FORGE_HOST: 'claude-api', FORGE_HOST_CMD: '/bin/true', FORGE_API_KEY_FILE: keyFile });
  assert.notEqual(looseKey.status, 0, 'a world-readable key is not a usable key');
  assert.match(looseKey.stdout + looseKey.stderr, /mode 644/);
  fs.rmSync(keyDir, { recursive: true, force: true });

  // What the CLI says about its own credential is the only evidence that counts, and a strange
  // answer must not be read as "logged out" — that would stop a working run on a stub, an older
  // CLI, or a CLI that prints a banner before the JSON.
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-authstub-'));
  const stub = (name, body) => {
    const file = path.join(stubDir, name);
    fs.writeFileSync(file, `#!/bin/sh
printf '%s' '${body}'
`, { mode: 0o755 });
    return file;
  };
  const loggedOut = checkHost({
    FORGE_HOST: 'claude',
    FORGE_HOST_CMD: stub('logged-out', '{"loggedIn": false, "authMethod": "none"}'),
  });
  assert.notEqual(loggedOut.status, 0, 'an expired login must stop the night at the start, not per story');
  assert.match(loggedOut.stdout + loggedOut.stderr, /not authenticated/);
  const oddAnswer = checkHost({ FORGE_HOST: 'claude', FORGE_HOST_CMD: stub('odd', 'not json at all') });
  assert.equal(oddAnswer.status, 0, `an unparsable answer is unknown, not logged out: ${oddAnswer.stdout}`);
  assert.match(oddAnswer.stdout + oddAnswer.stderr, /unknown/);
  fs.rmSync(stubDir, { recursive: true, force: true });

  const bogus = spawnSync('bash', [script, '--print-host'], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, FORGE_HOST: 'copilot' },
  });
  assert.notEqual(bogus.status, 0, 'a host with no flags written here must stop the run, not be guessed at');
  assert.match(bogus.stderr, /FORGE_HOST/);

  // The point of the seam: nowhere in the script — not the profile, not the loop — is an
  // agent CLI spelled out with its flags. The binary comes from HOST_BIN, so a second call
  // site cannot drift from the first, and no host is reachable except through a profile.
  const text = fs.readFileSync(script, 'utf8');
  const callSites = text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .filter((line) => /(^|\s)(claude|"\$CLAUDE_BIN"|\$\{CLAUDE_BIN[:-])\s+"?-p\b/.test(line));
  assert.deepEqual(callSites, [], `only the host profile may spell out a CLI invocation:\n${callSites.join('\n')}`);
  // The summariser in report.py drives the same CLI as the stories. If the nightly never
  // tells it which host ran, the report writes its own summary with Claude's flags on a night
  // that ran pi, and the two halves of one night disagree.
  assert.match(text, /--host "\$FORGE_HOST"/, 'the report is told which host ran');

  // And a branch must be able to test the orchestrator it carries. The story base was
  // hard-coded to master, so a nightly run on a feature branch checked mainline's pipeline out
  // while preflight checked the feature branch's files — a mismatch that reads as a broken
  // driver rather than as the wrong tree.
  assert.match(text, /"\$NIGHTLY_BASE"/, 'the story base comes from the environment, not a hard-coded branch');
}

const LANDED = {
  p5_executor_parity: ['AC-P5-1', p5_executor_parity],
  p5_pi_smoke_evidence: ['AC-P5-2', p5_pi_smoke_evidence],
  p5_docs_commands_exist: ['AC-P5-3', p5_docs_commands_exist],
  p5_no_dead_references: ['AC-P5-4', p5_no_dead_references],
  p5_diagram_matches_contract: ['AC-P5-5', p5_diagram_matches_contract],
  p5_tracked_hygiene: ['AC-P5-6', p5_tracked_hygiene],
  p5_single_example: ['AC-P5-7', p5_single_example],
  p5_skills_discoverable: ['AC-P5-8', p5_skills_discoverable],
  p5_host_checklist_matches_doctor: ['AC-P5-9', p5_host_checklist_matches_doctor],
  p5_nightly_host_profile: ['F-6', p5_nightly_host_profile],
  p5_metered_cost_summed: ['F-15', p5_metered_cost_summed],
};

for (const [name, [ac, fn]] of Object.entries(LANDED)) {
  test(`${name} [${ac}]`, fn);
}
