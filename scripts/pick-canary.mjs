#!/usr/bin/env node
// Picks the heartbeat's canary: the test cell whose schedule should have fired
// most recently, so "no scheduled run lately" means the cron machinery is
// dead, not that someone picked a quiet cell.
//
// The canary used to be a hardcoded --workflow= in heartbeat.yml. Downstream
// repos then deleted that cell, or commented out its schedule while testing it
// by hand, and the heartbeat either 404'd or reported a disarmed cell as
// stale. Choosing at run time removes the line every add/delete/modify had to
// keep in step.
//
// A cell is a .github/workflows/*.yml that runs the suite (`npx cypress run`
// or `npx playwright test`) and is not a generated `failed-*` rerun. Only
// ACTIVE cron lines count: a commented-out `# - cron:` is a paused schedule.
//
// Choice: the smallest worst-case gap between scheduled runs, then the most
// runs, then the file name — so the result is stable. The freshness window
// follows the canary: worst-case gap in whole days, plus one day of slack
// (daily cell → 2 days, weekly cell → 8 days).
//
// Output (stdout, GITHUB_OUTPUT shape):
//   workflow=<file name, or empty when no cell has an active schedule>
//   max_age_days=<window, or empty>

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SUITE_RUN = /npx (cypress run|playwright test)\b/;
const CRON_LINE = /^[ \t]*-[ \t]*cron:[ \t]*["']?([^"'#\n]+?)["']?[ \t]*(?:#.*)?$/gm;

// Fixed reference window, Monday 2024-01-01 00:00 UTC, 61 days: long enough
// to see every weekday many times and every day of month at least once.
const WINDOW_START = Date.UTC(2024, 0, 1);
const WINDOW_MINUTES = 61 * 24 * 60;

const FIELDS = [
  { min: 0, max: 59 },  // minute
  { min: 0, max: 23 },  // hour
  { min: 1, max: 31 },  // day of month
  { min: 1, max: 12 },  // month
  { min: 0, max: 7 },   // day of week, 0 and 7 are both Sunday
];

function parseField(text, { min, max }) {
  const values = new Set();
  for (const part of text.split(',')) {
    const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) throw new Error(`cannot parse cron field part "${part}"`);
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-').map(Number);
      lo = a;
      hi = b ?? (m[2] ? max : a);
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (lo < min || hi > max || lo > hi || step < 1) {
      throw new Error(`cron field part "${part}" is out of range ${min}-${max}`);
    }
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return values;
}

// Standard cron semantics: when both day of month and day of week are
// restricted, a day matches if EITHER matches.
export function parseCron(expr) {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron needs 5 fields, got ${parts.length}: "${expr}"`);
  const [minute, hour, dom, month, dow] = parts.map((p, i) => parseField(p, FIELDS[i]));
  if (dow.has(7)) dow.add(0);
  const domStar = parts[2] === '*';
  const dowStar = parts[4] === '*';
  return (date) => {
    if (!minute.has(date.getUTCMinutes()) || !hour.has(date.getUTCHours())) return false;
    if (!month.has(date.getUTCMonth() + 1)) return false;
    const domHit = dom.has(date.getUTCDate());
    const dowHit = dow.has(date.getUTCDay());
    if (domStar && dowStar) return true;
    if (domStar) return dowHit;
    if (dowStar) return domHit;
    return domHit || dowHit;
  };
}

export function activeCrons(yaml) {
  return [...yaml.matchAll(CRON_LINE)].map((m) => m[1].trim());
}

// Runs in the reference window and the worst-case gap between two of them,
// in minutes. A single run gets the whole window as its gap.
export function cadence(crons) {
  const matchers = crons.map(parseCron);
  let runs = 0;
  let maxGap = 0;
  let last = null;
  for (let i = 0; i < WINDOW_MINUTES; i++) {
    const date = new Date(WINDOW_START + i * 60000);
    if (!matchers.some((match) => match(date))) continue;
    runs++;
    if (last !== null) maxGap = Math.max(maxGap, i - last);
    last = i;
  }
  if (runs === 1) maxGap = WINDOW_MINUTES;
  return { runs, maxGap };
}

export function pickCanary(workflowsDir) {
  if (!existsSync(workflowsDir)) return null;
  const candidates = [];
  for (const file of readdirSync(workflowsDir).sort()) {
    if (!/\.ya?ml$/.test(file) || file.startsWith('failed-')) continue;
    const yaml = readFileSync(join(workflowsDir, file), 'utf-8');
    if (!SUITE_RUN.test(yaml)) continue;
    const crons = activeCrons(yaml);
    if (crons.length === 0) continue;
    const { runs, maxGap } = cadence(crons);
    if (runs === 0) continue;
    candidates.push({ file, runs, maxGap });
  }
  candidates.sort((a, b) => a.maxGap - b.maxGap || b.runs - a.runs || a.file.localeCompare(b.file));
  const best = candidates[0];
  if (!best) return null;
  return { workflow: best.file, maxAgeDays: Math.ceil(best.maxGap / 1440) + 1 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const picked = pickCanary(join(process.cwd(), '.github', 'workflows'));
  if (picked) {
    console.error(`Canary: ${picked.workflow} (freshness window ${picked.maxAgeDays} days).`);
  } else {
    console.error('No test cell has an active schedule; nothing for the heartbeat to watch.');
  }
  console.log(`workflow=${picked?.workflow ?? ''}`);
  console.log(`max_age_days=${picked?.maxAgeDays ?? ''}`);
}
