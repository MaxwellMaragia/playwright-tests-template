#!/usr/bin/env node
// Per-cell Slack reporter for the (suite × tenant) scheduled workflows.
// Posts a single message summarising one Playwright run for one tenant.
//
// Inputs (env):
//   Slack destination — two supported setups, resolved in this order:
//     SLACK_WEBHOOK_URL                 an explicit per-repo secret. Wins if
//                                       present: someone chose that
//                                       destination deliberately, and it may
//                                       be somewhere the shared bot cannot
//                                       reach.
//     SLACK_BOT_TOKEN + SLACK_CHANNEL   the default for new repos.
//                                       SLACK_CHANNEL (e.g. "#qa-alerts") is
//                                       the ONLY thing a QA engineer sets, as
//                                       a repo variable; the token is mapped
//                                       in the workflow from the GitHub secret
//                                       SLACK_BOT_TOKEN.
//   See scripts/lib/slack.mjs.
//   SUITE              required — e.g. "seo" or "priority"
//   TENANT             required — a key of tenants.json, e.g. "t1"
//   RESULTS_PATH       default "results.json" — Playwright JSON reporter output
//   RUN_URL            optional — link to the GitHub Actions run
//   TESTLEDGER_RUN_URL      optional — link to this run in TestLedger, from the
//                                 publisher's `testledger-run-url` output
//   TESTLEDGER_OUTCOME      optional — `steps.<publish>.outcome` for the TestLedger
//                                 publish step. TestLedger is the only report
//                                 destination and its publish step is
//                                 continue-on-error, so without this a failed
//                                 publish is indistinguishable from a normal
//                                 run — the message just quietly lacks its
//                                 VIEW IN TESTLEDGER link. Unset means "the
//                                 workflow does not wire it" and stays silent.
//   RUN_TIMESTAMP      optional — ISO timestamp of the run

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { postSlack, slackConfigError } from './lib/slack.mjs';

const SUITE = process.env.SUITE;
const TENANT = process.env.TENANT;
const RESULTS_PATH = process.env.RESULTS_PATH || 'results.json';
const RUN_URL = process.env.RUN_URL || '';
// TestLedger run detail page, from the publisher's `testledger-run-url` output — the
// only report link in the message. Empty when the publish step was skipped or
// the publisher errored, in which case the links line simply omits it.
const TESTLEDGER_RUN_URL = process.env.TESTLEDGER_RUN_URL || '';
const TESTLEDGER_OUTCOME = process.env.TESTLEDGER_OUTCOME || '';
// 'success' and '' are the quiet cases — '' meaning the workflow does not wire
// the outcome through, so we must not invent a warning for it. Anything else
// means no linkable TestLedger run came out of this cell:
//   failure   the publisher or TestLedger itself errored
//   skipped   the step never ran. On cells gated behind the JUnit guard that
//             is what "the run produced no results" looks like.
//   cancelled the job was killed before the step.
const TESTLEDGER_FAILED = TESTLEDGER_OUTCOME === 'failure';
const TESTLEDGER_SKIPPED = TESTLEDGER_OUTCOME === 'skipped' || TESTLEDGER_OUTCOME === 'cancelled';
// Published fine but handed back no URL, so a run exists in TestLedger that we
// cannot link to. Detected from the empty URL rather than a second outcome,
// which catches every cause — including a publisher that exits 0 having
// written nothing to its output.
const TESTLEDGER_LINK_MISSING = TESTLEDGER_OUTCOME === 'success' && !TESTLEDGER_RUN_URL;
const RUN_TIMESTAMP = process.env.RUN_TIMESTAMP || new Date().toISOString();
const configError = slackConfigError();
if (configError) {
  console.error(`Cannot post to Slack: ${configError}`);
  process.exit(1);
}
if (!SUITE || !TENANT) {
  console.error('SUITE and TENANT env vars are required.');
  process.exit(1);
}

const cellName = `${SUITE}-${TENANT}`;

// Mirror playwright.config.ts resolution: <TENANT>_BASE_URL env override
// wins, else fall back to tenants.json. Used in the all-green headline so
// the Slack message names the URL the cell ran against.
function resolveBaseUrl(tenant) {
  // '-' maps to '_' (GitHub variable names cannot contain hyphens) —
  // identical to the runner config's transform.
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

const baseUrl = resolveBaseUrl(TENANT);

// Suite-aware all-green description. Falls back to "all green" if we can't
// resolve the base URL — never silently misreport.
function allGreenHeadline() {
  if (!baseUrl) return 'all green';
  if (SUITE === 'seo') return `SEO tests for ${baseUrl}`;
  if (SUITE === 'priority') return `High priority tests on ${baseUrl}`;
  return `${SUITE} tests on ${baseUrl}`;
}

function* walkSpecs(suite) {
  for (const spec of suite.specs ?? []) yield spec;
  for (const child of suite.suites ?? []) yield* walkSpecs(child);
}

const FAILED_STATUSES = new Set(['failed', 'timedOut', 'interrupted']);

function classifyTest(test) {
  const results = test.results ?? [];
  if (results.length === 0) return 'skipped';
  const lastStatus = results[results.length - 1].status;
  const everFailed = results.some((r) => FAILED_STATUSES.has(r.status));
  if (FAILED_STATUSES.has(lastStatus)) return 'failed';
  if (lastStatus === 'skipped') return 'skipped';
  if (everFailed) return 'flaky';
  return 'passed';
}

// Slack section mrkdwn caps at 3000 chars. Truncate defensively at 2500 and
// drop a follow-up section with the full message if needed (parse error
// messages can be hundreds of chars). We use section instead of header
// because header blocks only accept plain_text — no clickable links.
const SECTION_MRKDWN_SAFE_MAX = 2500;

function truncate(s, max) {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

// Build the bold primary line. For the all-green case with a known base URL,
// embed the URL as a clickable mrkdwn link. For failed/flaky/degenerate
// cases, just bold the cellName + headline.
function buildPrimaryText(headline, isAllGreenWithUrl) {
  if (!isAllGreenWithUrl) return `*${cellName}* — ${headline}`;
  const link = `<${baseUrl}|${baseUrl}>`;
  if (SUITE === 'seo') return `*${cellName}* — SEO tests for ${link}`;
  if (SUITE === 'priority') return `*${cellName}* — High priority tests on ${link}`;
  return `*${cellName}* — ${SUITE} tests on ${link}`;
}

// postSlack lives in scripts/lib/slack.mjs. It disables link-unfurling on
// every payload, so cells whose tenant URL has rich OG tags don't render a
// preview card under the message — keeps every cell's post visually
// consistent.

function buildLinksLine() {
  const parts = [`Run: \`${RUN_TIMESTAMP}\``];
  if (RUN_URL) parts.push(`<${RUN_URL}|run details>`);
  if (TESTLEDGER_RUN_URL) parts.push(`<${TESTLEDGER_RUN_URL}|VIEW IN TESTLEDGER>`);
  return parts.join(' · ');
}

// Report-availability notice, rendered as its own context block under the links
// so it groups with run metadata instead of the result summary.
//
// TestLedger is the ONLY report destination, and its publish step is
// continue-on-error precisely so a reporting outage cannot fail a cell. The
// cost of that choice is silence: a failed publish removes the VIEW IN TESTLEDGER
// link and changes nothing else, so the message looks like every other run
// minus one link nobody notices is missing. This is the line that makes it
// visible. Four states:
//   1. TESTLEDGER_FAILED       → publisher errored; no TestLedger run for this run.
//   2. TESTLEDGER_SKIPPED      → step never ran, usually because the run produced
//                           no results to publish.
//   3. TESTLEDGER_LINK_MISSING → published, but no run URL came back — the run is
//                           in TestLedger, we just cannot link straight to it.
//   4. otherwise          → null. On the happy path the VIEW IN TESTLEDGER link in
//                           buildLinksLine() IS the report access, so an extra
//                           line would just be noise.
function buildReportStatusBlock() {
  let text = null;
  if (TESTLEDGER_FAILED) {
    text = ':warning: *TestLedger publish failed* — no report for this run. The test result above still stands; check the publish step in the workflow logs.';
  } else if (TESTLEDGER_SKIPPED) {
    text = `:warning: *Nothing published to TestLedger* (\`${TESTLEDGER_OUTCOME}\`) — the publish step did not run, usually because this run produced no results.`;
  } else if (TESTLEDGER_LINK_MISSING) {
    text = ':warning: *TestLedger link unavailable* — the publish succeeded but returned no run URL, so this run is in TestLedger without a direct link. Check the publish step in the workflow logs.';
  }
  if (!text) return null;
  return { type: 'context', elements: [{ type: 'mrkdwn', text }] };
}

// When the parent cell has at least one failure, the workflow_run listener
// (.github/workflows/generate-failed-rerun.yml) auto-creates a sibling
// failed-<cell>.yml workflow that reruns only the failing specs. Append a
// link to that workflow's run page so devs can trigger the rerun in one
// click from this Slack message.
//
// Skipped when:
//   - SUITE starts with `failed-`  — we're posting from inside the
//     failed-* workflow itself; linking back to ourselves would be confusing.
//   - GITHUB_REPOSITORY is unset   — running outside GitHub Actions
//     (e.g. local debug); no deterministic URL.
//   - failedCount === 0            — no listener trigger, no workflow generated.
//
// The link 404s for the first ~1-2 minutes after this message lands (the
// listener runs in parallel and takes a moment to commit failed-<cell>.yml
// to main). The "ready ~1 min after this message" hint sets that expectation.
function buildFailedRerunBlock(failedCount) {
  if (failedCount === 0) return null;
  if (SUITE && SUITE.startsWith('failed-')) return null;
  // Opt-out for runs no listener watches. generate-failed-rerun.yml triggers
  // on the scheduled cells only, so an on-demand run has no failed-<cell>.yml
  // and this link would be a guaranteed 404.
  if (process.env.SHOW_RERUN_LINK === 'false') return null;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) return null;
  const url = `https://github.com/${repo}/actions/workflows/failed-${cellName}.yml`;
  const text = `:repeat: <${url}|Rerun just these failures> _(workflow ready ~1 min after this message)_`;
  return { type: 'context', elements: [{ type: 'mrkdwn', text }] };
}

function postDegenerate(emoji, headline) {
  const safeHeadline = truncate(headline, SECTION_MRKDWN_SAFE_MAX);
  const blocks = [
    { type: 'section', text: { type: 'mrkdwn', text: `*${cellName}* — ${safeHeadline}` } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: `${emoji} ${buildLinksLine()}` }] },
  ];
  const statusBlock = buildReportStatusBlock();
  if (statusBlock) blocks.push(statusBlock);
  if (headline !== safeHeadline) {
    // Preserve the full message (e.g. JSON parse error) below the primary
    // line so truncation doesn't hide the underlying cause.
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `_Full message:_ \`${headline}\`` },
    });
  }
  return postSlack({ text: `${emoji} ${cellName} — ${safeHeadline}`, blocks });
}

if (!existsSync(RESULTS_PATH)) {
  // Job likely crashed before Playwright wrote the JSON reporter output.
  // Don't double-fail the workflow — the test step already set its own outcome.
  const res = await postDegenerate(':grey_question:', 'no results.json (job likely crashed before reporting)');
  if (!res.ok) {
    console.error(`Slack post failed: ${res.error}`);
    process.exit(1);
  }
  console.log('Slack post OK (degenerate: no results.json).');
  process.exit(0);
}

let data;
try {
  data = JSON.parse(readFileSync(RESULTS_PATH, 'utf-8'));
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  const res = await postDegenerate(':grey_question:', `parse error in ${RESULTS_PATH}: ${message}`);
  if (!res.ok) {
    console.error(`Slack post failed: ${res.error}`);
    process.exit(1);
  }
  console.log('Slack post OK (degenerate: parse error).');
  process.exit(0);
}

const stats = data.stats ?? {};
const expected = stats.expected ?? 0;
const skipped = stats.skipped ?? 0;
const unexpected = stats.unexpected ?? 0;

const failed = [];
const flaky = [];
for (const suite of data.suites ?? []) {
  for (const spec of walkSpecs(suite)) {
    for (const test of spec.tests ?? []) {
      const klass = classifyTest(test);
      const ref = { file: spec.file, title: spec.title };
      if (klass === 'failed') failed.push(ref);
      else if (klass === 'flaky') flaky.push(ref);
    }
  }
}

// Include flaky so an all-flaky run isn't misreported as "0 collected".
// Use stats.flaky when Playwright provides it, else fall back to the walked
// list — both agree in practice on Playwright >= 1.34.
const totalCollected = expected + skipped + unexpected + (stats.flaky ?? flaky.length);
if (totalCollected === 0) {
  // Surfaces a regression where the directory args become wrong (e.g. someone
  // renames a folder). Flip the cell red so it's visible.
  const res = await postDegenerate(':grey_question:', '0 tests collected — directory paths may be wrong');
  if (!res.ok) {
    console.error(`Slack post failed: ${res.error}`);
    process.exit(1);
  }
  console.log('Slack post OK (degenerate: 0 collected). Failing the step.');
  process.exit(1);
}

// Playwright's stats.expected is "passed first try". Flakies (failed-then-
// passed-on-retry) are counted separately by Playwright (>=1.34) under
// stats.flaky and don't appear in expected. So passed === stats.expected.
const passed = expected;
const failedCount = failed.length;
const flakyCount = flaky.length;

let emoji;
let headline;
let isAllGreenWithUrl = false;
if (failedCount > 0) {
  emoji = ':rotating_light:';
  headline = `${failedCount} failed`;
} else if (flakyCount > 0) {
  emoji = ':warning:';
  headline = `${flakyCount} flaky`;
} else {
  emoji = ':white_check_mark:';
  headline = allGreenHeadline();
  isAllGreenWithUrl = Boolean(baseUrl);
}

const countsLine = [
  `${passed} passed`,
  failedCount ? `*${failedCount} failed*` : '0 failed',
  `${flakyCount} flaky`,
  `${skipped} skipped`,
].join(' · ');

// Section block (mrkdwn) instead of header (plain_text) so the URL renders
// as an actual clickable link in the all-green case. Bold the cellName via
// mrkdwn `*…*` to keep the visual weight close to a header.
const primaryText = truncate(buildPrimaryText(headline, isAllGreenWithUrl), SECTION_MRKDWN_SAFE_MAX);
const blocks = [
  { type: 'section', text: { type: 'mrkdwn', text: primaryText } },
  { type: 'context', elements: [{ type: 'mrkdwn', text: `${emoji} ${buildLinksLine()}` }] },
];
const statusBlock = buildReportStatusBlock();
if (statusBlock) blocks.push(statusBlock);
blocks.push({ type: 'section', text: { type: 'mrkdwn', text: countsLine } });

if (failedCount > 0) {
  const lines = [];
  for (const f of failed.slice(0, 10)) lines.push(`• \`${f.file}\` — ${f.title}`);
  if (failedCount > 10) lines.push(`…and ${failedCount - 10} more failed`);
  blocks.push({ type: 'divider' });
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Failures:*\n${lines.join('\n')}` } });
  const rerunBlock = buildFailedRerunBlock(failedCount);
  if (rerunBlock) blocks.push(rerunBlock);
}

if (flakyCount > 0) {
  const lines = [];
  for (const f of flaky.slice(0, 5)) lines.push(`• \`${f.file}\` — ${f.title}`);
  if (flakyCount > 5) lines.push(`…and ${flakyCount - 5} more flaky`);
  blocks.push({ type: 'divider' });
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Flaky (passed on retry):*\n${lines.join('\n')}` } });
}

const res = await postSlack({ text: `${emoji} ${cellName} — ${headline}`, blocks });
if (!res.ok) {
  console.error(`Slack post failed: ${res.error}`);
  process.exit(1);
}
console.log(`Slack post OK (${headline}).`);
