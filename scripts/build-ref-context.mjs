#!/usr/bin/env node
// Resolves what was DEPLOYED on the site under test, as one line for the TestLedger
// publisher's `ref-context` input — shown as "Release" on the run's
// Environment card (testledger #114/#116). Answers the triage question the old
// TestLedger answered with its RELEASE INFO block: "which PR was on staging when
// these tests ran?"
//
// The Jobs sites self-report at <base>/release.txt as KEY=VALUE lines.
// Staging carries the full block (CHANGE_TITLE, CHANGE_URL, GIT_COMMIT, ...);
// prod carries only GIT_COMMIT + START_TIME. Label shapes:
//   staging:  PR #9265 · JOBS12217 TATC Company Page company name changes...
//   prod:     deploy 6d18157 · 2026-09-22
//
// A site without the file, an unreachable site, or an unset/unknown tenant all
// produce an EMPTY label, never a failure — release info is additive, like all
// reporting. The publisher treats an empty ref-context as absent.
//
// Inputs (env):
//   TENANT            tenant slug, e.g. staging / prod-gh / bm
//   <SLUG>_BASE_URL   per-tenant override ('-' in the slug maps to '_'),
//                     beats tenants.json — same resolution as the runner
//                     config and post-cell-summary.mjs, in that order
// Output: `label=<one line>` on stdout (GITHUB_OUTPUT shape).

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const MAX_LABEL = 150;

function resolveBaseUrl(tenant) {
  if (!tenant) return null;
  const envKey = `${tenant.toUpperCase().replace(/-/g, '_')}_BASE_URL`;
  if (process.env[envKey]) return process.env[envKey];
  const tenantsPath = join(process.cwd(), 'tenants.json');
  if (!existsSync(tenantsPath)) return null;
  try {
    const tenants = JSON.parse(readFileSync(tenantsPath, 'utf-8'));
    return tenants[tenant] ?? null;
  } catch {
    return null;
  }
}

function parseReleaseTxt(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function buildLabel(rel) {
  const title = (rel.CHANGE_TITLE || '').replace(/\s+/g, ' ').trim();
  const pr = /\/pull\/(\d+)/.exec(rel.CHANGE_URL || '');
  if (title) return truncate(pr ? `PR #${pr[1]} · ${title}` : title);
  const commit = (rel.GIT_COMMIT || '').slice(0, 7);
  if (commit) {
    const day = (rel.START_TIME || '').slice(0, 10);
    return truncate(day ? `deploy ${commit} · ${day}` : `deploy ${commit}`);
  }
  return '';
}

function truncate(s) {
  return s.length <= MAX_LABEL ? s : `${s.slice(0, MAX_LABEL - 1)}…`;
}

async function main() {
  const base = resolveBaseUrl((process.env.TENANT || '').trim());
  let label = '';
  if (base) {
    try {
      // Relative resolution, not '/release.txt': an absolute path would discard
      // a path prefix in the base URL (https://host/app -> https://host/...),
      // silently losing the label for path-prefixed environments.
      const withSlash = base.endsWith('/') ? base : `${base}/`;
      const res = await fetch(new URL('release.txt', withSlash), {
        signal: AbortSignal.timeout(10_000),
        redirect: 'follow',
      });
      // Some setups serve the homepage for unknown paths instead of a 404 —
      // an HTML body has no KEY=VALUE lines, so buildLabel comes back empty.
      if (res.ok) label = buildLabel(parseReleaseTxt(await res.text()));
    } catch {
      // unreachable site = no label, deliberately not an error
    }
  }
  // GITHUB_OUTPUT is line-oriented: the label must stay a single line.
  console.log(`label=${label.replace(/[\r\n]+/g, ' ')}`);
}

await main();
