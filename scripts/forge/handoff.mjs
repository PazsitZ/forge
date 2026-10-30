// handoff.mjs — reading what an agent wrote about itself.
//
// Two shapes are read here: the JSON block the driver routes on, and the
// narrative sections it quotes to the user when it escalates. The narrative is
// the human-facing half; `deriveConcern` is what turns it into a sentence.

import fs from 'node:fs';
import path from 'node:path';
import { NARRATIVE_FIELDS, SECTIONS } from './contract.mjs';
import { DriverError } from './util.mjs';

export function readHandoffJson(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const match = text.match(/```json\s*([\s\S]*?)```/);
  if (!match) throw new DriverError(`no JSON front-matter block found in ${filePath}`);
  return JSON.parse(match[1]);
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

export function extractField(text, field) {
  const re = new RegExp(`^-\\s*${field}\\s*:\\s*(.*)$`, 'mi');
  const m = text.match(re);
  return m ? m[1].trim() : '';
}

export function deriveConcern(narrativeText) {
  const why = extractSection(narrativeText, SECTIONS.WHY_HANDOVER);
  if (why) return why;
  const issues = extractField(narrativeText, NARRATIVE_FIELDS.OPEN_ISSUES);
  if (issues && issues.toLowerCase() !== 'none') return issues;
  return 'no further detail provided';
}

export function deriveConcernFromHandoff(runDir, stage) {
  try {
    const text = fs.readFileSync(path.join(runDir, `${stage}.md`), 'utf8');
    return deriveConcern(text);
  } catch {
    return 'no further detail available';
  }
}
