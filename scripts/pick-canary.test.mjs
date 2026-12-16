// Regression tests for the heartbeat canary picker.
//
//     node --test scripts/
//
// node:test, zero dependencies. The cron matcher is tested directly; the pick
// is tested against throwaway .github/workflows directories, and once through
// the real CLI so the GITHUB_OUTPUT shape is exercised too.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCron, activeCrons, cadence, pickCanary } from './pick-canary.mjs';

const SCRIPT = fileURLToPath(new URL('./pick-canary.mjs', import.meta.url));

const cell = (cronBlock, run = 'npx cypress run --spec x') => `name: x
on:
${cronBlock}
  workflow_dispatch:
jobs:
  test:
    steps:
      - run: ${run}
`;

function withWorkflows(files, fn) {
  const root = mkdtempSync(join(tmpdir(), 'pick-canary-'));
  const dir = join(root, '.github', 'workflows');
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  try {
    return fn(root, dir);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const at = (iso) => new Date(`${iso}Z`);

test('parseCron matches minute, hour and weekday lists and ranges', () => {
  const weekdays = parseCron('0 1 * * 1-5');
  assert.equal(weekdays(at('2024-01-01T01:00:00')), true);   // Monday
  assert.equal(weekdays(at('2024-01-06T01:00:00')), false);  // Saturday
  assert.equal(weekdays(at('2024-01-01T01:01:00')), false);
  const mwf = parseCron('30 7 * * 1,3,5');
  assert.equal(mwf(at('2024-01-03T07:30:00')), true);        // Wednesday
  assert.equal(mwf(at('2024-01-04T07:30:00')), false);       // Thursday
});

test('parseCron treats 7 as Sunday and supports steps', () => {
  assert.equal(parseCron('0 0 * * 7')(at('2024-01-07T00:00:00')), true);
  const every6h = parseCron('15 */6 * * *');
  assert.equal(every6h(at('2024-01-01T12:15:00')), true);
  assert.equal(every6h(at('2024-01-01T13:15:00')), false);
});

test('parseCron ORs day of month and day of week when both are set', () => {
  const match = parseCron('0 0 1 * 1');
  assert.equal(match(at('2024-02-01T00:00:00')), true);  // the 1st, a Thursday
  assert.equal(match(at('2024-01-08T00:00:00')), true);  // a Monday
  assert.equal(match(at('2024-01-09T00:00:00')), false);
});

test('parseCron rejects malformed expressions', () => {
  assert.throws(() => parseCron('0 1 * *'), /5 fields/);
  assert.throws(() => parseCron('0 25 * * *'), /out of range/);
  assert.throws(() => parseCron('0 1 * * MON'), /cannot parse/);
});

test('activeCrons ignores commented-out schedules and keeps quoted and bare values', () => {
  const yaml = `on:
  # schedule:
  #   - cron: "25 * * * *"  # paused
  schedule:
    - cron: "15 2 * * *"  # 02:15 UTC
    - cron: 0 8 * * 1
`;
  assert.deepEqual(activeCrons(yaml), ['15 2 * * *', '0 8 * * 1']);
});

test('cadence: daily is a 1-day gap, weekly a 7-day gap', () => {
  assert.equal(cadence(['15 2 * * *']).maxGap, 1440);
  assert.equal(cadence(['0 9 * * 1']).maxGap, 7 * 1440);
  // Two weekday lists that together cover Monday to Friday leave the weekend.
  assert.equal(cadence(['0 7 * * 1,3,5', '0 7 * * 2,4']).maxGap, 3 * 1440);
});

test('pick prefers the smallest gap, then more runs, then the file name', () => {
  withWorkflows({
    'weekly-desktop-bm-tests.yml': cell('  schedule:\n    - cron: "0 3 * * 5"'),
    'b-daily-tests.yml': cell('  schedule:\n    - cron: "0 4 * * *"'),
    'a-daily-tests.yml': cell('  schedule:\n    - cron: "0 5 * * *"'),
  }, (root, dir) => {
    assert.deepEqual(pickCanary(dir), { workflow: 'a-daily-tests.yml', maxAgeDays: 2 });
  });
  withWorkflows({
    'hourly-tests.yml': cell('  schedule:\n    - cron: "20 * * * *"'),
    'daily-tests.yml': cell('  schedule:\n    - cron: "0 5 * * *"'),
  }, (root, dir) => {
    assert.deepEqual(pickCanary(dir), { workflow: 'hourly-tests.yml', maxAgeDays: 2 });
  });
});

test('pick skips paused cells, failed-* reruns and workflows that run no suite', () => {
  withWorkflows({
    'paused-tests.yml': cell('  # schedule:\n  #   - cron: "0 1 * * *"'),
    'failed-smoke-brk.yml': cell('  schedule:\n    - cron: "0 1 * * *"'),
    'heartbeat.yml': cell('  schedule:\n    - cron: "0 9 * * 1"', 'node scripts/post-heartbeat.mjs'),
    'weekly-tests.yml': cell('  schedule:\n    - cron: "0 3 * * 5"', 'npx playwright test tests/x/'),
  }, (root, dir) => {
    assert.deepEqual(pickCanary(dir), { workflow: 'weekly-tests.yml', maxAgeDays: 8 });
  });
});

test('pick returns null when no cell has an active schedule', () => {
  withWorkflows({ 'paused-tests.yml': cell('  # schedule:\n  #   - cron: "0 1 * * *"') }, (root, dir) => {
    assert.equal(pickCanary(dir), null);
  });
  assert.equal(pickCanary('/nonexistent/workflows'), null);
});

test('CLI prints GITHUB_OUTPUT lines, empty when there is nothing to watch', () => {
  withWorkflows({ 'smoke-bm-tests.yml': cell('  schedule:\n    - cron: "15 2 * * *"') }, (root) => {
    const out = execFileSync('node', [SCRIPT], { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    assert.equal(out, 'workflow=smoke-bm-tests.yml\nmax_age_days=2\n');
  });
  withWorkflows({}, (root) => {
    const out = execFileSync('node', [SCRIPT], { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    assert.equal(out, 'workflow=\nmax_age_days=\n');
  });
});
