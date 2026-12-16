// Regression tests for the TestLedger artifact manifest builder.
//
//     node --test scripts/
//
// node:test, zero dependencies — this repo pins npm 10.9.8 and adding a test
// framework would mean regenerating the lockfile.
//
// The expected keys below are not invented: they were produced by running the
// real PHP from testledger (ParsedCase::externalKey) over the same inputs. If a
// case here ever disagrees with the server, artifacts silently detach from
// their tests and land at run level — a failure mode with no error message,
// which is exactly why it needs tests rather than eyeballing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// fileURLToPath, NOT URL.pathname: on Windows .pathname yields "/C:/...",
// which node resolves against the cwd into a doubled drive letter and every
// test dies MODULE_NOT_FOUND. generate-failed-rerun.test.mjs already does this.
const SCRIPT = fileURLToPath(new URL('./build-artifact-manifest.mjs', import.meta.url));

// Runs the builder in a throwaway directory and returns its manifest + stdout.
function run({ junit, files = [], artifactDirs }) {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
  try {
    if (junit !== undefined) writeFileSync(join(dir, 'junit.xml'), junit);
    for (const f of files) {
      const full = join(dir, f);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, 'x');
    }
    const stdout = execFileSync('node', [SCRIPT], {
      cwd: dir,
      encoding: 'utf-8',
      env: { ...process.env, ARTIFACT_DIRS: artifactDirs ?? 'cypress/screenshots,test-results' },
    });
    const manifest = JSON.parse(
      // readFileSync, not execFileSync('cat', ...): cat is not a Windows
      // executable - a clean PowerShell/cmd setup gets ENOENT even though
      // Git-Bash machines mask it.
      readFileSync(join(dir, 'artifact-manifest.json'), 'utf-8'),
    );
    return { manifest, stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CYPRESS_JUNIT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="Cypress">
  <testsuite name="Root Suite" file="cypress/e2e/smoke/page-title.cy.js"></testsuite>
  <testsuite name="home page">
    <testcase name="home page shows the expected title" classname="shows the expected title">
      <failure message="boom"/>
    </testcase>
    <testcase name="home page loads without console errors" classname="loads without console errors"/>
  </testsuite>
</testsuites>`;

const PLAYWRIGHT_JUNIT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="">
  <testsuite name="smoke/page-title.spec.ts">
    <testcase name="home page › shows title" classname="smoke/page-title.spec.ts">
      <failure message="boom"/>
    </testcase>
  </testsuite>
</testsuites>`;

test('cypress: screenshot attaches to its test with the server key shape', () => {
  const { manifest } = run({
    junit: CYPRESS_JUNIT,
    files: ['cypress/screenshots/smoke/page-title.cy.js/home page shows the expected title (failed).png'],
  });
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0].test, 'home page::home page shows the expected title');
  assert.equal(manifest[0].kind, 'screenshot');
});

test('playwright: screenshot and trace both attach, kinds inferred from extension', () => {
  const { manifest } = run({
    junit: PLAYWRIGHT_JUNIT,
    files: [
      'test-results/smoke-page-title-home-page-shows-title-chromium/test-failed-1.png',
      'test-results/smoke-page-title-home-page-shows-title-chromium/trace.zip',
    ],
  });
  assert.equal(manifest.length, 2);
  for (const e of manifest) assert.equal(e.test, 'smoke/page-title.spec.ts::home page › shows title');
  assert.deepEqual(manifest.map((e) => e.kind).sort(), ['screenshot', 'trace']);
});

test('an unrelated artifact is declined rather than mis-attributed', () => {
  const { manifest, stdout } = run({
    junit: CYPRESS_JUNIT,
    files: ['cypress/screenshots/smoke/page-title.cy.js/some unrelated debug shot.png'],
  });
  assert.equal(manifest.length, 0);
  assert.match(stdout, /Attached to the run instead/);
});

// PHP's strtolower() is byte-wise: it lowercases A-Z and leaves "É" alone.
// JS toLowerCase() would fold it to "é" and miss the key entirely. Expected
// value below came from running the real PHP.
test('non-ASCII titles: lowercasing matches PHP strtolower, not toLowerCase', () => {
  const junit = `<testsuites><testsuite name="Página inicial">
    <testcase name="Página inicial ÉCHEC Test ok" classname="ÉCHEC Test"/>
  </testsuite></testsuites>`;
  const { manifest } = run({
    junit,
    files: ['cypress/screenshots/spec.cy.js/Página inicial ÉCHEC Test ok (failed).png'],
  });
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0].test, 'página inicial::página inicial Échec test ok');
  assert.ok(!manifest[0].test.includes('échec'), 'É must survive lowercasing, as it does server-side');
});

test('XML entities decode, including hex and astral code points', () => {
  const junit = `<testsuites><testsuite name="s">
    <testcase name="a &amp; b &#233; &#x1F600; &quot;q&quot;" classname="c"/>
  </testsuite></testsuites>`;
  const { manifest, stdout } = run({ junit, files: [] });
  assert.equal(manifest.length, 0);
  assert.match(stdout, /JUnit cases: 1/);
});

test('classname is the suite fallback only when no named testsuite wraps the case', () => {
  const junit = `<testsuites>
    <testsuite name="">
      <testcase name="bare title" classname="the/spec/file.ts"/>
    </testsuite>
  </testsuites>`;
  const { manifest } = run({
    junit,
    files: ['test-results/bare-title/test-failed-1.png'],
  });
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0].test, 'the/spec/file.ts::bare title');
});

test('a self-closing testsuite does not corrupt the ancestor stack', () => {
  const junit = `<testsuites>
    <testsuite name="empty one" />
    <testsuite name="real one">
      <testcase name="real one does a thing" classname="does a thing"/>
    </testsuite>
  </testsuites>`;
  const { manifest } = run({
    junit,
    files: ['cypress/screenshots/s.cy.js/real one does a thing (failed).png'],
  });
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0].test, 'real one::real one does a thing');
});

test('whitespace in titles collapses exactly as the server collapses it', () => {
  const junit = `<testsuites><testsuite name="a   b">
    <testcase name="c\t\td   e" classname="x"/>
  </testsuite></testsuites>`;
  const { manifest } = run({
    junit,
    files: ['cypress/screenshots/s.cy.js/c d e (failed).png'],
  });
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0].test, 'a b::c d e');
});

test('no junit.xml still writes a valid empty manifest', () => {
  const { manifest } = run({ junit: undefined, files: [] });
  assert.deepEqual(manifest, []);
});

test('no artifacts at all writes a valid empty manifest', () => {
  const { manifest } = run({ junit: CYPRESS_JUNIT, files: [] });
  assert.deepEqual(manifest, []);
});

// The live bug (jobs-tatc run 1465): a test whose title is a word-subset of a
// sibling's ties with it at ratio 1.0 on the sibling's artifacts, and document
// order broke the tie — "Post a Standard Job WF" sorts before "Post a Standard
// Job without credit WF", so the WRONG test won, deterministically. The more
// specific title (more matched words) must win the tie.
test('subset-title sibling cannot steal the more specific test artifacts', () => {
  const junit = `<testsuites>
    <testsuite name="Employer - Post Jobs">
      <testcase name="Post a Standard Job WF" classname="a"/>
      <testcase name="Post a Standard Job without credit WF" classname="b">
        <failure message="boom"/>
      </testcase>
    </testsuite>
  </testsuites>`;
  const { manifest } = run({
    junit,
    files: [
      'cypress/screenshots/Post_a_Standard_Job_without_credit_WF.cy.js/Employer - Post Jobs -- Post a Standard Job without credit WF (failed).png',
    ],
  });
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0].test, 'employer - post jobs::post a standard job without credit wf');
});

test('a video named only by its spec file also lands on the specific sibling', () => {
  const junit = `<testsuites>
    <testsuite name="Employer - Post Jobs">
      <testcase name="Post a Standard Job WF" classname="a"/>
      <testcase name="Post a Standard Job without credit WF" classname="b">
        <failure message="boom"/>
      </testcase>
    </testsuite>
  </testsuites>`;
  const { manifest } = run({
    junit,
    files: ['cypress/videos/Post_a_Standard_Job_without_credit_WF.cy.js.mp4'],
    artifactDirs: 'cypress/videos',
  });
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0].test, 'employer - post jobs::post a standard job without credit wf');
  assert.equal(manifest[0].kind, 'video');
});

test('an exact tie between two different tests declines rather than guesses', () => {
  const junit = `<testsuites>
    <testsuite name="Suite A"><testcase name="does a thing" classname="x"/></testsuite>
    <testsuite name="Suite B"><testcase name="does a thing" classname="y"/></testsuite>
  </testsuites>`;
  const { manifest, stdout } = run({
    junit,
    files: ['cypress/screenshots/s.cy.js/does a thing (failed).png'],
  });
  assert.equal(manifest.length, 0);
  assert.match(stdout, /Attached to the run instead/);
});
