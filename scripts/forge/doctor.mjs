// doctor.mjs — checks the install, not the run.
//
// take 1 failed in ways that were never the pipeline's fault: a hook pointed at a file
// the repository did not contain, an import broken by a partial copy, a skill folder whose
// case differed from its own frontmatter. All of those reported as the same opaque
// behaviour a run later showed (F16), because nothing checked the ground before the run
// started walking on it.
//
// P4 puts the checks in one place with two callers:
//
//   `doctor`  — the host or a human runs it directly; prints every failure, exit 0/1
//   `start`   — runs the same checks and refuses to create a run directory when they fail
//
// One list, so the two can never disagree about what a healthy install is. Every check
// reports and never repairs: creating a missing directory is `start`'s job, and silently
// mkdir-ing during a diagnostic is how a broken install hides for another week.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIONS,
  DOCTOR_CHECKS,
  DOCTOR_STATUS,
  DRIVER_MODULES,
  NODE_FLOOR_MAJOR,
  STAGES,
  TEMPLATES,
  TEMPLATE_PLACEHOLDERS,
} from './contract.mjs';
import { CONFIG_FILE, CONFIG_KEYS, CONFIG_SOURCE, installRoot } from './config.mjs';

/** A bootstrap-time placeholder (`{docs-dir}`), substituted at install, never by the driver. */
const BOOTSTRAP_TOKEN = /\{[a-z0-9]+(?:-[a-z0-9]+)+\}/g;
/** A driver placeholder (`{run_dir}`), which only the driver's own variable list can fill. */
const DRIVER_TOKEN = /\{([a-z0-9_]+)\}/g;

function check(name, ok, detail) {
  return { name, ok: Boolean(ok), detail: ok ? detail : detail || 'failed' };
}

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/**
 * The nearest existing ancestor of `dir`, for "could `start` create this?" when it does
 * not exist yet. A missing workflow directory is normal on a fresh install; a missing or
 * read-only parent is not.
 */
function existingAncestor(dir) {
  let current = dir;
  for (let depth = 0; depth < 12; depth += 1) {
    if (exists(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function writable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function driverDir() {
  // The module directory, from this file's own URL: cwd is the project under work, which
  // is a different place whenever a run is started with --root or from another directory.
  return path.dirname(fileURLToPath(import.meta.url));
}

/** Every module the driver imports at run time must be on disk. */
function checkModules() {
  const dir = driverDir();
  const missing = DRIVER_MODULES.filter((name) => !exists(path.join(dir, `${name}.mjs`)));
  return check(
    DOCTOR_CHECKS.MODULES,
    missing.length === 0,
    missing.length
      ? `missing module(s) in ${dir}: ${missing.join(', ')} — the install is a partial copy`
      : `${DRIVER_MODULES.length} modules present`,
  );
}

/** Every template must exist, and must not contain a token the driver cannot fill. */
function checkTemplates(promptsDir) {
  const missing = [];
  const stray = [];
  for (const name of new Set(Object.values(TEMPLATES))) {
    const file = path.join(promptsDir, name);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      missing.push(name);
      continue;
    }
    const tokens = [...text.matchAll(DRIVER_TOKEN)].map((m) => m[1]);
    const unfilled = [...new Set(tokens)].filter((token) => !TEMPLATE_PLACEHOLDERS.includes(token));
    if (unfilled.length) stray.push(`${name}: {${unfilled.join('}, {')}}`);
  }
  if (missing.length) {
    return check(
      DOCTOR_CHECKS.TEMPLATES,
      false,
      `prompt template(s) missing from ${promptsDir}: ${missing.join(', ')}`,
    );
  }
  if (stray.length) {
    return check(
      DOCTOR_CHECKS.TEMPLATES,
      false,
      `template token(s) the driver never fills would reach the agent literally — ${stray.join('; ')}`,
    );
  }
  return check(DOCTOR_CHECKS.TEMPLATES, true, `${new Set(Object.values(TEMPLATES)).size} templates render clean from ${promptsDir}`);
}

/** Every agent the driver can dispatch must be defined in the install. */
function checkAgents(agentsDir) {
  const missing = [...new Set(Object.values(STAGES))]
    .map((stage) => `${stage}.md`)
    .filter((file) => !exists(path.join(agentsDir, file)));
  return check(
    DOCTOR_CHECKS.AGENTS,
    missing.length === 0,
    missing.length
      ? `agent definition(s) missing from ${agentsDir}: ${missing.join(', ')}`
      : `${new Set(Object.values(STAGES)).size} agent definitions present`,
  );
}

/**
 * Skills are directories the host discovers by name, and the file inside is `SKILL.md`
 * with that exact spelling. A tree that copied `skill.md`, or a skill folder copied with
 * different case than its frontmatter name, is invisible to the host and looks like the
 * agent ignored an instruction.
 */
function checkSkills(skillsDir) {
  if (!exists(skillsDir)) {
    return check(DOCTOR_CHECKS.SKILLS, false, `no skills directory at ${skillsDir}`);
  }
  const problems = [];
  let count = 0;
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    count += 1;
    const files = fs.readdirSync(path.join(skillsDir, entry.name));
    if (!files.includes('SKILL.md')) {
      const wrongCase = files.find((f) => f.toLowerCase() === 'skill.md');
      problems.push(
        wrongCase
          ? `skills/${entry.name}/${wrongCase} must be spelled SKILL.md — the host will not discover it`
          : `skills/${entry.name} has no SKILL.md`,
      );
    }
  }
  return check(
    DOCTOR_CHECKS.SKILLS,
    problems.length === 0,
    problems.length ? problems.join('; ') : `${count} skill(s) discoverable under ${skillsDir}`,
  );
}

function checkWorkflowDir(workflowDir) {
  if (exists(workflowDir)) {
    return check(
      DOCTOR_CHECKS.WORKFLOW_DIR,
      writable(workflowDir),
      writable(workflowDir)
        ? `${workflowDir} is writable`
        : `${workflowDir} exists but is not writable`,
    );
  }
  const ancestor = existingAncestor(workflowDir);
  return check(
    DOCTOR_CHECKS.WORKFLOW_DIR,
    ancestor !== null && writable(ancestor),
    ancestor === null
      ? `neither ${workflowDir} nor any parent of it exists`
      : `${workflowDir} does not exist yet and will be created under ${ancestor}` +
        (writable(ancestor) ? '' : `, which is not writable`),
  );
}

/**
 * Can a handoff actually be written? The directory being writable is necessary but not
 * sufficient (an existing run directory can be read-only), so this writes and removes a
 * probe file rather than asking.
 */
function checkArtifactPath(workflowDir) {
  const probe = path.join(workflowDir, '.forge-write-test');
  if (!exists(workflowDir)) {
    const ancestor = existingAncestor(workflowDir);
    const ok = ancestor !== null && writable(ancestor);
    return check(
      DOCTOR_CHECKS.ARTIFACT_PATH,
      ok,
      ok ? `${workflowDir} can be created and written` : `cannot write near ${workflowDir}`,
    );
  }
  try {
    fs.writeFileSync(probe, 'probe', 'utf8');
    fs.unlinkSync(probe);
    return check(DOCTOR_CHECKS.ARTIFACT_PATH, true, `artifacts can be written to ${workflowDir}`);
  } catch (err) {
    return check(DOCTOR_CHECKS.ARTIFACT_PATH, false, `cannot write into ${workflowDir}: ${err.message}`);
  }
}

function checkNode() {
  const major = Number(process.versions.node.split('.')[0]);
  return check(
    DOCTOR_CHECKS.NODE,
    major >= NODE_FLOOR_MAJOR,
    major >= NODE_FLOOR_MAJOR
      ? `node ${process.versions.node} (floor ${NODE_FLOOR_MAJOR})`
      : `node ${process.versions.node} is older than the documented floor of ${NODE_FLOOR_MAJOR} — ` +
        'the driver uses `node --test` globs and ESM module resolution',
  );
}

/**
 * The PreToolUse guard.
 *
 * This is the F16 case the verb exists for: the sample settings file the nightly harness used to
 * ship (`scripts/nightly/nightly-settings.json`, now deleted with the harness) named a hook file the
 * repository never contained, which the host reported as "hook not found" and the night ran
 * unguarded. An uninstalled guard fails silently as no guard, so it is a check with a name rather
 * than a line in a config file somebody hopes is read. Note which half the host tolerates: a missing
 * `--settings` file is a hard error, but a settings file naming a missing hook is only a log line.
 * That is why the harness's preflight reads the guard path back out of the settings it renders.
 */
function checkHook() {
  const file = path.join(installRoot(), 'hooks', 'tool_guard.py');
  const present = exists(file);
  return check(
    DOCTOR_CHECKS.HOOK,
    present,
    present
      ? `${file} is present`
      : `no guard at ${file} — an unattended run would execute anything the model asks for`,
  );
}

function checkConfig(config) {
  const described = Object.entries(config.values)
    .map(([key, value]) => `${key}=${value} (${config.sources[key]})`)
    .join(', ');
  return check(DOCTOR_CHECKS.CONFIG, true, described);
}

/**
 * Run every install check against a resolved config.
 *
 * @param {object} config result of `resolveConfig`
 * @returns {{action: string, status: string, checks: object[], failures: string[]}}
 */
export function runChecks(config) {
  const checks = [
    checkConfig(config),
    checkNode(),
    checkModules(),
    checkTemplates(config.values.promptsDir),
    checkAgents(config.values.agentsDir),
    checkSkills(config.values.skillsDir),
    checkWorkflowDir(config.values.workflowDir),
    checkArtifactPath(config.values.workflowDir),
    checkHook(),
  ];
  const failures = checks.filter((c) => !c.ok).map((c) => c.detail);
  return {
    action: ACTIONS.DOCTOR,
    status: failures.length ? DOCTOR_STATUS.FAIL : DOCTOR_STATUS.OK,
    checks,
    failures,
  };
}

/**
 * `start` calls this before it creates anything. Returns the failure text, or null when
 * the install is healthy — the caller decides how to report it, because `start` must
 * report through an `error` action while `doctor` reports through its own.
 */
export function installProblems(config) {
  let report;
  try {
    report = runChecks(config);
  } catch (err) {
    // A check that throws is still an unhealthy install, and the run must not start.
    return [`install check raised ${err.name}: ${err.message}`];
  }
  return report.status === DOCTOR_STATUS.OK ? null : report.failures;
}

/** Text left in a template that the install, not the driver, was supposed to replace. */
export function bootstrapTokens(text) {
  return [...new Set([...text.matchAll(BOOTSTRAP_TOKEN)].map((m) => m[0]))];
}
