// Regression tests for the release-under-test resolver (viewer "Release" field).
//
//     node --test scripts/
//
// node:test, zero dependencies. Each test spins a throwaway HTTP server acting
// as the site under test and runs the real script against it — the fetch path,
// the parsing and the label shapes are all exercised for real.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath, NOT URL.pathname: on Windows .pathname yields "/C:/...",
// which node resolves against the cwd into a doubled drive letter.
const SCRIPT = fileURLToPath(new URL('./build-ref-context.mjs', import.meta.url));

const STAGING_RELEASE = `GIT_COMMIT=5f8a75f513becdb3e18e11bd1b3b2db1ccd59817
BUILD_URL=https://github.com/RingierIMU/ritdu-jobs/actions/runs/35735817094
CHANGE_AUTHOR=heshamelmasry77
CHANGE_TITLE=JOBS12217 TATC Company Page  company name changes to the SEO title after saving the admin form
CHANGE_URL=https://github.com/RingierIMU/ritdu-jobs/pull/9265
IMAGE_TAG=pr-9265-20260922134902
START_TIME=2026-09-23T12:33:15Z`;

const PROD_RELEASE = `GIT_COMMIT=6d18157f5930429edcbf26fffd1590bc6f43ec1f
START_TIME=2026-09-22T10:06:31Z`;

// Serves `body` at /release.txt (or `status` for every path), runs the script
// with TENANT resolving to that server, returns the label line.
async function runAgainst({ body, status = 200 }) {
  const server = createServer((req, res) => {
    if (req.url === '/release.txt' && body !== undefined) {
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end(status === 200 ? body : 'nope');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  // Empty cwd: no tenants.json, so resolution must come from the env override.
  const dir = mkdtempSync(join(tmpdir(), 'refctx-test-'));
  try {
    // Async exec, NOT execFileSync: the throwaway server lives in THIS process,
    // and a sync child would block the event loop the server needs to answer —
    // the child's fetch would just time out to an empty label.
    const { stdout } = await execFileAsync('node', [SCRIPT], {
      cwd: dir,
      encoding: 'utf-8',
      env: { ...process.env, TENANT: 'staging-gh', STAGING_GH_BASE_URL: `http://127.0.0.1:${port}` },
    });
    const m = /^label=(.*)$/m.exec(stdout);
    assert.ok(m, `no label line in: ${stdout}`);
    return m[1];
  } finally {
    rmSync(dir, { recursive: true, force: true });
    server.close();
  }
}

test('staging block becomes "PR #n · title" with whitespace collapsed', async () => {
  const label = await runAgainst({ body: STAGING_RELEASE });
  assert.equal(
    label,
    'PR #9265 · JOBS12217 TATC Company Page company name changes to the SEO title after saving the admin form',
  );
});

test('prod block (no PR info) becomes "deploy <short-commit> · <day>"', async () => {
  const label = await runAgainst({ body: PROD_RELEASE });
  assert.equal(label, 'deploy 6d18157 · 2026-09-22');
});

test('a very long title truncates to 150 chars with an ellipsis', async () => {
  const label = await runAgainst({
    body: `CHANGE_TITLE=${'word '.repeat(60)}end\nCHANGE_URL=https://github.com/x/y/pull/1`,
  });
  assert.equal(label.length, 150);
  assert.ok(label.endsWith('…'));
  assert.ok(label.startsWith('PR #1 · word'));
});

test('missing release.txt (404) produces an empty label, exit 0', async () => {
  const label = await runAgainst({ body: undefined });
  assert.equal(label, '');
});

test('an HTML body (site serves homepage for unknown paths) produces an empty label', async () => {
  const label = await runAgainst({ body: '<!doctype html><html><body>JOBS12217 banner</body></html>' });
  assert.equal(label, '');
});

test('unreachable site produces an empty label, exit 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'refctx-test-'));
  try {
    const stdout = execFileSync('node', [SCRIPT], {
      cwd: dir,
      encoding: 'utf-8',
      // A TEST-NET address nothing answers on; the 10s fetch timeout still
      // bounds the worst case if a middlebox black-holes it.
      env: { ...process.env, TENANT: 'staging', STAGING_BASE_URL: 'http://127.0.0.1:9' },
    });
    assert.match(stdout, /^label=$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no TENANT at all produces an empty label, exit 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'refctx-test-'));
  try {
    const env = { ...process.env };
    delete env.TENANT;
    const stdout = execFileSync('node', [SCRIPT], { cwd: dir, encoding: 'utf-8', env });
    assert.match(stdout, /^label=$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a base URL with a path prefix keeps the prefix when fetching release.txt', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/app/release.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(PROD_RELEASE);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const dir = mkdtempSync(join(tmpdir(), 'refctx-test-'));
  try {
    const { stdout } = await execFileAsync('node', [SCRIPT], {
      cwd: dir,
      encoding: 'utf-8',
      env: { ...process.env, TENANT: 'staging', STAGING_BASE_URL: `http://127.0.0.1:${port}/app` },
    });
    const m = /^label=(.*)$/m.exec(stdout);
    assert.equal(m[1], 'deploy 6d18157 · 2026-09-22');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    server.close();
  }
});
