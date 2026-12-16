#!/usr/bin/env node
// Generator for ephemeral failed-<cell>.yml workflows.
// Triggered by .github/workflows/generate-failed-rerun.yml's workflow_run listener.
//
// Inputs (env):
//   PARENT_WORKFLOW_NAME   e.g. "smoke-bm-tests"
//   PARENT_RUN_ID          numeric ID for traceability
//   RESULTS_PATH           default "results.json"
//   DRY_RUN                if "true", print rendered YAML, do not write or commit
//   SKIP_COMMIT            if "true", write the file but skip git ops (for local testing)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadTenantSlugs, parentRegex } from './lib/rerun-parent.mjs';

const PARENT = process.env.PARENT_WORKFLOW_NAME;
const RUN_ID = process.env.PARENT_RUN_ID;
const RESULTS_PATH = process.env.RESULTS_PATH || 'results.json';
const DRY_RUN = process.env.DRY_RUN === 'true';
const SKIP_COMMIT = process.env.SKIP_COMMIT === 'true';

if (!PARENT) {
  console.error('PARENT_WORKFLOW_NAME env var is required.');
  process.exit(1);
}

// Parent name is "<suite>-<viewport>-<tenant>-tests" → cell is
// "<suite>-<viewport>-<tenant>". The viewport segment is OPTIONAL only so the
// two reference cells that predate the convention (smoke-bm, smoke-brk) keep
// generating reruns; every new cell carries it. See .claude/CLAUDE.md.
//
// Group 1 must stay <suite>-<viewport> and group 2 the bare tenant: `cell` is
// built from the two below, and the template sets `SUITE: failed-<<SUITE>>` /
// `TENANT: <<PROJECT>>`, which is what makes the rerun's Slack cell name come
// out as failed-<cell>. A decorated TENANT resolves to no base URL at all.
//
// The allowlist is built by scripts/lib/rerun-parent.mjs: a fixed
// suite/viewport shape plus the tenant slugs from tenants.json. Anchored, so
// it rejects anything else — first defence against an attacker-controlled
// PARENT_WORKFLOW_NAME flowing into the rendered YAML and shell commands.
// The shape rules (the (?!failed-) lookahead, the optional viewport group,
// ipad-landscape before ipad) are documented and tested there.
let PARENT_RE;
try {
  PARENT_RE = parentRegex(loadTenantSlugs());
} catch (err) {
  console.error(`Cannot build the parent-name allowlist from tenants.json: ${err?.message ?? String(err)}`);
  process.exit(1);
}
const m = PARENT.match(PARENT_RE);
if (!m) {
  console.error(`Unrecognised parent workflow: ${PARENT}`);
  process.exit(1);
}
const [, suite, tenant] = m;
const cell = `${suite}-${tenant}`;

// Dimensions are for the log line only — playwright.config.ts is the single
// source of truth for what each name resolves to (including the isMobile and
// hasTouch pair, which has no Cypress counterpart). Kept in sync by
// scripts/viewport-contract.test.mjs.
const VIEWPORT_DIMS = {
  desktop: '1366x768',
  wide: '1920x1080',
  ipad: '768x1024',
  'ipad-landscape': '1024x768',
  mobile: '414x896',
};

// The rerun must reproduce the parent cell's viewport: a mobile cell whose
// spec failed at 414x896 tells us nothing if the rerun quietly runs at
// 1366x768. Read it off the parent workflow rather than guessing, defaulting
// to desktop when the parent predates the viewport option.
function parentViewport(parentName) {
  // PARENT is already constrained by the anchored regex above, so nothing
  // hostile reaches here today. Re-checked anyway: this function builds a
  // filesystem path from its argument, and that must hold no matter where it
  // is called from — a later refactor that moves the call above the regex
  // would otherwise turn a rename into a path traversal.
  if (!/^[A-Za-z0-9_-]+$/.test(parentName)) {
    console.error(`Refusing to read a workflow path from "${parentName}".`);
    process.exit(1);
  }
  const dir = ".github/workflows";
  const candidates = existsSync(`${dir}/${parentName}.yml`) ? [`${dir}/${parentName}.yml`] : [];
  if (candidates.length === 0) {
    console.warn(`Parent workflow file for "${parentName}" not found — defaulting the rerun to desktop.`);
    return "desktop";
  }
  const src = readFileSync(candidates[0], "utf-8");
  // Anchored at line start so `MOBILE_VIEWPORT:` cannot satisfy it — the old
  // boolean name ENDS with this one, and a stale clone still carrying it must
  // fall through to the warning below rather than half-matching.
  const m = src.match(/^\s*VIEWPORT:\s*"?([a-z-]+)"?\s*$/m);
  if (!m) {
    console.warn(`No VIEWPORT in ${candidates[0]} — defaulting the rerun to desktop.`);
    return "desktop";
  }
  // The value is read off a file and substituted into rendered YAML, so it is
  // validated rather than trusted: an unrecognised name would otherwise reach
  // the generated workflow and make the rerun throw at config load.
  if (!Object.hasOwn(VIEWPORT_DIMS, m[1])) {
    console.warn(`Unknown VIEWPORT "${m[1]}" in ${candidates[0]} — defaulting the rerun to desktop.`);
    return "desktop";
  }
  return m[1];
}
const viewport = parentViewport(PARENT);
console.log(`Rerun viewport: ${viewport} (${VIEWPORT_DIMS[viewport]})`);


// PARENT_RUN_ID comes from github.event.workflow_run.id (GitHub-controlled, numeric)
// or github.event.inputs.parent_run_id (user-controlled via workflow_dispatch).
// Reject anything that isn't a positive integer so it can't carry shell
// metacharacters into git command messages. Pairs with execFileSync below
// (argv form, no shell) — belt-and-braces.
if (!RUN_ID || !/^\d+$/.test(RUN_ID)) {
  console.error(`PARENT_RUN_ID must be a positive integer (got: ${JSON.stringify(RUN_ID)}).`);
  process.exit(1);
}

// Mirror the FAILED_STATUSES + classifyTest classifier in
// scripts/post-cell-summary.mjs (search for `FAILED_STATUSES` if line
// numbers drift). "failed" is the last-run status being
// failed/timedOut/interrupted. Flakies (passed on retry) are not
// actionable in a manual rerun, so we exclude them.
const FAILED = new Set(['failed', 'timedOut', 'interrupted']);

// Strictness depends on how the listener was triggered. On `workflow_run`
// (the automatic path), a missing results.json is a legitimate degenerate
// case — the parent crashed before Playwright wrote the JSON reporter,
// upload-artifact's `if-no-files-found: warn` left no artifact, and
// download-artifact's `continue-on-error` left us empty-handed. Exit 0 so
// the listener run goes green; there is genuinely nothing to regenerate.
//
// On `workflow_dispatch` (manual fallback), a missing results.json almost
// certainly means the user mistyped parent_workflow_name or parent_run_id,
// or picked a run whose artifact has aged out (>7-day retention). Failing
// fast surfaces the mistake instead of silently succeeding.
const STRICT = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch';

if (!existsSync(RESULTS_PATH)) {
  if (STRICT) {
    console.error(
      `::error::${RESULTS_PATH} not found. For manual dispatch, verify parent_workflow_name and parent_run_id match a recent failed run whose results-<name> artifact is still within the 7-day retention window.`,
    );
    process.exit(1);
  }
  console.log(`${RESULTS_PATH} not found — parent likely crashed before reporting. Nothing to generate.`);
  process.exit(0);
}

let data;
try {
  data = JSON.parse(readFileSync(RESULTS_PATH, 'utf-8'));
} catch (err) {
  console.error(`Cannot parse ${RESULTS_PATH}: ${err.message}`);
  process.exit(1);
}

function* walk(suite) {
  for (const spec of suite.specs ?? []) yield spec;
  for (const child of suite.suites ?? []) yield* walk(child);
}

const filters = new Set();
for (const s of data.suites ?? []) {
  for (const spec of walk(s)) {
    for (const test of spec.tests ?? []) {
      const last = test.results?.at(-1)?.status;
      if (!FAILED.has(last)) continue;
      // Prefer test.location for precision; fall back to spec.file:spec.line,
      // then to just spec.file (file-level rerun) if line is unavailable.
      const file = test.location?.file ?? spec.file;
      const line = test.location?.line ?? spec.line;
      if (!file) continue;
      filters.add(line ? `${file}:${line}` : file);
    }
  }
}

if (filters.size === 0) {
  if (STRICT) {
    console.error(
      '::error::No failing tests in results.json. Manual dispatch requires a run with at least one failure; check that parent_run_id points to a run with conclusion=failure.',
    );
    process.exit(1);
  }
  console.log('No failing tests classified — nothing to generate.');
  process.exit(0);
}

// Sort filters so re-runs that produce the same failing set render
// byte-identical YAML. Combined with the no-provenance template (run ID +
// timestamp live in the commit message and step summary, not the file
// header), identical failing sets hit the "nothing to commit" fast-path
// below instead of churning a redundant commit.
const sortedFilters = [...filters].sort();

const tmpl = readFileSync('scripts/templates/failed-rerun.yml.tmpl', 'utf-8');
const rendered = tmpl
  .replaceAll('<<CELL>>', cell)
  .replaceAll('<<SUITE>>', suite)
  .replaceAll('<<PROJECT>>', tenant)
  .replaceAll('<<VIEWPORT>>', viewport)
  .replaceAll('<<TEST_FILTERS>>', sortedFilters.join(' \\\n            '));

const target = `.github/workflows/failed-${cell}.yml`;

if (DRY_RUN) {
  console.log(`--- DRY RUN — would write ${target} (${filters.size} filter(s)) ---`);
  console.log(rendered);
  process.exit(0);
}

writeFileSync(target, rendered);
console.log(`Wrote ${target} with ${filters.size} failing spec filter(s).`);

function writeStepSummary(headline, lines) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  const body = [`### ${headline}`, '', ...lines.map((l) => `- ${l}`), ''].join('\n');
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, body, { flag: 'a' });
}

if (SKIP_COMMIT) {
  console.log('SKIP_COMMIT=true — leaving file uncommitted.');
  process.exit(0);
}

// Commit + push using the PAT (exported as the checkout token in the workflow).
// All git invocations go through execFileSync (argv form, no shell) so any
// interpolated values — target path, run ID, commit message — cannot be
// reinterpreted as shell tokens.
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
}

git('config', 'user.name', 'github-actions[bot]');
git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
git('add', target);

// If the file content is unchanged (re-running parent produced same failures),
// `git commit` would fail with "nothing to commit". Treat that as success.
try {
  git('commit', '-m', `ci(failed-rerun): generate ${target} from run ${RUN_ID}`);
} catch (err) {
  const out = String(err.stdout ?? '') + String(err.stderr ?? '');
  if (/nothing to commit/i.test(out) || /no changes added/i.test(out)) {
    console.log('No content change — skipping commit.');
    writeStepSummary(`No-op: \`${target}\` already up-to-date`, [
      `Cell: \`${cell}\``,
      `Failing specs: ${filters.size}`,
      `Parent run: ${RUN_ID}`,
    ]);
    process.exit(0);
  }
  throw err;
}

// Retry push once on rejection (concurrent listener push race).
try {
  git('push', 'origin', 'HEAD:main');
} catch {
  console.log('Push rejected — pulling and retrying once…');
  git('pull', '--rebase', 'origin', 'main');
  git('push', 'origin', 'HEAD:main');
}

console.log(`Pushed ${target} to main.`);
writeStepSummary(`Generated \`${target}\``, [
  `Cell: \`${cell}\``,
  `Failing specs: ${filters.size}`,
  `Parent run: ${RUN_ID}`,
  `Trigger: \`gh workflow run failed-${cell}.yml\``,
]);
