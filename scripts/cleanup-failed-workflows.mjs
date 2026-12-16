#!/usr/bin/env node
// Delete .github/workflows/failed-*.yml older than TTL_HOURS (default 24).
// Idempotent: safe to run on a clean repo (no-op).
//
// Inputs (env):
//   TTL_HOURS    default "24" — age threshold for deletion
//   DRY_RUN      if "true", print what would be deleted but don't delete or commit
//   SKIP_COMMIT  if "true", delete files but skip git ops (for local testing)

import { readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// All git invocations go through execFileSync (argv form, no shell). Even
// though `readdirSync` filenames are pre-filtered by the `failed-*.yml`
// regex, defence-in-depth: a malicious filename can never become a shell
// token because there is no shell.
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
}

const TTL_HOURS = parseInt(process.env.TTL_HOURS ?? '24', 10);
const DRY_RUN = process.env.DRY_RUN === 'true';
const SKIP_COMMIT = process.env.SKIP_COMMIT === 'true';

// Fail fast on a misconfigured TTL. NaN means parseInt failed (typo in the
// workflow env), in which case the loop below would silently skip every
// file. 0 or negative would mark every file stale and wipe all failed-*
// workflows on the next sweep — catastrophic for an in-flight dev rerun.
if (!Number.isFinite(TTL_HOURS) || TTL_HOURS <= 0) {
  console.error(`Invalid TTL_HOURS=${process.env.TTL_HOURS ?? '(unset)'} — must be a positive integer.`);
  process.exit(1);
}

const TTL_SEC = TTL_HOURS * 3600;

const dir = '.github/workflows';
const candidates = readdirSync(dir).filter((f) => /^failed-.+\.yml$/.test(f));

if (candidates.length === 0) {
  console.log('No failed-*.yml files present.');
  process.exit(0);
}

// Compute the stale set against whatever is currently on disk + in git.
// Factored so we can re-run it after a rebase if the push race forces us
// to re-evaluate (see push-retry block below).
function computeStale() {
  const files = readdirSync(dir).filter((f) => /^failed-.+\.yml$/.test(f));
  const result = [];
  const now = Math.floor(Date.now() / 1000);
  for (const file of files) {
    const p = `${dir}/${file}`;
    let ct;
    try {
      ct = parseInt(git('log', '-1', '--format=%ct', '--', p).trim(), 10);
    } catch (err) {
      console.error(`Cannot read git log for ${p}: ${err.message}`);
      continue;
    }
    if (!Number.isFinite(ct)) {
      console.error(`No commit history for ${p} — skipping.`);
      continue;
    }
    const ageHours = (now - ct) / 3600;
    console.log(`${file}: age=${ageHours.toFixed(1)}h`);
    if (now - ct >= TTL_SEC) result.push(p);
  }
  return result;
}

const stale = computeStale();

if (stale.length === 0) {
  console.log('Nothing to delete.');
  process.exit(0);
}

if (DRY_RUN) {
  console.log(`--- DRY RUN — would delete ${stale.length} file(s) ---`);
  for (const p of stale) console.log(`  ${p}`);
  process.exit(0);
}

for (const p of stale) {
  unlinkSync(p);
  console.log(`Deleted ${p}`);
}

function writeStepSummary(headline, lines) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  const body = [`### ${headline}`, '', ...lines.map((l) => `- ${l}`), ''].join('\n');
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, body, { flag: 'a' });
}

if (SKIP_COMMIT) {
  console.log('SKIP_COMMIT=true — leaving deletions uncommitted.');
  process.exit(0);
}

git('config', 'user.name', 'github-actions[bot]');
git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
git('add', '-u', '.github/workflows');
git('commit', '-m', `ci(cleanup): remove ${stale.length} stale failed-*.yml file(s)`);

let pushedCount = stale.length;
try {
  git('push', 'origin', 'HEAD:main');
} catch {
  // Push race: a concurrent generator pushed a new failed-*.yml in the
  // window between our staleness check and our push. We must NOT blindly
  // pull --rebase and push our deletion commit — it could delete the
  // brand-new file that's only seconds old on updated main. Instead:
  // reset to the new origin/main, re-evaluate staleness from that tree,
  // and only delete files that are STILL stale post-rebase.
  console.log('Push rejected — resetting to origin/main and re-evaluating staleness…');
  git('fetch', 'origin', 'main');
  git('reset', '--hard', 'origin/main');

  const restale = computeStale();
  if (restale.length === 0) {
    console.log('After rebase, no files are stale. Yielding to concurrent activity.');
    writeStepSummary('No-op after push race', [
      'Push was rejected by a concurrent main update.',
      'Re-evaluated staleness against fresh origin/main: nothing to delete.',
      'Will retry on next scheduled run.',
    ]);
    process.exit(0);
  }

  for (const p of restale) {
    unlinkSync(p);
    console.log(`Deleted ${p}`);
  }
  git('add', '-u', '.github/workflows');
  git(
    'commit',
    '-m',
    `ci(cleanup): remove ${restale.length} stale failed-*.yml file(s) (post-rebase)`,
  );
  git('push', 'origin', 'HEAD:main');
  pushedCount = restale.length;
}

console.log(`Pushed cleanup of ${pushedCount} file(s).`);
writeStepSummary(`Cleaned up ${pushedCount} stale failed-*.yml file(s)`, [
  `TTL: ${TTL_HOURS}h`,
  ...stale.slice(0, pushedCount).map((p) => `Deleted \`${p}\``),
]);
