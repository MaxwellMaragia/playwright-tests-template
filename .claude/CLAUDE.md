# playwright-tests-template

Playwright E2E suite template. Standalone — there is **no sibling
application repo** to read source from, so selectors cannot be verified
against Blade templates or component source. Confirm them against the running
site (the Playwright MCP server is wired up for exactly this) before
committing a spec.

## Tenants

`tenants.json` is the **single source of truth** for the tenant list and base
URLs:

```json
{ "bm": "https://www.brightermonday.co.ke", "brk": "https://www.buyrentkenya.com" }
```

Everything derives from it — the projects/config, the `TenantSlug` union, the
failed-rerun allowlist (built from it at run time by
`scripts/lib/rerun-parent.mjs`), and the base-URL line in Slack messages.
Adding or renaming a tenant also means editing the cell workflows that target
it and the `environment` choices in `on-demand-tests.yml` (workflow inputs
cannot be generated; `workflow-invariants.test.mjs` fails if those choices and
`tenants.json` differ). Keys must be lowercase slugs: a-z, 0-9, single hyphens, not starting with a
viewport name (`mobile-bm` would make cell names ambiguous).

Per-tenant override at runtime: `BM_BASE_URL` / `BRK_BASE_URL` (uppercased slug
+ `_BASE_URL`) beats the `tenants.json` value. The cell workflows pass these
through as job-level env; unset variables arrive as empty strings, which every
consumer treats as absent. Never hardcode a URL in a spec.


## Viewports — five named shapes

Every workflow that runs the suite sets `VIEWPORT` explicitly:

| `VIEWPORT` | Viewport | `isMobile` / `hasTouch` | Origin |
|---|---|---|---|
| `desktop` (config default) | 1366x768 | off | TestLedger desktop plans |
| `wide` | 1920x1080 | off | commodity desktop panel |
| `ipad` | 768x1024 portrait | **on** | Cypress `ipad-2`/`ipad-mini` preset |
| `ipad-landscape` | 1024x768 | **on** | the same device rotated |
| `mobile` | 414x896 portrait | **on** | TestLedger mobile plans |

**desktop and mobile are migration fidelity, not preference.** 1366x768 is what
the TestLedger desktop plans actually ran with, and 414x896 is the mobile plans'
portrait viewport (per `plans.json`). Several TestLedger plans are mobile, so a plan
rebuilt as a desktop-only cell is not the same test. **Those two must never
drift.** Revisiting them happens after cut-over, from real user analytics — not
while rebuilding plans that have to match.

The other three carry no such constraint — they exist for suites with no TestLedger
ancestor. Note there is deliberately **no `laptop`**: 1366x768 already *is* a
laptop-class panel, so a 1280x800 cell beside it renders near-identically for
double the CI cost and no reviewer can tell why both exist.

**`isMobile`/`hasTouch` is where this repo deliberately diverges from the
Cypress one.** Playwright can emulate touch and honour the meta viewport tag;
Cypress can do neither. Both are ON for the tablet shapes as well as the phone,
because real iPadOS Safari honours the meta viewport and is a touch device. So
`ipad` in this repo is a slightly richer emulation than `ipad` in the Cypress
repo, and that is a known, deliberate asymmetry rather than drift. The viewport
*numbers* stay identical across the two repos; only the emulation differs.

`VIEWPORT` replaced a boolean `MOBILE_VIEWPORT`. Six things that are easy to get
wrong:

- **It is an env var, not a CLI flag.** The runner config resolves the viewport
  from `VIEWPORT`. The env var is the only route that works identically in both
  runners — in Cypress a `--config viewportWidth=…` flag is accepted and then
  silently ignored, so neither repo uses flags for this.
- **Unset defaults to desktop; unknown throws.** Unset exists so a bare
  `playwright test` works locally. An unrecognised name throws at config load —
  the boolean it replaced could not do this, because `MOBILE_VIEWPORT="yes"` was
  `!== 'true'` and so ran desktop in silence, turning a one-character typo into
  a full green run at the wrong viewport.
- **Never leave it unset in CI.** Unset is not neutral: it falls back to the
  config default, so a cell rebuilt from a mobile plan would quietly run desktop
  and look fine. `scripts/workflow-invariants.test.mjs` fails any suite-running
  workflow that omits it.
- **A leftover `MOBILE_VIEWPORT` is worse than nothing.** Nothing reads it, so
  the cell runs at the default while its name and its Slack message both
  claim otherwise. Both `workflow-invariants.test.mjs` and
  `viewport-contract.test.mjs` fail on a surviving one; the rerun generator's
  regex is anchored at line start so the dead key cannot half-match `VIEWPORT:`.
- **A rerun inherits its parent cell's viewport.** `generate-failed-rerun.mjs`
  reads `VIEWPORT` off the parent workflow and substitutes `<<VIEWPORT>>`. A
  failure found at 414x896 cannot be reproduced at 1366x768 — the rerun would
  often pass, which is worse than failing. A parent that predates the option, or
  carries an unrecognised value, defaults to desktop and says so in the log.
- **`ipad-landscape` is the only name containing a hyphen.** Any matcher over
  these names must try it **before** `ipad`, or it takes the prefix and strands
  `-landscape`. The regex in `generate-failed-rerun.mjs` backtracks and would
  recover; the bash `case` glob in the skill's Step 8 does not. One order
  everywhere is cheaper than remembering which matchers backtrack.

**KNOWN LIMIT, unchanged by the enum:** mobile and tablet modes change viewport,
touch and Chromium's mobile emulation, but **not** the user agent — it stays
Desktop Chrome's. A site that sniffs the UA server-side will serve desktop
markup to a 414x896 window. Deliberate: the TestLedger plans being migrated ran under
Cypress, which has no UA emulation at all. Setting `userAgent` is a fidelity
change worth making on purpose, not a default worth drifting into — and it would
have to be mirrored in CLAUDE.md, not just the config.

`add-test-workflow` asks at Step 4b and writes `{{VIEWPORT}}`. Because five
options exceed `AskUserQuestion`'s four-per-question limit, it asks device class
first and only narrows portrait-vs-landscape for iPad. `delete-test-workflow`
removes a cell and every reference to it. The on-demand workflow exposes the
viewport as the `viewport` choice input.

**The viewport is part of the cell name**: `<suite>-<viewport>-<tenant>`, e.g.
`smoke-mobile-bm`. Without the segment, a suite's desktop and mobile cells
collide on the workflow filename, the concurrency group, the results artifact
and the Slack cell name. It sits in the middle because `post-cell-summary.mjs`
builds `cellName` as `${SUITE}-${TENANT}` and resolves the base URL from
`TENANT` alone — so the workflow passes `SUITE: <suite>-<viewport>` and leaves
`TENANT` a bare slug. `smoke-bm` and `smoke-brk` predate the convention and are
deliberately not renamed (renaming breaks the failed-rerun listener entry).

## Selector policy

1. Prefer `data-testid` — stable across redesigns.
2. Fall back to roles + accessible names: `getByRole('link', { name: 'Fixtures' })`.
3. Never use Tailwind utility classes or `nth-child` — they break on every refactor.
4. If no stable hook exists, propose adding a `data-testid` upstream rather
   than writing a brittle selector.

## CI layout — 3 cells

`smoke × (bm | brk)` at desktop, one scheduled workflow each, plus one mobile
cell — all on GitHub-hosted `ubuntu-latest` runners. A cell runs `tests/smoke/` against
`--project=<tenant>`. Folder paths end in `/`: Playwright matches each path as
a pattern, so `tests/smoke` would also run any `tests/smoke*/` sibling.

**The suite is deliberately tenant-asymmetric.** The single test asserts
BrighterMonday's exact home-page title, so:

| Cell | Viewport | Tenant | Schedule | Expected |
|---|---|---|---|---|
| `smoke-bm` | desktop | brightermonday.co.ke | 02:15 UTC | **passes** |
| `smoke-brk` | desktop | buyrentkenya.com | 02:25 UTC | **fails** |
| `smoke-mobile-bm` | mobile | brightermonday.co.ke | dispatch-only | **passes** |

`smoke-brk` failing is the point — it is what exercises the failed-rerun
generation path. Do not "fix" it.

Supporting workflows: `heartbeat` (weekly check that schedules still fire; it
watches the cell with an active schedule that should have fired most
recently, picked at run time by `scripts/pick-canary.mjs`), `token-expiry-check`
(weekly check that `WORKFLOW_GEN_TOKEN` still works, posts the days left),
`generate-failed-rerun` (watches all three cells, commits an ephemeral
`failed-<cell>.yml` rerunning only the failures), `cleanup-failed-workflows`
(sweeps those after 24h), `copilot-setup-steps`.


## Reporting — non-negotiables

**TestLedger is the only report destination.** One run produces two artefacts, each
with exactly one consumer:

```
npx playwright test --reporter=list,json,junit
├─ junit  → junit.xml    → MaxwellMaragia/testledger/publisher@v1 → TestLedger
└─ json   → results.json → post-cell-summary.mjs     (Slack)
                         → generate-failed-rerun.mjs (rerun)
```

- **TestLedger is the report. Never gh-pages, never StatiCrypt, never a
  self-hosted HTML bundle.** Reports blew past GitHub's 100MB push limit;
  that path is dead, and the object-store path that replaced it has since been
  removed in favour of TestLedger alone. The Slack message's `VIEW IN TESTLEDGER` link
  is the run's report.
- **Neither reporter is optional.** Drop `junit` and TestLedger receives nothing;
  drop `json` and both the Slack summary and the failed-rerun generator lose
  their input. `list` is the console log only.
- `PLAYWRIGHT_JUNIT_OUTPUT_NAME` **must** be set or the JUnit reporter prints
  XML to stdout and TestLedger receives nothing.
- **Reporting is additive — it never gates a test result.** The TestLedger publish
  step and the Slack post are both `continue-on-error`, so a reporting outage
  cannot turn a green cell red. Keep it that way.
- `TESTLEDGER_API_URL` **must** include the `https://` scheme, despite the TestLedger
  docs omitting it.

## Slack reporting — the QA sets exactly one thing

**A QA engineer onboarding a repo sets one GitHub `Actions` *variable* and
nothing else:**

    SLACK_CHANNEL = #my-qa-channel

No incoming webhook to create. No Slack app to build or install. No
`/invite` in the channel. No per-repo secret.

That works because a single shared QA Slack app — created once, installed once
to the workspace by an admin — holds the `chat:write.public` scope, which
Slack defines as *"send messages to channels your Slack app isn't a member
of"*. Membership, and therefore the invite step, stops being a precondition
for public channels.

The token behind it lives in the **org-level GitHub secret
`SLACK_BOT_TOKEN`**, inherited by every QA repo — the same
pattern as `TESTLEDGER_API_URL` and `TESTLEDGER_PROJECT_ID`. Each workflow maps
it to the env var the scripts read:

```yaml
SLACK_BOT_TOKEN: ${{ secrets.SLACK_BOT_TOKEN }}
```

That indirection is deliberate: `scripts/lib/slack.mjs` knows nothing about
any org's secret naming, so renaming the secret again touches only the env
line in each workflow. `SLACK_CHANNEL` is set org-wide too, as the team
default; a repo-level variable of the same name overrides it, so a repo that
sets nothing still reports somewhere sane.

### Do I have to add the bot to my channel?

**For a public channel, no. Set the variable and you are done.**

Slack apps install to a **workspace**, once, by an admin — there is no such
thing as installing an app "into a channel". What the Slack UI calls *adding
an app to a channel* is just making the bot a member of it, and
`chat:write.public` is precisely the scope that makes membership unnecessary.

| Channel type | What the QA does | Why |
|---|---|---|
| **Public** | nothing beyond `SLACK_CHANNEL` | `chat:write.public` posts without membership; if Slack ever refuses, the reporter self-joins with `conversations.join` and retries |
| **Private** | `/invite @<the QA bot>` in that channel, once | no scope grants an app access to a private conversation it was never invited to — someone already in the channel must add it |
| **Public, but posting-restricted** | grant the bot posting rights, or pick another channel | the channel's own posting policy still applies; surfaces as `restricted_action` |
| **Archived** | pick a live channel | surfaces as `is_archived` |

Two practical notes. The bot shows up in a public channel's member list after
its first post, because of that self-join — expected, not a misconfiguration.
And `SLACK_CHANNEL` is resolved by name, so **renaming the channel in Slack
breaks it**; for a channel that gets renamed, put the channel ID
(`C0123ABCD`, from *View channel details*) in the variable instead. The
reporter accepts either.

All of it lives in `scripts/lib/slack.mjs`, shared by `post-cell-summary.mjs`
and `post-heartbeat.mjs`. Four things in there are load-bearing:

- **Slack returns HTTP 200 with `{ok: false}` on failure.** An `res.ok` check
  — which is what the webhook code did — sails straight past every error and
  reports a successful post that never happened. Check the body, not the
  status.
- **The channel value is normalised**, so `#qa-alerts`, `qa-alerts`, a raw
  `C0123ABCD` ID and a pasted `<#C0123ABCD|qa-alerts>` all work. QA engineers
  type what they see in Slack.
- **`not_in_channel` self-heals**: resolve the name, `conversations.join`,
  repost. Joining also means the bot survives a channel later converting to
  private, which an outside-poster grant does not.
- **Every error is translated** into what to do about it, and says plainly
  whether the fix is in this repo or org-level. A QA engineer must never have
  to read Slack's API reference to interpret a red build.

**The one thing that cannot be automated is a private channel**, per the table
above. The reporter's `channel_not_found` message names the `/invite` fix
directly, so nobody has to work it out from Slack's API reference.

### Two supported transports, and their precedence

```
1. SLACK_WEBHOOK_URL              per-repo secret — wins whenever present
2. SLACK_BOT_TOKEN + SLACK_CHANNEL
3. neither                        → fail with a specific message
```

**Both are permanent.** The webhook is not a deprecated path awaiting
removal — it is how a repo opts **out** of the shared bot when it needs a
destination the bot cannot serve: a private channel nobody wants to invite a
bot into, or a Slack workspace the app was never installed in. Setting
`SLACK_CHANNEL` remains the default and covers every ordinary case.

**Do not flip the order.** A webhook is a repo-local secret somebody created
on purpose, and its destination may be invisible to us. The bot token, by
contrast, is inherited: it appears in every QA repo the instant an admin
creates it. Bot-first would therefore silently redirect the reporting of
repos that changed nothing, away from a destination someone chose, to the org
default channel. Explicit beats inherited, the same way a repo secret
overrides an org one.

The cost of this ordering is one confusing case — a repo that sets
`SLACK_CHANNEL` while a webhook secret still exists sees nothing change.
`postSlack()` warns in the run log when both are configured and names the fix.
**Switching a repo from its webhook to the shared bot means deleting the
`SLACK_WEBHOOK_URL` secret**, not just setting the channel.

`slackConfigError()` checks in the same order as `postSlack()`, deliberately:
a guard that disagrees with the transport it guards either blocks a run that
would have posted fine, or waves through one that cannot post at all.

## Conventions

- **Changelog.** A change that consumer repos would notice gets an entry under
  **Unreleased** in `CHANGELOG.md`, in the same PR, with an **Action** line
  when a sync alone is not enough. The sync skill shows these to QA engineers.
- **npm 10.9.8 only.** CI pins it. Regenerating `package-lock.json` under
  npm 11 prunes nested deps and breaks `npm ci`. Validate with
  `npx npm@10.9.8 ci`.
- **`retries: 1`.** One retry separates flake from a real bug; more wastes CI
  time and money.
- Node 22.

## Infra — there is none

**This repo contains no infrastructure code, and reporting needs no cloud
account.** Both destinations are HTTP APIs reached with a token:

- **TestLedger** — `TESTLEDGER_API_URL` and `TESTLEDGER_PROJECT_ID` (variables), `TESTLEDGER_TOKEN`
  (secret).
- **Slack** — `SLACK_CHANNEL` (variable) plus the inherited
  `SLACK_BOT_TOKEN`, per the section above.

**To onboard a new repo cloned from this one:** set `SLACK_CHANNEL` if the org
default is not the channel you want, and confirm the TestLedger project ID. Nothing
else — no Terraform to apply, no role to provision, no per-repo cloud secret.

Renaming the repo is safe: nothing derives a resource name from
`github.event.repository.name` any more.
