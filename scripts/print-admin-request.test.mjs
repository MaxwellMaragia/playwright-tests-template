// The printed message is the whole interface between a QA engineer and
// their org admin: they paste it and nothing else. A bad parse does not throw — it
// prints a plausible-looking message naming the wrong repo, or a doc link that
// 404s, and the first person to notice is an admin who cannot act on it.
//
// Nothing else covers this. The message is not YAML, no workflow reads it, and
// the script exits 0 on every path by design.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');

function run({ remote, originHead, githubRepository, userName = 'Test QA', gitRepo = true,
              patName, patNameEnv, args = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'admin-request-'));
  try {
    // GITHUB_REPOSITORY is set for every job in Actions. Left in the child's
    // env it would mask every remote-parsing case below — they would pass in
    // CI for the wrong reason while still passing locally.
    //
    // The two GIT_CONFIG_* nulls stop `git config user.name` reading the
    // machine's real name, so the "no name configured" case is reachable and
    // the others do not depend on whose laptop is running.
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
    delete env.GITHUB_REPOSITORY;
    if (githubRepository) env.GITHUB_REPOSITORY = githubRepository;
    delete env.PAT_NAME;
    if (patNameEnv) env.PAT_NAME = patNameEnv;
    // Keep git's repo discovery inside the temp dir. Without this, the
    // not-a-git-repo case would walk up and find whatever repo tmpdir happens
    // to sit under.
    env.GIT_CEILING_DIRECTORIES = dirname(dir);

    const git = (...args) => {
      const res = spawnSync('git', args, { cwd: dir, encoding: 'utf-8', env });
      assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
    };

    if (gitRepo) {
      git('init', '--quiet', '-b', 'working-branch');
      if (userName) git('config', 'user.name', userName);
      if (remote) git('remote', 'add', 'origin', remote);
      // symbolic-ref writes the ref without needing the target to exist, which
      // is what a fresh clone's origin/HEAD looks like anyway.
      if (originHead) git('symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${originHead}`);
    }

    // spawnSync pipes stdin, so process.stdin.isTTY is undefined in here and
    // the script must take the default rather than prompt. A regression that
    // prompts unconditionally would hang this suite, and every CI job with it.
    const res = spawnSync('node', [
      join(REPO, 'scripts', 'print-admin-request.mjs'),
      ...(patName ? [`--pat-name=${patName}`] : []),
      ...args,
    ], { cwd: dir, encoding: 'utf-8', env, timeout: 20_000 });
    assert.equal(res.status, 0, `script exited ${res.status}: ${res.stderr}`);
    return res.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an ssh remote yields the org/repo pair', () => {
  const out = run({ remote: 'git@github.com:RingierIMU/ritdu-jobradar24-cypress.git' });
  assert.match(out, /^REPO: RingierIMU\/ritdu-jobradar24-cypress$/m);
});

test('an https remote yields the same pair, with or without .git', () => {
  for (const remote of [
    'https://github.com/RingierIMU/ritdu-jobradar24-cypress.git',
    'https://github.com/RingierIMU/ritdu-jobradar24-cypress',
  ]) {
    assert.match(run({ remote }), /^REPO: RingierIMU\/ritdu-jobradar24-cypress$/m, remote);
  }
});

test('GITHUB_REPOSITORY beats the remote, so a run inside Actions is right', () => {
  const out = run({
    remote: 'git@github.com:RingierIMU/from-the-remote.git',
    githubRepository: 'RingierIMU/from-the-env',
  });
  assert.match(out, /^REPO: RingierIMU\/from-the-env$/m);
  assert.doesNotMatch(out, /from-the-remote/);
});

test('the doc link points at the default branch, never the working branch', () => {
  const out = run({
    remote: 'git@github.com:RingierIMU/growth-day-qa-cypress.git',
    originHead: 'trunk',
  });
  assert.match(out, /^Steps: https:\/\/github\.com\/RingierIMU\/growth-day-qa-cypress\/blob\/trunk\/docs\/qa-secrets-admin-setup\.md$/m);
  // 'working-branch' is checked out in the fixture. If it ever reaches the
  // link, an admin clicking it in Slack gets a 404 the moment the branch is
  // deleted after merge.
  assert.doesNotMatch(out, /working-branch/);
});

test('no origin/HEAD falls back to main rather than to nothing', () => {
  const out = run({ remote: 'git@github.com:RingierIMU/growth-day-qa-cypress.git' });
  assert.match(out, /\/blob\/main\/docs\/qa-secrets-admin-setup\.md$/m);
});

test('the author line comes from git config', () => {
  assert.match(run({ remote: 'git@github.com:RingierIMU/x.git', userName: 'Ada Lovelace' }),
    /^ASKED BY: Ada Lovelace$/m);
});

test('a missing name leaves a placeholder, not a blank line', () => {
  assert.match(run({ remote: 'git@github.com:RingierIMU/x.git', userName: null }),
    /^ASKED BY: <YOUR NAME>$/m);
});

test('no remote leaves a placeholder that reads as one', () => {
  assert.match(run({}), /^REPO: <ORG>\/<REPO-NAME>$/m);
});

test('outside a git repo it still prints, so nobody sees a stack trace', () => {
  const out = run({ gitRepo: false });
  assert.match(out, /^REPO: <ORG>\/<REPO-NAME>$/m);
  assert.match(out, /Approve my fine-grained PAT request named:/);
  assert.match(out, /SLACK_BOT_TOKEN access list/);
});

test('the ask names both jobs and never asks for the token value', () => {
  const out = run({ remote: 'git@github.com:RingierIMU/x.git' });
  assert.match(out, /Pending requests/);
  assert.match(out, /SLACK_BOT_TOKEN/);
  assert.match(out, /^Hi 👋$/m);
  // The whole point of asking for the name and not the value. If this line
  // ever goes, an admin starts expecting to be sent a secret in Slack.
  assert.match(out, /you never need it/);
});

test('a piped run takes the conventional token name instead of prompting', () => {
  const out = run({ remote: 'git@github.com:RingierIMU/growth-day-qa-cypress.git' });
  assert.match(out, /^ {5}qa-workflow-gen-growth-day-qa-cypress$/m);
});

test('--pat-name is used verbatim', () => {
  const out = run({ remote: 'git@github.com:RingierIMU/x.git', patName: 'qa-workflow-gen-something-else' });
  assert.match(out, /^ {5}qa-workflow-gen-something-else$/m);
  assert.doesNotMatch(out, /qa-workflow-gen-x$/m);
});

test('a bare argument works too, for muscle memory', () => {
  const out = run({ remote: 'git@github.com:RingierIMU/x.git', args: ['from-a-bare-arg'] });
  assert.match(out, /^ {5}from-a-bare-arg$/m);
});

test('PAT_NAME is honoured, and the flag beats it', () => {
  assert.match(run({ remote: 'git@github.com:RingierIMU/x.git', patNameEnv: 'from-the-env' }),
    /^ {5}from-the-env$/m);
  const both = run({ remote: 'git@github.com:RingierIMU/x.git', patNameEnv: 'from-the-env', patName: 'from-the-flag' });
  assert.match(both, /^ {5}from-the-flag$/m);
  assert.doesNotMatch(both, /from-the-env/);
});

test('an empty PAT_NAME falls back rather than printing a blank name', () => {
  const out = run({ remote: 'git@github.com:RingierIMU/x.git', patNameEnv: '   ' });
  assert.match(out, /^ {5}qa-workflow-gen-x$/m);
});

// GitHub caps PAT names at 40 chars (prefix costs 16). The default name must
// shorten deterministically: drop "ritdu-" first, then truncate — and a name
// exactly at the cap must pass through untouched.
test('an overlong ritdu- repo drops the prefix to fit the 40-char cap', () => {
  // ritdu-imobiliare-portal-cypress = 31 chars -> 47 with prefix; sans ritdu- = 41 -> still 41, truncated to 40
  const out = run({ remote: 'git@github.com:RingierIMU/ritdu-imobiliare-portal-cypress.git' });
  const m = out.match(/^ {5}(qa-workflow-gen-\S+)$/m);
  assert.ok(m, 'no suggested name printed');
  assert.ok(m[1].length <= 40, `name over cap: ${m[1]} (${m[1].length})`);
  assert.match(m[1], /^qa-workflow-gen-imobiliare-portal-cyp/);
});

test('an overlong non-ritdu repo truncates to the cap', () => {
  const out = run({ remote: 'git@github.com:RingierIMU/a-very-long-repository-name-without-prefix.git' });
  const m = out.match(/^ {5}(qa-workflow-gen-\S+)$/m);
  assert.ok(m, 'no suggested name printed');
  assert.equal(m[1].length, 40);
});

test('a name exactly at the 40-char boundary is untouched', () => {
  // 16 (prefix) + 24 = 40: ritdu-jobradar24-cypress is exactly 24 chars.
  const out = run({ remote: 'git@github.com:RingierIMU/ritdu-jobradar24-cypress.git' });
  assert.match(out, /^ {5}qa-workflow-gen-ritdu-jobradar24-cypress$/m);
});
