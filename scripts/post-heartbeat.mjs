#!/usr/bin/env node
// Posts a weekly "scheduled cells are alive" heartbeat to Slack.
// Polls the canary cell that scripts/pick-canary.mjs chose for this run.
//
// Inputs (env):
//   Slack destination — two supported setups, resolved in this order:
//     SLACK_WEBHOOK_URL                 an explicit per-repo secret; wins if
//                                       present.
//     SLACK_BOT_TOKEN + SLACK_CHANNEL   the default for new repos.
//                                       SLACK_CHANNEL is the only thing
//                                       anyone sets, as a repo variable; the
//                                       token is inherited.
//   See scripts/lib/slack.mjs.
//   LAST_STATUS         optional — last canary run conclusion (success / failure / cancelled / unknown)
//   LAST_CREATED        optional — ISO timestamp of last canary run
//   LAST_URL            optional — link to last canary run
//   CANARY_WORKFLOW     optional — the canary's workflow file; empty means no
//                       cell has an active schedule, so there is nothing to check
//   HEARTBEAT_MAX_AGE_DAYS  optional — freshness window for the pulse in days (default 8)

import { postSlack, slackConfigError } from './lib/slack.mjs';

const configError = slackConfigError();
if (configError) {
  console.error(`Cannot post to Slack: ${configError}`);
  process.exit(1);
}

const status = (process.env.LAST_STATUS || 'unknown').toLowerCase();
const canary = process.env.CANARY_WORKFLOW || '';
const created = process.env.LAST_CREATED || 'unknown';
const url = process.env.LAST_URL || '';

// Two independent facts get two separate signals. They used to share one
// emoji, which produced ":broken_heart: Scheduled cells are alive." - true
// (the cron fired, the run failed) but unreadable.
//   PULSE   - did a scheduled run happen recently at all? That is the
//             heartbeat. Stale = the cron machinery itself may be dead
//             (e.g. GitHub disabling schedules on quiet repos).
//   OUTCOME - how the last run ended. Normal QA business, not the pulse.
// Accept only a finite, positive window; anything else (unset, "0",
// negative, garbage) falls back to the default 8.
const rawMaxAge = Number.parseFloat(process.env.HEARTBEAT_MAX_AGE_DAYS ?? '');
const MAX_AGE_DAYS = Number.isFinite(rawMaxAge) && rawMaxAge > 0 ? rawMaxAge : 8;
const createdMs = Date.parse(created);
const ageDays = Number.isFinite(createdMs)
  ? (Date.now() - createdMs) / 86400000
  : NaN;
const alive = Number.isFinite(ageDays) && ageDays <= MAX_AGE_DAYS;

const outcomeEmoji =
  status === 'success' ? ':white_check_mark:' :
  status === 'failure' ? ':x:' :
  status === 'cancelled' ? ':grey_exclamation:' :
  ':grey_question:';

// Math.ceil, not floor: an alert must not under-report the age (2.9 days
// flooring to "2 days" would contradict a 2-day window in the same sentence).
const staleAge = Number.isFinite(ageDays)
  ? `in ${Math.ceil(ageDays)} days`
  : 'at any known time (no parseable run timestamp)';
const pulseSummary = alive
  ? 'Scheduled cells are firing.'
  : `NO scheduled run ${staleAge} (expected within ${MAX_AGE_DAYS} days).`;
const pulseLine = alive
  ? `:heartbeat: ${pulseSummary}`
  : `:rotating_light: ${pulseSummary} Schedules may be disabled - check the Actions tab.`;

const linkSuffix = url ? ` · <${url}|view>` : '';
// 'Sports' was a hardcode inherited from the original sports repo by every
// clone. Zero-config label: PROJECT_LABEL if a repo sets one, else the repo
// name (GITHUB_REPOSITORY is always present on a runner), else plain 'E2E'.
const LABEL = process.env.PROJECT_LABEL
  || (process.env.GITHUB_REPOSITORY || '').split('/')[1]
  || 'E2E';

// No cell has an active schedule (all paused, or none yet). Nothing can be
// stale, so say so quietly instead of raising a false alarm every week.
if (process.env.CANARY_WORKFLOW !== undefined && !canary) {
  const note = ':information_source: No test cell has an active schedule, so there is no schedule to check. Turn one on and the heartbeat will watch it.';
  const res = await postSlack({
    text: `${LABEL} heartbeat · ${note}`,
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: `*${LABEL} heartbeat*\n${note}` } }],
  });
  if (!res.ok) {
    console.error(`Slack post failed: ${res.error}`);
    process.exit(1);
  }
  console.log('Heartbeat posted (no scheduled cells).');
  process.exit(0);
}

const watching = canary ? ` · watching \`${canary.replace(/\.ya?ml$/, '')}\`` : '';
const text = `${alive ? ':heartbeat:' : ':rotating_light:'} ${LABEL} heartbeat${watching} · ${pulseSummary} Last run ${outcomeEmoji} \`${status}\` at \`${created}\`${linkSuffix}`;

const payload = {
  text,
  blocks: [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*${LABEL} heartbeat*${watching}\n${pulseLine}\nLast scheduled run: ${outcomeEmoji} \`${status}\` at \`${created}\`${linkSuffix}`,
      },
    },
  ],
};

const res = await postSlack(payload);
if (!res.ok) {
  console.error(`Slack post failed: ${res.error}`);
  process.exit(1);
}
console.log('Heartbeat posted.');
