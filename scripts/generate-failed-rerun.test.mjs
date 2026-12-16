// A rerun has to reproduce its parent cell's viewport. If a mobile cell fails
// at 414x896 and the generated rerun quietly runs at 1366x768, the rerun is
// not a rerun — it is a different test that happens to share a name, and it
// will often pass, which is worse than failing.
//
// Nothing else checks this: the generated YAML is valid either way and the
// rerun goes green.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');

// One failing test, in the Playwright JSON shape the adapter emits.
const RESULTS = JSON.stringify({
  stats: { expected: 0, skipped: 0, unexpected: 1, flaky: 0 },
  suites: [{
    specs: [{
      file: 'cypress/e2e/smoke/page-title.cy.js',
      title: 'home page title',
      tests: [{ results: [{ status: 'failed' }] }],
    }],
    suites: [],
  }],
});

// The generator builds its tenant allowlist from tenants.json in its working
// directory. Each render gets its own, so these tests do not depend on (or
// need editing for) the tenants of whichever repo they run in.
const DEMO_TENANTS = { bm: 'https://www.brightermonday.co.ke', brk: 'https://www.buyrentkenya.com' };

function render({ parentViewportLine, parent = 'smoke-bm-tests', tenants = DEMO_TENANTS }) {
  const dir = mkdtempSync(join(tmpdir(), 'rerun-gen-'));
  try {
    mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
    mkdirSync(join(dir, 'scripts', 'templates'), { recursive: true });
    copyFileSync(join(REPO, 'scripts', 'templates', 'failed-rerun.yml.tmpl'),
                 join(dir, 'scripts', 'templates', 'failed-rerun.yml.tmpl'));
    // A parent cell workflow, with or without the viewport knob. The filename
    // has to match `parent` — the generator reads VIEWPORT back off it.
    //
    // The env: block is omitted entirely when there is no viewport line. A bare
    // `env:` does parse (as env: null), so this is representativeness rather
    // than validity: a real pre-mobile parent had an env block with other keys
    // in it, never an empty one. The generator regex-matches the file text and
    // never parses it as YAML, so neither shape changes what is under test.
    writeFileSync(join(dir, '.github', 'workflows', `${parent}.yml`),
      [`name: ${parent}`, 'jobs:', '  test:', '    steps:', '      - name: Run',
       ...(parentViewportLine ? ['        env:', parentViewportLine] : [])].join('\n') + '\n');
    writeFileSync(join(dir, 'results.json'), RESULTS);
    writeFileSync(join(dir, 'tenants.json'), JSON.stringify(tenants));

    // stdout AND stderr: the "no VIEWPORT found" notice is a
    // console.warn, which execFileSync would silently drop.
    const res = spawnSync('node', [join(REPO, 'scripts', 'generate-failed-rerun.mjs')], {
      cwd: dir,
      encoding: 'utf-8',
      env: {
        ...process.env,
        PARENT_WORKFLOW_NAME: parent,
        PARENT_RUN_ID: '123',
        RESULTS_PATH: 'results.json',
        DRY_RUN: 'true',
      },
    });
    assert.equal(res.status, 0, `generator exited ${res.status}: ${res.stderr}`);
    return `${res.stdout}\n${res.stderr}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Every viewport round-trips: parent name -> rendered rerun -> log line. A name
// the generator accepts but renders wrong is the failure this file exists for.
for (const [name, dims] of Object.entries({
  desktop: '1366x768',
  wide: '1920x1080',
  ipad: '768x1024',
  'ipad-landscape': '1024x768',
  mobile: '414x896',
})) {
  test(`a ${name} parent produces a ${name} rerun`, () => {
    const out = render({ parentViewportLine: `          VIEWPORT: ${name}` });
    assert.match(out, new RegExp(`VIEWPORT: ${name}$`, 'm'));
    assert.match(out, new RegExp(`Rerun viewport: ${name} \\(${dims}\\)`));
  });
}

test('a parent predating the option defaults to desktop, and says so', () => {
  const out = render({ parentViewportLine: null });
  assert.match(out, /VIEWPORT: desktop$/m);
  assert.match(out, /defaulting the rerun to desktop/);
});

// A stale clone still carrying the dead boolean must NOT half-match. The
// generator's regex is anchored at line start precisely because
// "MOBILE_VIEWPORT:" ends with "VIEWPORT:".
test('a parent still setting the old MOBILE_VIEWPORT boolean falls back to desktop', () => {
  const out = render({ parentViewportLine: '          MOBILE_VIEWPORT: "true"' });
  assert.match(out, /VIEWPORT: desktop$/m,
    'the dead boolean must not be read as a viewport name');
  assert.match(out, /No VIEWPORT in/);
});

// The value is substituted into rendered YAML, so an unrecognised one must be
// rejected at read time rather than reaching a workflow that throws at config
// load — where the failure would look like a broken rerun, not a bad parent.
test('an unknown VIEWPORT in the parent falls back to desktop, loudly', () => {
  const out = render({ parentViewportLine: '          VIEWPORT: tablet' });
  assert.match(out, /VIEWPORT: desktop$/m);
  assert.match(out, /Unknown VIEWPORT "tablet"/);
});

// The TestLedger run link is two coupled lines: `id: testledger` on the publish step, and
// an env var reading that step's testledger-run-url output. Both must survive
// SUBSTITUTION, not merely exist in the template — <<VIEWPORT>> is the precedent
// for a placeholder-adjacent line being the thing that breaks. A rerun missing
// either half publishes to TestLedger and posts to Slack with no results link, and
// stays green.
test('the rendered rerun carries the VIEW IN TESTLEDGER wiring', () => {
  const out = render({ parentViewportLine: '          VIEWPORT: mobile' });
  assert.match(out, /^\s*id: testledger$/m,
    'the publish step lost its id, so testledger-run-url cannot be referenced');
  // Whitespace- and quote-tolerant, matching the invariant's own regex: this
  // asserts the SEMANTIC wiring survived substitution, not the template's exact
  // formatting.
  assert.match(out, /TESTLEDGER_RUN_URL:\s*["']?\s*\$\{\{\s*steps\.testledger\.outputs\.testledger-run-url\s*\}\}/,
    'the rerun would post to Slack with no VIEW IN TESTLEDGER link');
});

test('no <<VIEWPORT>> placeholder survives into the rendered workflow', () => {
  const out = render({ parentViewportLine: '          VIEWPORT: mobile' });
  assert.ok(!out.includes('<<VIEWPORT>>'), 'placeholder left unsubstituted');
});

// The rerun generator builds a filesystem path from PARENT_WORKFLOW_NAME.
// That input is GitHub-supplied via workflow_run, but also reachable through
// workflow_dispatch, so the rejection is worth pinning rather than trusting.
// Two layers: the anchored regex at the top of the script, and a second
// allowlist inside parentMobileFlag for the day someone reorders the file.
// The viewport is a segment of the cell name, and its POSITION is the contract:
// post-cell-summary.mjs builds cellName as `${SUITE}-${TENANT}` and resolves the
// base URL from TENANT alone, so the viewport has to ride in SUITE with TENANT
// left a bare tenants.json slug. Get the position wrong and the rerun's Slack
// message names a different cell than the workflow it came from.
test('a three-segment parent carries its viewport through the whole rerun', () => {
  const out = render({
    parent: 'smoke-mobile-bm-tests',
    parentViewportLine: '          VIEWPORT: mobile',
  });
  assert.match(out, /name: failed-smoke-mobile-bm$/m, 'cell name lost the viewport segment');
  assert.match(out, /SUITE: failed-smoke-mobile$/m, 'viewport must ride in SUITE');
  assert.match(out, /TENANT: bm$/m, 'TENANT must stay a bare tenants.json slug');
  assert.match(out, /VIEWPORT: mobile$/m);
});

// ipad-landscape is the only viewport name containing a hyphen, so it is the
// only one that can be mis-split. `seo-ipad-landscape-bm` must yield
// suite="seo-ipad-landscape" — not suite="seo-ipad" with "-landscape" stranded,
// which is what a first-match-wins matcher listing `ipad` before
// `ipad-landscape` produces.
test('a hyphenated viewport segment is not split at its prefix', () => {
  const out = render({
    parent: 'seo-ipad-landscape-bm-tests',
    parentViewportLine: '          VIEWPORT: ipad-landscape',
  });
  assert.match(out, /name: failed-seo-ipad-landscape-bm$/m, 'cell name lost part of the viewport segment');
  assert.match(out, /SUITE: failed-seo-ipad-landscape$/m, 'the whole viewport must ride in SUITE');
  assert.match(out, /TENANT: bm$/m, 'TENANT must stay a bare tenants.json slug');
  assert.match(out, /VIEWPORT: ipad-landscape$/m);
});

test('the un-renamed two-segment reference cells still generate reruns', () => {
  const out = render({ parentViewportLine: '          VIEWPORT: desktop' });
  assert.match(out, /name: failed-smoke-bm$/m);
  assert.match(out, /SUITE: failed-smoke$/m);
  assert.match(out, /TENANT: bm$/m);
});

// Two rejections that matter for reasons other than path safety.
// failed-bm-tests is the case the regex SHAPE does not exclude — suite="failed",
// tenant="bm" is a structurally legal parse. Only the (?!failed-) lookahead
// rejects it, so it is the one that must be pinned; the longer forms below are
// excluded twice over and would pass even with the lookahead removed.
test('a failed-* parent is rejected, so the listener cannot loop on its own output', () => {
  for (const name of ['failed-bm-tests', 'failed-brk-tests',
                      'failed-smoke-brk-tests', 'failed-smoke-mobile-bm-tests']) {
    const res = spawnSync('node', [join(REPO, 'scripts', 'generate-failed-rerun.mjs')], {
      cwd: REPO,
      encoding: 'utf-8',
      env: { ...process.env, PARENT_WORKFLOW_NAME: name, PARENT_RUN_ID: '1', RESULTS_PATH: '/dev/null', DRY_RUN: 'true' },
    });
    assert.notEqual(res.status, 0, `${name} must not be accepted as a parent`);
    assert.match(`${res.stdout}${res.stderr}`, /Unrecognised parent workflow/);
  }
});

test('only the declared viewport names are accepted as the segment', () => {
  // `tablet` and `phone` are plausible-but-wrong names; `landscape` is the tail
  // of ipad-landscape and must not stand alone; two viewports in one name is
  // never legal.
  for (const name of ['smoke-tablet-bm-tests', 'smoke-phone-bm-tests',
                      'smoke-landscape-bm-tests', 'smoke-mobile-desktop-bm-tests']) {
    const res = spawnSync('node', [join(REPO, 'scripts', 'generate-failed-rerun.mjs')], {
      cwd: REPO,
      encoding: 'utf-8',
      env: { ...process.env, PARENT_WORKFLOW_NAME: name, PARENT_RUN_ID: '1', RESULTS_PATH: '/dev/null', DRY_RUN: 'true' },
    });
    assert.notEqual(res.status, 0, `${name} must not be accepted as a parent`);
    assert.match(`${res.stdout}${res.stderr}`, /Unrecognised parent workflow/);
  }
});

test('a traversal-shaped parent workflow name is rejected, and reads nothing', () => {
  for (const evil of ['../../etc/passwd', 'smoke-bm-tests/../../x', 'smoke-bm-tests.yml']) {
    const res = spawnSync('node', [join(REPO, 'scripts', 'generate-failed-rerun.mjs')], {
      cwd: REPO,
      encoding: 'utf-8',
      env: {
        ...process.env,
        PARENT_WORKFLOW_NAME: evil,
        PARENT_RUN_ID: '1',
        RESULTS_PATH: '/dev/null',
        DRY_RUN: 'true',
      },
    });
    assert.notEqual(res.status, 0, `should have exited non-zero for ${JSON.stringify(evil)}`);
    const out = `${res.stdout}${res.stderr}`;
    assert.match(out, /Unrecognised parent workflow|Refusing to read a workflow path/);
    assert.ok(!/Rerun viewport mode/.test(out), 'must reject before touching the filesystem');
  }
});

// Tenants come from tenants.json, so a repo whose tenants are not the demo
// bm/brk pair generates reruns with no code change — including hyphenated
// slugs, which the migrated repos use (admin-prod, preview-build, crm-base).
test('accepts a tenant that exists only in tenants.json, hyphens included', () => {
  const out = render({
    parentViewportLine: '          VIEWPORT: desktop',
    parent: 'laptop1-desktop-admin-prod-tests',
    tenants: { 'admin-prod': 'https://admin.example', staging: 'https://staging.example' },
  });
  assert.match(out, /name: failed-laptop1-desktop-admin-prod$/m);
  assert.match(out, /TENANT: admin-prod$/m);
});
