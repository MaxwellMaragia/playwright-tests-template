// Shared Slack transport for every reporter in this repo.
//
// THE ONE THING A QA ENGINEER SETS IS THE CHANNEL.
//
//   Repository → Settings → Secrets and variables → Actions → Variables
//   SLACK_CHANNEL = #my-qa-channel
//
// That is the whole onboarding. No webhook to create, no Slack app to build,
// no `/invite` to run, no per-repo secret. Everything else is inherited:
//
//   SLACK_BOT_TOKEN   the shared QA bot's token, installed once to the
//                     workspace by an admin. It reaches the job from the
//                     GitHub secret SLACK_BOT_TOKEN (repo or org level),
//                     mapped to this name in each workflow's env block, so
//                     nothing here depends on that naming. Scopes:
//                       chat:write         — post at all
//                       chat:write.public  — post to public channels the bot
//                                            has NOT joined (this is what
//                                            removes the /invite step)
//                       channels:join      — self-join on demand, see below
//                       channels:read      — resolve a name we failed to post
//                                            to, so the error can be specific
//   SLACK_CHANNEL     org-level GitHub *variable* holding the team default.
//                     A repo-level variable of the same name overrides it, so
//                     a repo that sets nothing still reports somewhere sane.
//
// PRECEDENCE — a repo's own webhook outranks the inherited bot:
//
//   1. SLACK_WEBHOOK_URL             a per-repo secret somebody deliberately
//                                    created. It may point at a private
//                                    channel, or at another workspace
//                                    entirely, where the shared bot cannot
//                                    reach and we cannot know it.
//   2. SLACK_BOT_TOKEN + SLACK_CHANNEL
//   3. neither → fail with a specific message
//
// Both are supported, permanently. The webhook is not a deprecated path being
// phased out: it is how a repo opts OUT of the shared bot when it needs a
// destination the bot cannot serve. Explicit beats inherited, the same way a
// repo secret overrides an org one.
//
// The alternative ordering is worse in a way that is easy to miss: the org
// token appears in every repo the instant it is created, so a bot-first rule
// would silently redirect the reporting of repos that had done nothing at
// all — away from a destination someone chose on purpose, to the org default
// channel. This way the only surprise falls on whoever just set
// SLACK_CHANNEL and sees nothing change, and we warn them in the run log
// with the exact fix (delete the webhook secret).
//
// DOES THE APP HAVE TO BE ADDED TO THE CHANNEL? For a public channel, no.
//
// Slack apps install to a WORKSPACE, once, by an admin — there is no such
// thing as installing an app "into a channel". What Slack's UI calls adding
// an app to a channel is only making the bot a member of it, and
// chat:write.public is exactly the scope that makes membership unnecessary.
//
//   public channel            nothing to do beyond setting SLACK_CHANNEL. If
//                             Slack refuses anyway we self-join and retry, so
//                             the bot may appear in the member list after the
//                             first post — expected.
//   private channel           somebody already in it runs `/invite @<bot>`,
//                             once. No scope substitutes for this: Slack
//                             exposes no API that admits an app to a private
//                             conversation it was never invited to.
//   posting-restricted        the channel's own posting policy still applies
//                             (restricted_action).
//   archived                  is_archived.
//
// SLACK_CHANNEL is resolved by NAME, so renaming the channel in Slack breaks
// it. For a channel that gets renamed, set the ID (C0123ABCD) instead —
// normalizeChannel() accepts either.

const API = 'https://slack.com/api';

// Slack IDs are uppercase and prefixed by kind: C public, G legacy private,
// D DM. Names are lowercase. That is enough to tell them apart without a
// lookup, which lets the happy path be a single HTTP call.
const CHANNEL_ID_RE = /^[CGD][A-Z0-9]{6,}$/;

export function slackConfig() {
  return {
    token: (process.env.SLACK_BOT_TOKEN || '').trim(),
    channel: (process.env.SLACK_CHANNEL || '').trim(),
    webhookUrl: (process.env.SLACK_WEBHOOK_URL || '').trim(),
  };
}

function isUsableWebhook(url) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

// A malformed webhook is NOT treated as "no webhook". Because the webhook
// takes precedence, silently falling through to the bot would post to a
// different channel than the one whoever set this secret intended — the exact
// silent redirect the precedence rule exists to prevent. So a broken webhook
// is a hard, specific failure: fix it or delete it.
const BAD_WEBHOOK_MESSAGE =
  'SLACK_WEBHOOK_URL is set but is not a valid http(s) URL. Fix or delete that repository secret. Note that reporting does NOT fall back to the shared bot while it is present: a repo webhook takes precedence, so falling back would post to a different channel than the one intended.';

// Returns null when Slack is usable, or a human-readable reason when it is not.
// Callers use this for their startup guard so the message is identical
// everywhere.
export function slackConfigError() {
  const { token, channel, webhookUrl } = slackConfig();
  // Same order as postSlack(), and it must stay that way — a guard that
  // disagrees with the transport it guards either blocks a run that would
  // have posted fine, or waves through one that cannot post at all.
  if (webhookUrl) return isUsableWebhook(webhookUrl) ? null : BAD_WEBHOOK_MESSAGE;
  if (token && channel) return null;
  if (token && !channel) {
    return 'SLACK_BOT_TOKEN is set but SLACK_CHANNEL is empty, and there is no SLACK_WEBHOOK_URL to fall back to. Set a repository variable SLACK_CHANNEL (e.g. #qa-alerts) — Settings → Secrets and variables → Actions → Variables. That is the only Slack setup this repo needs.';
  }
  return 'No Slack destination configured. Expected the inherited bot token (GitHub secret SLACK_BOT_TOKEN, mapped to the SLACK_BOT_TOKEN env var in the workflow) plus a SLACK_CHANNEL variable, or a repo-specific SLACK_WEBHOOK_URL.';
}

// Accept anything a human might paste into a GitHub variable:
//   #qa-alerts   qa-alerts   <#C0123ABCD|qa-alerts>   C0123ABCD
export function normalizeChannel(raw) {
  let c = (raw || '').trim();
  const linkMatch = c.match(/^<#([A-Z0-9]+)(?:\|[^>]*)?>$/);
  if (linkMatch) return linkMatch[1];
  c = c.replace(/^#+/, '').trim();
  if (CHANNEL_ID_RE.test(c)) return c;
  return c.toLowerCase();
}

// Bounded deliberately. An unbounded retry against a workspace-wide rate
// limit would hang the cell rather than fail it, and a hung job is worse than
// a missing Slack message — the test result itself is already recorded in
// JUnit, TestLedger and the run's own conclusion.
const MAX_RATE_LIMIT_RETRIES = 1;

async function slackApi(method, token, body, attempt = 0) {
  const res = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  // 429 is the only status Slack expects us to act on. chat.postMessage is
  // "1 message per second per channel"; a single reporter posting one message
  // per run should never see this, but a burst of cells finishing together
  // can. Retry once, honouring Retry-After, then fail deterministically.
  if (res.status === 429) {
    if (attempt >= MAX_RATE_LIMIT_RETRIES) return { ok: false, error: 'ratelimited' };
    const wait = Number(res.headers.get('retry-after') || '1');
    await new Promise((r) => setTimeout(r, Math.min(wait, 30) * 1000));
    return slackApi(method, token, body, attempt + 1);
  }

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: `non_json_response`, _raw: `HTTP ${res.status} — ${text.slice(0, 300)}` };
  }
  return json;
}

// Slack Web API errors arrive as HTTP 200 with {ok:false,error:"…"} — an
// `res.ok` check passes straight through them. Every failure here is
// translated into something a QA engineer can act on without reading Slack's
// API reference.
function explain(error, channel, extra) {
  switch (error) {
    case 'channel_not_found':
      return `no channel "${channel}" is reachable. Either SLACK_CHANNEL names a channel that does not exist (check the spelling), or it is a PRIVATE channel — in which case someone must run "/invite @<the QA bot>" in it once. Public channels need no invite.`;
    case 'not_in_channel':
    case 'no_permission':
      return `the bot is not a member of "${channel}" and could not post to it from outside. If it is public, the shared Slack app is missing the chat:write.public scope (an org-level fix, nothing to change in this repo). If it is private, run "/invite @<the QA bot>" in the channel once.`;
    case 'is_archived':
      return `"${channel}" is archived. Point SLACK_CHANNEL at a live channel.`;
    case 'invalid_auth':
    case 'account_inactive':
    case 'token_revoked':
    case 'token_expired':
      return `the shared Slack bot token is invalid or revoked (${error}). It comes from the GitHub secret SLACK_BOT_TOKEN — get a fresh Bot User OAuth Token from your Slack app (or your Slack workspace admin) and update that secret wherever it is stored (repo or org).`;
    case 'missing_scope':
      return `the shared Slack app is missing the "${extra?.needed || 'required'}" scope. Org-level fix — nothing to change in this repo.`;
    case 'restricted_action':
      return `"${channel}" restricts who may post in it. Grant the QA bot posting rights in the channel, or use a different channel.`;
    case 'msg_too_long':
    case 'invalid_blocks':
    case 'invalid_blocks_format':
      return `Slack rejected the message body (${error}) — this is a reporter bug, not a configuration problem.`;
    case 'ratelimited':
    case 'rate_limited':
      return 'Slack rate-limited the post and the retry also failed.';
    case 'non_json_response':
      return `Slack returned a non-JSON response — ${extra?._raw || 'no detail'}`;
    default:
      return `Slack API error "${error}".`;
  }
}

// Look a channel name up so a failure can say *why*. Only called on the error
// path, so the happy path stays at one API call. conversations.list only ever
// returns private channels the bot is already in — so "found nothing" is
// itself the diagnosis for a private channel we were never invited to.
async function resolveChannelId(token, name) {
  let cursor = '';
  for (let page = 0; page < 20; page += 1) {
    const res = await slackApi('conversations.list', token, {
      types: 'public_channel,private_channel',
      exclude_archived: true,
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });
    if (!res.ok) return null;
    const hit = (res.channels || []).find((c) => c.name === name);
    if (hit) return hit.id;
    cursor = res.response_metadata?.next_cursor || '';
    if (!cursor) return null;
  }
  return null;
}

async function postViaBot(token, rawChannel, payload) {
  const channel = normalizeChannel(rawChannel);
  // `channel` is set AFTER the payload spread on purpose: the destination is
  // configuration, and a caller that happens to carry a `channel` key in its
  // Block Kit payload must not be able to redirect the post.
  const body = { ...payload, channel, unfurl_links: false, unfurl_media: false };

  let res = await slackApi('chat.postMessage', token, body);
  if (res.ok) return { ok: true };

  // Recoverable without human help: the bot is outside a public channel.
  // chat:write.public normally covers this; self-joining also covers the case
  // where a channel later converts to private (membership survives the
  // conversion, an outside-poster grant does not).
  if (res.error === 'not_in_channel' || res.error === 'channel_not_found') {
    const id = CHANNEL_ID_RE.test(channel) ? channel : await resolveChannelId(token, channel);
    if (id) {
      const joined = await slackApi('conversations.join', token, { channel: id });
      if (joined.ok || joined.error === 'already_in_channel' || joined.error === 'is_archived') {
        res = await slackApi('chat.postMessage', token, { ...body, channel: id });
        if (res.ok) return { ok: true };
      }
    }
  }

  return { ok: false, error: explain(res.error, channel, res) };
}

async function postViaWebhook(webhookUrl, payload) {
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, unfurl_links: false, unfurl_media: false }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    return { ok: false, error: `HTTP ${res.status} — ${text}` };
  }
  return { ok: true };
}

let ambiguityWarned = false;

// Single entry point. `payload` is Block Kit — the same {text, blocks} shape
// an incoming webhook takes, which is why both transports cost the reporters
// nothing but this import.
export async function postSlack(payload) {
  const { token, channel, webhookUrl } = slackConfig();
  try {
    if (webhookUrl) {
      if (!isUsableWebhook(webhookUrl)) return { ok: false, error: BAD_WEBHOOK_MESSAGE };
      // Both configured: the webhook wins, but say so. Without this line the
      // repo that just set SLACK_CHANNEL sees no change and no reason why —
      // the one confusing case this precedence creates, closed by naming the
      // exact fix in the run log. Warned once per process: today every
      // reporter posts exactly one message and exits, but a future caller
      // that posts in a loop should not bury its own failures in repeats.
      if (token && channel && !ambiguityWarned) {
        ambiguityWarned = true;
        console.warn(
          'Slack: posting via SLACK_WEBHOOK_URL — an explicit repo webhook outranks the shared bot, so SLACK_CHANNEL is ignored. To switch this repo to the bot, delete the SLACK_WEBHOOK_URL repository secret.',
        );
      }
      return await postViaWebhook(webhookUrl, payload);
    }
    if (token && channel) return await postViaBot(token, channel, payload);
    return { ok: false, error: slackConfigError() };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `request error — ${message}` };
  }
}
