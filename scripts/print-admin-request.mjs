#!/usr/bin/env node
// Prints the message asking your GitHub org admin to approve this repo's PAT
// request and give the repo the Slack bot token secret, with the repo path, the
// token name, the doc link and your name already filled in.
//
// The README carries the same message with placeholders, because a template
// clone inherits the README verbatim — it cannot know its own name until it
// exists. This script reads the name off the git remote at run time, so the
// message is correct in the template and in every clone without anyone
// editing a line.
//
// The token NAME is asked for, not the token. A name is not secret, and the
// admin needs it to find the right request in a queue of pending ones.
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

const git = (...args) => {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
};

// GITHUB_REPOSITORY covers a run inside Actions. Locally the remote is the
// only source, and it appears as both ssh (git@host:org/repo.git) and https
// (https://host/org/repo) in practice — one pattern handles both.
const fromRemote = git('remote', 'get-url', 'origin').match(
  /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/,
);
const repo = process.env.GITHUB_REPOSITORY || fromRemote?.[1] || '<ORG>/<REPO-NAME>';

// The doc link has to point at a branch that exists on the remote, so it
// resolves for an admin clicking it in Slack. Default branch, never the
// working branch.
const head = git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
const branch = head.replace(/^origin\//, '') || 'main';

const name = git('config', 'user.name') || '<YOUR NAME>';
const doc = `https://github.com/${repo}/blob/${branch}/docs/qa-secrets-admin-setup.md`;

// The convention the README tells you to follow. Offered as the default so the
// common case is one Enter, and so the names in the admin's approval queue stay
// predictable.
// GitHub caps PAT names at 40 chars; the prefix costs 16, so repo names over
// 24 chars would be rejected at token creation. Shorten deterministically:
// drop the org-conventional "ritdu-" prefix first, then truncate. The QA must
// create the PAT with EXACTLY the printed name so the approval queue matches.
const PAT_NAME_MAX = 40;
let repoPart = repo.split('/').pop();
if (`qa-workflow-gen-${repoPart}`.length > PAT_NAME_MAX) {
  repoPart = repoPart.replace(/^ritdu-/, '');
}
const suggested = `qa-workflow-gen-${repoPart}`.slice(0, PAT_NAME_MAX);

// --pat-name=X, or the first bare argument, or PAT_NAME. Any of them skips the
// prompt, which is what makes this usable from a script.
const argv = process.argv.slice(2);
const flag = argv.find((a) => a.startsWith('--pat-name='));
const fromArgv = flag ? flag.slice('--pat-name='.length) : argv.find((a) => !a.startsWith('-'));

async function askPatName() {
  const given = (fromArgv || process.env.PAT_NAME || '').trim();
  if (given) return given;
  // No TTY means piped, redirected or running in CI. Prompting there would
  // hang a job forever, so take the default instead.
  if (!process.stdin.isTTY) return suggested;
  // The prompt goes to stderr so that `npm run admin-request | pbcopy` copies
  // the message and not the question.
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`Token name [${suggested}]: `);
    return answer.trim() || suggested;
  } finally {
    rl.close();
  }
}

const patName = await askPatName();

console.log(`Hi 👋

Please approve two things for a QA test repo.

REPO: ${repo}
ASKED BY: ${name}

1. Approve my fine-grained PAT request named:
     ${patName}
   Organization settings → Personal access tokens → Pending requests.
   I have already saved the value as the repo secret — you never need it.

2. Add this repo to the SLACK_BOT_TOKEN access list (org secret),
   so the Slack step can post.

Steps: ${doc}

Thank you!`);
