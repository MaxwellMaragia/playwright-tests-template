#!/usr/bin/env node
// Posts the WORKFLOW_GEN_TOKEN status to Slack after every token-expiry-check
// run. A healthy token gets a quiet green line with the days left; WARNING and
// CRITICAL get the loud <!channel> alert.
//
// Inputs (env):
//   Slack destination — same as every reporter, see scripts/lib/slack.mjs.
//   PROBLEM       ok | expiring (WARNING) | expired | missing | no_access (CRITICAL)
//   EXPIRY        expiry date in UTC, "never", or "unknown"
//   DAYS_LEFT     whole days left, "never", "expired", or "unknown"
//   HTTP_STATUS   status the GitHub API returned, or "none"
//   RUN_URL       link to the workflow run

import { postSlack, slackConfigError } from './lib/slack.mjs';

const configError = slackConfigError();
if (configError) {
  console.error(`Cannot post to Slack: ${configError}`);
  process.exit(1);
}

const problem = process.env.PROBLEM || 'unknown';
const expiry = process.env.EXPIRY || 'unknown';
const days = process.env.DAYS_LEFT || 'unknown';
const http = process.env.HTTP_STATUS || 'none';
const runUrl = process.env.RUN_URL || '';
const repo = process.env.GITHUB_REPOSITORY || 'unknown repo';
const repoName = repo.split('/')[1] || repo;

const healthy = problem === 'ok';
const warning = problem === 'expiring';
const runLink = runUrl ? `<${runUrl}|View run>` : 'n/a';

// Healthy: quiet green status, no <!channel>. Same transport as the alerts.
if (healthy) {
  const left = days === 'never' ? 'NO EXPIRY DATE' : `${days} DAYS LEFT`;
  const res = await postSlack({
    text: `:white_check_mark: WORKFLOW_GEN_TOKEN OK — ${left}`,
    attachments: [
      {
        color: '#2EB67D',
        blocks: [
          {
            type: 'section',
            text: { type: 'mrkdwn', text: `\`${repo}\` · Expires *${expiry}* · ${runLink}` },
          },
        ],
      },
    ],
  });
  if (!res.ok) {
    console.error(`Slack post failed: ${res.error}`);
    process.exit(1);
  }
  console.log(`Token status posted (ok, ${left}).`);
  process.exit(0);
}

const siren = warning ? ':warning:' : ':rotating_light:';
const title = {
  expiring: `WORKFLOW_GEN_TOKEN EXPIRES IN ${days === '0' ? 'UNDER 1 DAY' : days === '1' ? '1 DAY' : `${days} DAYS`}`,
  expired: 'WORKFLOW_GEN_TOKEN EXPIRED',
  missing: 'WORKFLOW_GEN_TOKEN NOT SET',
  no_access: 'WORKFLOW_GEN_TOKEN HAS NO REPO ACCESS',
}[problem] || 'WORKFLOW_GEN_TOKEN PROBLEM';
const detail = {
  expiring: 'Expires soon. Failed-test reruns and the cleanup sweep stop working when it does.',
  expired: `Expired or revoked (GitHub API returned ${http}).`,
  missing: 'Secret not set on this repo.',
  no_access: `Cannot access this repo — pending org approval or wrong resource owner (GitHub API returned ${http}).`,
}[problem] || `Unrecognised problem "${problem}".`;
const renew = `Regenerate \`qa-workflow-gen-${repoName}\` (GitHub → Settings → Developer settings → Fine-grained tokens → Regenerate token), update the \`WORKFLOW_GEN_TOKEN\` repo secret, and if GitHub shows the token as pending approval, ask @it-support in #pe-devs.`;

const header = `${siren} ${title} ${siren}`;
const payload = {
  text: `<!channel> ${header}`,
  attachments: [
    {
      // Red for CRITICAL, orange for WARNING.
      color: warning ? '#FF9900' : '#E01E5A',
      fallback: `${header} — ${repo}`,
      blocks: [
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `*${warning ? 'WARNING' : 'CRITICAL'}* · ${detail}` },
        },
        {
          type: 'section',
          fields: [
            { type: 'mrkdwn', text: `*Repo*\n\`${repo}\`` },
            { type: 'mrkdwn', text: `*Expires*\n${expiry}` },
            { type: 'mrkdwn', text: `*Days left*\n${days}` },
            { type: 'mrkdwn', text: `*Run*\n${runUrl ? `<${runUrl}|View failing run>` : 'n/a'}` },
          ],
        },
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `*How to renew:* ${renew}` },
        },
      ],
    },
  ],
};

const res = await postSlack(payload);
if (!res.ok) {
  console.error(`Slack post failed: ${res.error}`);
  process.exit(1);
}
console.log(`Token alert posted (${problem}).`);
