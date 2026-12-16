// The viewport numbers are a contract between four places: the runner config,
// the workflows that set MOBILE_VIEWPORT, CLAUDE.md, and the add-test-workflow
// skill. Docs and workflows shipped once while the config did NOT — a `git add`
// with a pathspec that did not exist in this repo staged nothing (git add is
// atomic) and the error was hidden by 2>/dev/null. Everything looked correct
// and the suite ran at the wrong viewport for both modes.
//
// So: assert the config actually implements the documented shapes. Source-level
// on purpose — script-tests.yml runs with no npm install, and requiring the
// Cypress config would need node_modules.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

// The two migration-fidelity shapes, called out separately because they are the
// ones that must never drift: they mirror what the TestLedger plans actually ran.
const DESKTOP = { width: 1366, height: 768 };
const MOBILE = { width: 414, height: 896 };

// Every shape the config offers, keyed by the name that is also the viewport
// segment of a cell name.
// `mobile` here is Playwright's isMobile + hasTouch pair, which has no Cypress
// counterpart. It is part of the contract: flipping ipad to mobile:false would
// silently drop touch and meta-viewport emulation while every dimension check
// still passed.
const SHAPES = {
  desktop: { ...DESKTOP, mobile: false },
  wide: { width: 1920, height: 1080, mobile: false },
  ipad: { width: 768, height: 1024, mobile: true },
  'ipad-landscape': { width: 1024, height: 768, mobile: true },
  mobile: { ...MOBILE, mobile: true },
};

const CONFIGS = ['cypress.config.js', 'playwright.config.ts']
  .map((f) => join(REPO, f))
  .filter((p) => existsSync(p));

// Resolved once. If this is wrong, every dependent test below would throw on
// CONFIGS[0] and bury the real cause under secondary failures.
const CONFIG = CONFIGS.length === 1 ? CONFIGS[0] : null;

// Strip comments before searching for values: a number quoted in a comment is
// not configuration. Block comments and trailing `//` both count, and `://`
// is left alone so URLs survive.
function activeCode(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => (l.trim().startsWith('//') ? '' : l.replace(/(?<!:)\/\/.*$/, '')))
    .join('\n');
}

// Extract the config's ACTUAL name -> shape map, so the contract can be compared
// as a whole rather than as a bag of independent presence checks. The weaker
// form this replaced ("every shape appears somewhere" plus "every name appears
// somewhere") passed with the `wide` and `ipad` dimensions swapped — verified —
// which is precisely the drift this file exists to catch.
//
// `(\d+)` bounded by `\s*,` and `\s*\}` is what stops 4140x8960 reading as
// 414x896; the parser tests at the bottom pin that.
export function parseViewports(src) {
  const out = {};
  const re = /(?:^|[\s{,])'?([a-z][a-z0-9-]*)'?\s*:\s*\{\s*width:\s*(\d+)\s*,\s*height:\s*(\d+)\s*(?:,\s*mobile:\s*(true|false)\s*)?\}/gm;
  for (const m of activeCode(src).matchAll(re)) {
    const entry = { width: Number(m[2]), height: Number(m[3]) };
    if (m[4] !== undefined) entry.mobile = m[4] === 'true';
    out[m[1]] = entry;
  }
  return out;
}

export function hasStaleValue(src, n) {
  return new RegExp(`\\b${n}(?!\\d)`).test(activeCode(src));
}

test('exactly one runner config is present', () => {
  assert.equal(CONFIGS.length, 1, `expected one runner config, found ${CONFIGS.length}: ${CONFIGS.join(', ')}`);
});

test('the config resolves the viewport from VIEWPORT', (t) => {
  if (!CONFIG) return t.skip('no single runner config — see the test above');
  const src = readFileSync(CONFIG, 'utf-8');
  assert.match(activeCode(src), /process\.env\.VIEWPORT/,
    'viewport must key off the VIEWPORT env var, not a CLI flag: Cypress silently '
    + 'ignores --config viewportWidth when the e2e block sets it, and an env var is '
    + 'the only route that works identically in both runners');
});

// VIEWPORT replaced a boolean MOBILE_VIEWPORT. A leftover is not harmlessly
// redundant: the config no longer reads it, so a workflow still setting it runs
// at the DEFAULT viewport while its name and Slack message both claim
// otherwise. Unset is not neutral, so neither is stale.
test('no active MOBILE_VIEWPORT survives the rename', () => {
  const stripHashComments = (src) => src
    .split('\n')
    .map((l) => (/^\s*#/.test(l) ? '' : l))
    .join('\n');

  const wfDir = join(REPO, '.github', 'workflows');
  const workflows = existsSync(wfDir) ? readdirSync(wfDir).filter((f) => f.endsWith('.yml')) : [];
  for (const f of workflows) {
    const src = stripHashComments(readFileSync(join(wfDir, f), 'utf-8'));
    assert.ok(!/^\s*MOBILE_VIEWPORT:/m.test(src),
      `${f} still sets MOBILE_VIEWPORT, which the config no longer reads`);
  }

  const tmpl = join(REPO, 'scripts', 'templates', 'failed-rerun.yml.tmpl');
  if (existsSync(tmpl)) {
    assert.ok(!/^\s*MOBILE_VIEWPORT:/m.test(stripHashComments(readFileSync(tmpl, 'utf-8'))),
      'the rerun template still sets MOBILE_VIEWPORT');
  }

  if (CONFIG) {
    assert.ok(!/process\.env\.MOBILE_VIEWPORT/.test(activeCode(readFileSync(CONFIG, 'utf-8'))),
      `${CONFIG} still reads process.env.MOBILE_VIEWPORT`);
  }
});

// The single strongest assertion in this file: the config's whole name -> shape
// map must equal the documented one. deepEqual catches all four drifts at once —
// a missing name, an extra name, wrong dimensions, and (the one the old
// presence-based checks missed entirely) dimensions assigned to the WRONG name.
test('the config maps every viewport name to exactly the documented shape', (t) => {
  if (!CONFIG) return t.skip('no single runner config — see the test above');
  const parsed = parseViewports(readFileSync(CONFIG, 'utf-8'));
  assert.deepEqual(
    parsed, SHAPES,
    `${CONFIG}'s viewport map does not match the documented shapes exactly. `
    + 'A swap between two names fails here and nowhere else.',
  );
});

test('no stale viewport numbers linger in the config', (t) => {
  if (!CONFIG) return t.skip('no single runner config — see the test above');
  const src = readFileSync(CONFIG, 'utf-8');
  // 390x844 was an earlier guess; 412x839 is devices['Pixel 7'], whose real
  // problem is that its iPhone sibling defaults to webkit, which CI never
  // installs. Neither matches the TestLedger plans.
  // None of these collide with a live shape above — 390/844 (an earlier guess)
  // and 412/839 (devices['Pixel 7']) are absent from all five.
  for (const stale of ['390', '844', '412', '839']) {
    assert.ok(!hasStaleValue(src, stale), `stale viewport value ${stale} still in the active config`);
  }
});

test('CLAUDE.md documents the same numbers the config implements', () => {
  const doc = join(REPO, '.claude', 'CLAUDE.md');
  if (!existsSync(doc)) return;
  const src = readFileSync(doc, 'utf-8');
  for (const [label, v] of Object.entries(SHAPES)) {
    assert.match(src, new RegExp(`${v.width}x${v.height}`),
      `CLAUDE.md must state the ${label} viewport (${v.width}x${v.height})`);
  }
});

// The add-test-workflow skill offers the viewport list to the user. A name the
// config supports but the skill never offers is unreachable; a name the skill
// offers but the config rejects generates a cell that throws at config load.
// Scoped to the Step 4b OPTION TABLES, not the whole file. A plain
// `src.includes('wide')` passed even with "Wide desktop" deleted from Q1,
// because the name survived in the explanatory prose below it — so the check
// proved nothing about whether a user can actually pick the viewport.
test('the add-test-workflow skill offers every viewport as a selectable option', () => {
  const skill = join(REPO, '.claude', 'skills', 'add-test-workflow', 'SKILL.md');
  if (!existsSync(skill)) return;
  const src = readFileSync(skill, 'utf-8');
  const start = src.indexOf('## Step 4b');
  const end = src.indexOf('## Step 5');
  assert.ok(start !== -1 && end > start, 'Step 4b section not found in the skill');
  const section = src.slice(start, end);

  for (const [label, v] of Object.entries(SHAPES)) {
    const row = new RegExp(
      `^\\|[^|\\n]*\\|\\s*\`${label}\`\\s*\\|[^|\\n]*${v.width}x${v.height}`, 'm');
    assert.match(section, row,
      `"${label}" is not offered as an option row carrying its ${v.width}x${v.height} `
      + "in the skill's Step 4b tables — a viewport the skill never offers is unreachable");
  }
});

// --- the predicates themselves ---------------------------------------------

test('the parser reads a whole map, and a longer number is not a match', () => {
  assert.deepEqual(
    parseViewports("const V = { mobile: { width: 414, height: 896 } };"),
    { mobile: { width: 414, height: 896 } });
  assert.deepEqual(
    parseViewports("const V = { mobile: { width: 4140, height: 8960 } };"),
    { mobile: { width: 4140, height: 8960 } },
    '4140x8960 must be read as itself, never as 414x896');
});

test('the parser keeps names and shapes paired, so a swap is visible', () => {
  const swapped = parseViewports(
    "const V = { wide: { width: 768, height: 1024 }, ipad: { width: 1920, height: 1080 } };");
  assert.deepEqual(swapped, {
    wide: { width: 768, height: 1024 },
    ipad: { width: 1920, height: 1080 },
  });
  assert.notDeepEqual(swapped, {
    wide: { width: 1920, height: 1080 },
    ipad: { width: 768, height: 1024 },
  }, 'a swap must not compare equal to the correct mapping');
});

test('the parser captures the mobile flag when the config declares one', () => {
  assert.deepEqual(
    parseViewports("const V = { ipad: { width: 768, height: 1024, mobile: true } };"),
    { ipad: { width: 768, height: 1024, mobile: true } });
});

test('numbers in comments are not configuration', () => {
  assert.ok(!hasStaleValue('// the old value was 390x844, replaced\nconst w = 414;', '390'));
  assert.ok(!hasStaleValue('/* 412x839 came from Pixel 7 */\nconst w = 414;', '412'));
  assert.ok(hasStaleValue('const w = 390;', '390'), 'a live 390 must still be caught');
});

test('a URL is not mistaken for a comment', () => {
  // `//` inside https:// must not truncate the line and hide a stale value.
  assert.ok(hasStaleValue("const u = 'https://x.test/390'; const w = 390;", '390'));
});
