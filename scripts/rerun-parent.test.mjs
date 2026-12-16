// Tests for the failed-rerun parent-name allowlist (scripts/lib/rerun-parent.mjs).
//
//     node --test scripts/
//
// node:test, zero dependencies. The allowlist is a security boundary — the
// parent name reaches a filename and git arguments — so both directions are
// tested: real cell names in, everything else out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTenantSlugs, parentRegex } from './lib/rerun-parent.mjs';

function withTenants(json, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'rerun-parent-'));
  try {
    writeFileSync(join(dir, 'tenants.json'), json);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const re = parentRegex(['bm', 'brk', 'admin-prod', 'staging']);

test('accepts cells for every tenant, with and without a viewport', () => {
  for (const [name, suite, tenant] of [
    ['smoke-bm-tests', 'smoke', 'bm'],
    ['smoke-mobile-bm-tests', 'smoke-mobile', 'bm'],
    ['seo-ipad-landscape-brk-tests', 'seo-ipad-landscape', 'brk'],
    ['laptop1-desktop-admin-prod-tests', 'laptop1-desktop', 'admin-prod'],
    ['regression-wide-staging-tests', 'regression-wide', 'staging'],
  ]) {
    const m = name.match(re);
    assert.ok(m, `${name} should match`);
    assert.equal(m[1], suite);
    assert.equal(m[2], tenant);
  }
});

test('rejects failed-* reruns, unknown tenants and unknown viewports', () => {
  for (const name of [
    'failed-bm-tests', 'failed-smoke-brk-tests', 'failed-smoke-mobile-admin-prod-tests',
    'smoke-xx-tests', 'smoke-desktop-prod-tests', 'smoke-tablet-bm-tests',
    'smoke-mobile-desktop-bm-tests',
  ]) {
    assert.equal(re.test(name), false, `${name} should be rejected`);
  }
});

test('rejects path and shell tricks', () => {
  for (const name of ['../../etc/passwd', 'smoke-bm-tests/../../x', 'smoke-bm-tests.yml',
    'smoke-bm-tests\n', 'Smoke-bm-tests', 'smoke bm-tests', 'smoke;rm-bm-tests']) {
    assert.equal(re.test(name), false, `${JSON.stringify(name)} should be rejected`);
  }
});

test('loadTenantSlugs reads tenants.json keys', () => {
  withTenants('{"crm-base":"https://a","pb-crm-mihai-1":"https://b","production":"https://c"}', (dir) => {
    assert.deepEqual(loadTenantSlugs(dir), ['crm-base', 'pb-crm-mihai-1', 'production']);
  });
});

test('loadTenantSlugs refuses keys that are not lowercase slugs', () => {
  for (const bad of ['Prod', 'pr od', 'a|b', 'x.*', 'trailing-', '-lead', 'two--hyphens']) {
    withTenants(JSON.stringify({ [bad]: 'https://x' }), (dir) => {
      assert.throws(() => loadTenantSlugs(dir), /not a lowercase slug/, bad);
    });
  }
  withTenants('{}', (dir) => assert.throws(() => loadTenantSlugs(dir), /no tenants/));
});

test('loadTenantSlugs refuses keys that start with a viewport name', () => {
  for (const bad of ['mobile-bm', 'desktop', 'ipad-landscape-x', 'wide-prod']) {
    withTenants(JSON.stringify({ bm: 'https://x', [bad]: 'https://y' }), (dir) => {
      assert.throws(() => loadTenantSlugs(dir), /starts with a viewport name/, bad);
    });
  }
  // A viewport name inside a slug, not at the start, is fine.
  withTenants('{"pre-mobile":"https://x","mobileapp":"https://y"}', (dir) => {
    assert.deepEqual(loadTenantSlugs(dir), ['pre-mobile', 'mobileapp']);
  });
});

test('parentRegex refuses an unsafe slug or an empty list even when called directly', () => {
  assert.throws(() => parentRegex(['bm', 'a|.*']), /not a lowercase slug/);
  assert.throws(() => parentRegex([]), /no tenants/);
  assert.throws(() => parentRegex(['bm', 'mobile-bm']), /viewport name/);
});

test('this repo\'s tenants.json builds a working allowlist', () => {
  const slugs = loadTenantSlugs(fileURLToPath(new URL('..', import.meta.url)));
  const ownRe = parentRegex(slugs);
  for (const slug of slugs) assert.ok(ownRe.test(`smoke-desktop-${slug}-tests`), slug);
});
