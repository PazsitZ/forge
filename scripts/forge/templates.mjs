// templates.mjs — prompt template loading and token substitution.
//
// renderTemplate replaces only the tokens it is handed. Bootstrap placeholders
// (`{workflow-dir}`, `{docs-dir}`) are deliberately NOT passed here: install-time
// search-replace owns them. That split is why a template can carry `{docs-dir}`
// and the driver must leave it intact for the host to see.

import fs from 'node:fs';
import path from 'node:path';
import { PROMPTS_DIR } from './config.mjs';
import { DriverError } from './util.mjs';

export function loadTemplate(name) {
  const p = path.join(PROMPTS_DIR, name);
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
