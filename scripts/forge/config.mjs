// config.mjs — where this install keeps its files, resolved before anything runs.
//
// take 1 shipped `{workflow-dir}` in the driver and asked `bootstrap.md` to
// search-replace it across the installed tree. That works only after the search-replace,
// which is why this tree runs today against the literal token, and why a half-copied
// install produced a directory named `{workflow-dir}` instead of a failure (H7). P4
// replaces the mechanism with a config file and a resolution order, and keeps the
// placeholder in the docs and agent files, where the host still substitutes it.
//
// Resolution, per key, first match wins:
//   1. the `--root` flag (the project the run works in)
//   2. an environment variable (FORGE_WORKFLOW_DIR and friends) — how a nightly or CI
//      job redirects one run without editing the checkout
//   3. `scripts/forge.json`, read relative to THIS file, so cwd does not matter (AC-P4-7)
//   4. the defaults below, which are the master-equivalent layout
//
// Keys naming files inside the install (`agentsDir`, `promptsDir`, `skillsDir`,
// `commandsDir`) resolve against the checkout this driver lives in; keys naming what a
// run writes (`docsDir`, `workflowDir`) resolve against the project root. In the usual
// case they are the same directory; they differ when tests run the driver from a
// temporary project, which is exactly when the difference has to be right.
//
// A value still containing `{` or `}` is a startup error naming the key, raised before
// anything is created.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REWORK_CAP } from './contract.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const CONFIG_FILE = 'forge.json';

/** Every key the file may set. A key outside this list is reported, not ignored. */
export const CONFIG_KEYS = [
  'docsDir',
  'workflowDir',
  'agentsDir',
  'commandsDir',
  'promptsDir',
  'skillsDir',
  'maxRework',
];

/** Keys naming the install's own files, resolved against the checkout. */
export const INSTALL_KEYS = ['agentsDir', 'commandsDir', 'promptsDir', 'skillsDir'];

/** Keys naming what a run writes, resolved against the project root. */
export const PROJECT_KEYS = ['docsDir', 'workflowDir'];

/** Environment override per key — the nightly and CI escape hatch. */
export const ENV_KEYS = {
  docsDir: 'FORGE_DOCS_DIR',
  workflowDir: 'FORGE_WORKFLOW_DIR',
  agentsDir: 'FORGE_AGENTS_DIR',
  commandsDir: 'FORGE_COMMANDS_DIR',
  promptsDir: 'FORGE_PROMPTS_DIR',
  skillsDir: 'FORGE_SKILLS_DIR',
  maxRework: 'FORGE_MAX_REWORK',
};

/** Where a value came from, so `doctor` can say which layer to fix. */
export const CONFIG_SOURCE = {
  CLI: 'cli',
  ENV: 'env',
  FILE: 'file',
  DEFAULT: 'default',
};

/** The checkout holding scripts/forge/ — the driver's own location, not cwd. */
export function installRoot() {
  return path.resolve(__dirname, '..', '..');
}

/** The config file path for this driver, independent of cwd. */
export function configFilePath() {
  return path.join(installRoot(), 'scripts', CONFIG_FILE);
}

/** master-equivalent layout: `docs/`, `docs/workflow/`, `agents/`, `skills/`. */
export function defaults() {
  return {
    docsDir: 'docs',
    workflowDir: 'docs/workflow',
    agentsDir: 'agents',
    commandsDir: 'commands',
    promptsDir: 'scripts/prompts',
    skillsDir: 'skills',
    maxRework: REWORK_CAP,
  };
}

/** A config problem is reported to the host, never thrown as a crash. */
export class ConfigError extends Error {
  constructor(message, { key = null, source = null } = {}) {
    super(message);
    this.name = 'ConfigError';
    this.key = key;
    this.source = source;
  }
}

function readConfigFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new ConfigError(`${file} could not be read: ${err.message}`, { source: CONFIG_SOURCE.FILE });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(`${file} is not valid JSON: ${err.message}`, { source: CONFIG_SOURCE.FILE });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError(`${file} must contain a JSON object of config keys`, { source: CONFIG_SOURCE.FILE });
  }
  const unknown = Object.keys(parsed).filter((k) => !CONFIG_KEYS.includes(k));
  if (unknown.length) {
    throw new ConfigError(
      `${file} sets unknown key(s) ${unknown.join(', ')} — known keys are: ${CONFIG_KEYS.join(', ')}`,
      { source: CONFIG_SOURCE.FILE },
    );
  }
  return parsed;
}

/**
 * A path value that still holds a bootstrap token.
 *
 * The token is what a half-finished `bootstrap.md` install leaves behind. Accepting it
 * would create the directory literally named `{workflow-dir}` and let the run proceed,
 * which is the failure this whole file exists to prevent — so it is an error naming the
 * key, raised before any directory is created.
 */
function assertNoToken(key, value, source) {
  if (typeof value === 'string' && /[{}]/.test(value)) {
    throw new ConfigError(
      `config key "${key}" still contains a bootstrap placeholder (${JSON.stringify(value)}) — ` +
        `set a real path in ${configFilePath()} or ${ENV_KEYS[key]}`,
      { key, source },
    );
  }
}

function assertMaxRework(key, value, source) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new ConfigError(
      `config key "${key}" must be a whole number of rework rounds, got ${JSON.stringify(value)}`,
      { key, source },
    );
  }
  return n;
}

/**
 * Resolve the config. Throws `ConfigError` for anything unusable; callers turn that into
 * an `error` action or a doctor line, never into a partial run.
 *
 * @param {{root?: string, env?: object, cli?: object}} [options]
 * @returns {{root: string, installRoot: string, file: string, values: object, sources: object}}
 */
export function resolveConfig({ root = null, env = process.env, cli = {} } = {}) {
  const file = configFilePath();
  const fileValues = readConfigFile(file);
  const fromCli = Object.fromEntries(
    Object.entries(cli).filter(([key, value]) => value !== undefined && value !== null && CONFIG_KEYS.includes(key)),
  );
  // `process.cwd()`, deliberately not `$PWD`: a child process spawned with a `cwd`
  // option inherits the parent's `PWD`, so honouring it would put a nightly's runs in the
  // wrong tree while the driver itself was standing somewhere else.
  const projectRoot = path.resolve(root || process.cwd());
  const checkout = installRoot();

  const values = {};
  const sources = {};
  const merged = defaults();
  for (const [key, value] of Object.entries(fileValues)) {
    merged[key] = value;
    if (fromCli[key] === undefined) sources[key] = CONFIG_SOURCE.FILE;
  }
  for (const [key, envName] of Object.entries(ENV_KEYS)) {
    if (env[envName]) {
      merged[key] = env[envName];
      if (fromCli[key] === undefined) sources[key] = CONFIG_SOURCE.ENV;
    }
  }
  for (const [key, value] of Object.entries(fromCli)) {
    merged[key] = value;
    sources[key] = CONFIG_SOURCE.CLI;
  }
  for (const key of CONFIG_KEYS) if (!sources[key]) sources[key] = CONFIG_SOURCE.DEFAULT;

  for (const key of CONFIG_KEYS) {
    const value = merged[key];
    assertNoToken(key, value, sources[key]);
    if (key === 'maxRework') {
      values[key] = assertMaxRework(key, value, sources[key]);
      continue;
    }
    if (typeof value !== 'string' || value.trim() === '') {
      throw new ConfigError(`config key "${key}" must be a non-empty path, got ${JSON.stringify(value)}`, {
        key,
        source: sources[key],
      });
    }
    // Install-side keys resolve against the checkout so a temporary project root still
    // finds the driver's own templates and agent definitions; project-side keys resolve
    // against the project the run works in.
    const base = INSTALL_KEYS.includes(key) ? checkout : projectRoot;
    values[key] = path.isAbsolute(value) ? path.normalize(value) : path.join(base, value);
  }

  return { root: projectRoot, installRoot: checkout, file, values, sources };
}

// One resolution per process: the driver runs a verb and exits, and every module in
// between (render, ledger, doctor) must see the same paths, not a re-read that could
// disagree with the one `start` used.
let cache = null;

/** The resolved config for this process, resolving it on first use. */
export function loadConfig(options = {}) {
  if (!cache) cache = resolveConfig(options);
  return cache;
}

/** Drop the cached resolution. Tests that change the environment call this. */
export function resetConfigCache() {
  cache = null;
}
