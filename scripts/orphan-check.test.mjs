// The delete-test-workflow skill's orphan detector is the only thing standing
// between "delete this cell" and silently retiring specs from CI. A false
// "covered" is the dangerous direction: the specs stay on disk, keep passing
// locally, and never run again, with nothing anywhere reporting it.
//
// The Playwright detector has three mechanisms the Cypress one does not, and all
// three are pinned below: positional arguments matched as REGEXES against the
// file path, bash extglob that the shell expands before Playwright sees it, and
// `file:line` rerun filters.
//
// It lives under .claude/skills/, so `script-tests.yml` must include that path
// in its triggers for these tests to guard it — see the paths: list there.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const DETECTOR = join(REPO, '.claude', 'skills', 'delete-test-workflow', 'orphan-check.mjs');

// Runs the detector exactly as the skill does: from the repo root, with the
// default relative workflow dir and spec root. Absolute paths would compare
// absolute spec paths against relative positional args and report everything
// orphaned, so the relative form is part of the contract.
function run({ cell, workflows = {}, specs = [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'orphan-check-'));
  try {
    const wf = join(dir, '.github', 'workflows');
    mkdirSync(wf, { recursive: true });
    for (const [name, args] of Object.entries(workflows)) {
      writeFileSync(join(wf, name), [
        `name: ${name.replace(/\.yml$/, '')}`,
        'jobs:',
        '  test:',
        '    steps:',
        '      - name: Run Playwright tests',
        '        run: |',
        '          npx playwright test \\',
        `            ${args} \\`,
        '            --project=bm \\',
        '            --reporter=list,json,junit',
        '',
      ].join('\n'));
    }
    for (const s of specs) {
      const p = join(dir, s);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, "import { test } from '@playwright/test';\n");
    }
    const res = spawnSync('node', [DETECTOR, cell], { cwd: dir, encoding: 'utf-8' });
    assert.equal(res.status, 0, `detector exited ${res.status}: ${res.stderr}`);
    return res.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const COVERED = /ok: every spec is still covered/;
const ORPHANED = /ORPHANED/;
const SPEC = 'tests/smoke/page-title.spec.ts';

test('a remaining cell covering the folder means no orphans', () => {
  const out = run({
    cell: 'smoke-mobile-bm',
    workflows: { 'smoke-bm-tests.yml': 'tests/smoke', 'smoke-brk-tests.yml': 'tests/smoke' },
    specs: [SPEC],
  });
  assert.match(out, COVERED);
});

// The whole point: the doomed cell's own argument must not count as coverage, or
// the detector would say "still covered" for every deletion.
test('the doomed cell does not count as its own coverage', () => {
  const out = run({
    cell: 'smoke-bm',
    workflows: { 'smoke-bm-tests.yml': 'tests/smoke' },
    specs: [SPEC],
  });
  assert.match(out, ORPHANED);
  assert.match(out, /page-title\.spec\.ts/);
});

test('a failed-* rerun does not count as coverage', () => {
  const out = run({
    cell: 'smoke-bm',
    workflows: { 'smoke-bm-tests.yml': 'tests/smoke', 'failed-smoke-bm.yml': 'tests/smoke' },
    specs: [SPEC],
  });
  assert.match(out, ORPHANED);
});

test('no remaining cells at all reports every spec orphaned', () => {
  const out = run({ cell: 'smoke-bm', workflows: {}, specs: [SPEC] });
  assert.match(out, ORPHANED);
  assert.match(out, /remaining test arguments: \(none\)/);
});

// Playwright matches a positional argument as a regex against the file path, so
// a directory argument covers everything beneath it at any depth.
test('a directory argument covers nested specs, and not a sibling folder', () => {
  const nested = run({
    cell: 'doomed',
    workflows: { 'keeper-tests.yml': 'tests/smoke' },
    specs: ['tests/smoke/deep/nested/page-title.spec.ts'],
  });
  assert.match(nested, COVERED);

  const sibling = run({
    cell: 'doomed',
    workflows: { 'keeper-tests.yml': 'tests/seo' },
    specs: [SPEC],
  });
  assert.match(sibling, ORPHANED);
});

// extglob is expanded by BASH, before Playwright ever sees it. If the detector
// did not expand it too, an extglob cell would read as covering nothing and
// every spec beneath it would be falsely reported orphaned.
test('extglob is expanded: the excluded spec is orphaned, the kept one is not', () => {
  const excluded = run({
    cell: 'doomed',
    workflows: { 'keeper-tests.yml': 'tests/smoke/!(page-title.spec.ts)' },
    specs: [SPEC, 'tests/smoke/other.spec.ts'],
  });
  assert.match(excluded, ORPHANED);
  assert.match(excluded, /page-title\.spec\.ts/);

  const kept = run({
    cell: 'doomed',
    workflows: { 'keeper-tests.yml': 'tests/smoke/!(other.spec.ts)' },
    specs: [SPEC],
  });
  assert.match(kept, COVERED);
});

// Rerun filters are `file:line`. Only failed-* workflows carry them and those
// are skipped, but a hand-written one in a real cell must still resolve to its
// file rather than matching nothing.
test('a file:line argument resolves to its file', () => {
  const out = run({
    cell: 'doomed',
    workflows: { 'keeper-tests.yml': `${SPEC}:12` },
    specs: [SPEC],
  });
  assert.match(out, COVERED);
});

// A positional argument that is not a valid regex must degrade to a literal
// substring match rather than throwing and taking the whole check down.
test('an invalid regex argument does not crash the detector', () => {
  const out = run({
    cell: 'doomed',
    workflows: { 'keeper-tests.yml': 'tests/smoke/page-title.spec.ts[' },
    specs: [SPEC],
  });
  assert.match(out, /ORPHANED|ok: every spec/);
});
