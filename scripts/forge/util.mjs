// util.mjs — shared primitives. No pipeline knowledge.

import { ACTIONS } from './contract.mjs';

export class DriverError extends Error {}

export function nowTs() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function stripTrailingSlash(p) {
  return p.endsWith('/') ? p.slice(0, -1) : p;
}

export function errorAction(message) {
  return { action: ACTIONS.ERROR, error: message };
}
