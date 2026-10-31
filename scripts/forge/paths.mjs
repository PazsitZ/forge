// paths.mjs — where things live on disk. Constants only, no behavior.
//
// WORKFLOW_DIR is the bootstrap placeholder, not a path: bootstrap step 3
// search-replaces `{workflow-dir}` across the installed tree, so the driver
// ships the token and the install resolves it. Same reason `{docs-dir}` appears
// verbatim in scripts/prompts/docs-writer.md.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_FILES } from './contract.mjs';

export const WORKFLOW_DIR = '{workflow-dir}';
export const STATE_FILENAME = RUN_FILES.STATE;
// R-P3-4: the decision trail lives beside the state, in the run directory.
export const EVENTS_FILENAME = RUN_FILES.EVENTS;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// scripts/prompts/, resolved from scripts/forge/ — the installed layout that
// bootstrap.md's copy step produces.
export const PROMPTS_DIR = path.join(__dirname, '..', 'prompts');
