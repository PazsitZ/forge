// render.mjs — prompt template loading and token substitution.
//
// renderTemplate replaces only the tokens it is handed. Bootstrap placeholders
// (`{workflow-dir}`, `{docs-dir}`) are deliberately NOT passed here: install-time
// search-replace owns them. That split is why a template can carry `{docs-dir}`
// and the driver must leave it intact for the host to see.
//
// The directory comes from config (R-P4-7), resolved from the driver's own location, so
// a run started from any cwd loads the same templates.

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';
import { DriverError } from './util.mjs';

/** The directory prompt templates load from for this process. */
export function promptsDir() {
  return loadConfig().values.promptsDir;
}

export function loadTemplate(name) {
  const p = path.join(promptsDir(), name);
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (e) {
    throw new DriverError(`could not load prompt template ${p}: ${e.message}`);
  }
}

export function renderTemplate(text, vars) {
  let out = text;
  for (const [k, v] of Object.entries(vars)) {
    out = out.split(`{${k}}`).join(v === undefined || v === null ? '' : String(v));
  }
  return out;
}
