# playwright-tests-template

A template for Playwright end-to-end test suites. Cells run on a schedule in GitHub
Actions, publish results to TestLedger, and post a summary to Slack.

Tests live in `tests/`. See [.claude/CLAUDE.md](.claude/CLAUDE.md) for how
the cells, viewports and reporting chain fit together.

## First-time setup

A new repo made from this template needs two secrets before its first run. You
create one of them yourself; your admin approves it and sets up the other.

> **Who is "your admin"?** This template is not tied to any organization.
> Wherever this page says *your admin*, read: **whoever owns your GitHub
> organization** (to approve tokens and org secrets) and **your Slack
> workspace admin** (to install the Slack app). Reach them however your team
> normally does. If the repo lives under your **personal** GitHub account, you
> are the admin: no approval is needed, and you follow
> [docs/qa-secrets-admin-setup.md](docs/qa-secrets-admin-setup.md) yourself.

Everything else — `SLACK_CHANNEL` and the TestLedger settings — you set under
**Settings → Secrets and variables → Actions** with no help needed.

### Step 1 — Create your `WORKFLOW_GEN_TOKEN`

Two workflows in this repo commit files into `.github/workflows/`, which the
built-in `GITHUB_TOKEN` is not allowed to do. That is what this token is for.

1. Click your profile picture, top right. Choose **Settings**.
2. Scroll to the bottom of the left menu. Click **Developer settings**.
3. Click **Personal access tokens**, then **Fine-grained tokens**.
4. Click **Generate new token**.
5. **Token name:** `qa-workflow-gen-` followed by **this repository's own
   name** — so in a repo called `my-app-cypress`, that is
   `qa-workflow-gen-my-app-cypress`. Keep the convention: it is how
   your admin finds your request in the approval queue, and it is what Step 3
   suggests. Unsure of the exact string? Run `npm run admin-request` first and
   copy the name it offers.
6. **Resource owner:** the **organization that owns this repo** — or your own
   account, if the repo is under your personal account
7. **Expiration:** 1 year, or the longest allowed. The weekly token check
   warns you in Slack during the token's last week — see
   [Keeping your token alive](#keeping-your-token-alive--the-weekly-token-check).
8. **Repository access:** **Only select repositories**, then pick this repo and
   nothing else.
9. **Permissions → Repository permissions** — set exactly these two:

   | Permission | Value |
   |---|---|
   | Contents | **Read and write** |
   | Workflows | **Read and write** |

   Leave every other permission on **No access** — in particular **Actions**,
   which this token does not need. A request asking for more than the two above
   may be rejected.
10. Click **Generate token**.

Check what you built before leaving the page. The summary should read exactly:

> Repository permissions
> Read access to **metadata**
> Read and Write access to **code** and **workflows**

Two things there look wrong and are not. **Metadata: Read** is added
automatically to every fine-grained token and cannot be switched off. And
`Contents` is summarised as `code` — same permission, two names.

> [!WARNING]
> **GitHub shows the token once. Copy it now, and copy it straight into
> Step 2 — nowhere else.**
>
> - **Never paste it into Slack, a ticket, a document, a note app, or a message
>   to your admin.** Nobody needs the value but you. The approver only needs
>   the token's *name*.
> - Beware clipboard managers that keep history, and terminals that log
>   commands. Browser → GitHub secret field, in one move.
> - Lost it before saving? Do **not** create a second token. Open the same one
>   and click **Regenerate token**, then save the new value.
> - It is a credential that can write workflow files to this repo. Treat it
>   like a password, because that is what it is.

### Step 2 — Save it as a repo secret, immediately

1. Go to **Settings → Secrets and variables → Actions**.
2. Click **New repository secret**.
3. **Name:** `WORKFLOW_GEN_TOKEN` — all capitals, exactly as written.
4. **Secret:** paste the value.
5. Click **Add secret**.

Do this before asking for approval. The token already exists but stays inert
until an org owner approves it (personal-account repos need no approval), so saving it early costs nothing and losing the
value costs you a regenerate.

### Step 3 — Ask your admin

```sh
npm run admin-request
```

It asks for your token name and suggests `qa-workflow-gen-` plus this
repository's name — the same string as Step 1 — so press Enter to accept it.
Then it prints the message below with your repo, your name and the link filled
in. Send the output to your admin (see
[Who is "your admin"?](#first-time-setup)) through your team's usual channel.
Repo under your personal account? Skip this step and follow
[docs/qa-secrets-admin-setup.md](docs/qa-secrets-admin-setup.md) yourself.

If you typed a different name in Step 1, type that one here instead: the
message has to name the token that actually exists, or your admin cannot find
it.

Or copy this and fill in the capitalised parts yourself:

```text
Hi 👋

Please approve two things for a QA test repo.

REPO: <YOUR-ORG>/<PUT-YOUR-REPO-NAME-HERE>
ASKED BY: <PUT-YOUR-NAME-HERE>

1. Approve my fine-grained PAT request named:
     qa-workflow-gen-<PUT-YOUR-REPO-NAME-HERE>
   Organization settings → Personal access tokens → Pending requests.
   I have already saved the value as the repo secret — you never need it.

2. Add this repo to the SLACK_BOT_TOKEN access list (org secret),
   so the Slack step can post.

Steps: https://github.com/<YOUR-ORG>/<PUT-YOUR-REPO-NAME-HERE>/blob/main/docs/qa-secrets-admin-setup.md

Thank you!
```

The steps they follow are in
[docs/qa-secrets-admin-setup.md](docs/qa-secrets-admin-setup.md).

### Step 4 — Check it worked

Repo → **Actions** → **cleanup-failed-workflows** → **Run workflow**. The whole
run has to go green.

**What that proves:** the secret is set, your token has been approved, and it
can read this repo. A token still awaiting approval — or one you created under
your own account instead of the repo's organization — gets past the first step and then
fails *Checkout main with PAT for push*.

**What it does not prove:** the two write permissions. With no leftover
`failed-*.yml` in the repo, the sweep finds nothing to do and exits before it
pushes anything, so even a read-only token turns the run green. The permission
summary in Step 1 is the only check for those. They are exercised for real the
first time a cell fails and a rerun workflow gets committed.

Then run **token-expiry-check** the same way. A green run and a
`WORKFLOW_GEN_TOKEN OK — <N> DAYS LEFT` message in Slack confirm the token is
approved, can see this repo, and when it expires.

### Keeping your token alive — the weekly token check

Fine-grained tokens expire. When `WORKFLOW_GEN_TOKEN` does, failed-test reruns
and the cleanup sweep stop working, and the error they show is a permission
error on checkout — nothing says "expired". The `token-expiry-check` workflow
tells you before that happens.

**What it does.** Every Tuesday at 06:00 UTC it calls the GitHub
API with the token, reads the expiry date GitHub sends back, and posts the
result to your Slack channel:

| Slack message | Meaning | Run |
|---|---|---|
| `WORKFLOW_GEN_TOKEN OK — <N> DAYS LEFT` | The token works. Quiet, no `@channel`. | green |
| `WORKFLOW_GEN_TOKEN EXPIRES IN <N> DAYS` | 7 days or less left. Posted with `@channel`. | red |
| `WORKFLOW_GEN_TOKEN EXPIRED` | Expired or revoked. | red |
| `WORKFLOW_GEN_TOKEN NOT SET` | The repo secret does not exist. | red |
| `WORKFLOW_GEN_TOKEN HAS NO REPO ACCESS` | Still waiting for approval, or created under your own account instead of the repo's organization. | red |

The red alerts repeat every week until the token is fixed. If GitHub itself is
down or rate-limiting, the run fails without posting, so it never claims your
token expired when it did not.

Run it any time: **Actions → token-expiry-check → Run workflow**. The
`simulate` input previews an alert: `expired` and `missing` fake the result
without calling GitHub, while `warning` still checks the real token and only
fakes the expiry date, so it needs a working token. Leave it on `none` for a
real check.

The check runs once a week and warns when 7 days or less are left, so the
first warning arrives somewhere in the token's last week — not necessarily a
full 7 days before. Renew as soon as you see it.

**Extending the expiry — no approval needed.** Regenerate the same token; do
not create a new one.

1. Profile picture → **Settings** → **Developer settings** → **Personal access
   tokens** → **Fine-grained tokens**.
2. Open `qa-workflow-gen-<this repo's name>` and click **Regenerate token**.
   Pick the new expiration: 1 year, or the longest allowed.
3. Copy the new value straight into **Settings → Secrets and variables →
   Actions → `WORKFLOW_GEN_TOKEN` → Update**. The warning in Step 1 applies:
   never paste it anywhere else.
4. Run **token-expiry-check** by hand. Expect a green run and an `OK` message
   with the new date.

Regenerating keeps the token's name, permissions and org approval, so there is
nothing to ask your admin. Only if GitHub shows the token as pending approval,
or the check reports `HAS NO REPO ACCESS`, ask again with
`npm run admin-request` (Step 3).

## How this repo works day to day

Setup done? Then this is everything you touch afterwards.

### The workflows, in one table

| Workflow (Actions tab) | What it is | Runs |
|---|---|---|
| `<suite>-<viewport>-<tenant>-tests` | A **cell**: one suite, one viewport, one tenant. The unit everything else talks about. (The two starter cells, `smoke-bm` and `smoke-brk`, predate the naming and keep their short names) | on its own schedule |
| `on-demand-tests` | Run any part of the suite by hand — pick environment, viewport and a spec filter | when you click **Run workflow** |
| `generate-failed-rerun` | Watches every cell. When one fails, it commits a `failed-<cell>` workflow that reruns **only the failed specs** | by itself, after a failure |
| `failed-<cell>` | The rerun a failure generated. Look at the failure first, then dispatch this from the Actions tab | when you click **Run workflow** |
| `cleanup-failed-workflows` | The janitor: deletes `failed-*` workflows ~24h after their last commit | by itself |
| `heartbeat` | Weekly check that schedules still fire. It watches the cell whose schedule should have fired most recently, picked automatically; with no scheduled cell it says so instead | by itself |
| `token-expiry-check` | Checks `WORKFLOW_GEN_TOKEN` still works and posts the days left to Slack — see [Keeping your token alive](#keeping-your-token-alive--the-weekly-token-check) | Tuesdays 06:00 UTC, or when you click **Run workflow** |
| `script-tests` | Tests this repo's own tooling scripts | on pushes and PRs touching scripts, workflows, config or docs |

### Where results go

Every cell run ends in two places:

- **The TestLedger viewer** — the full report: every test, timings, and video for
  failures. The Slack message's **VIEW IN TESTLEDGER** link takes you straight to
  the run.
- **Slack** — one message per run (to the channel in `SLACK_CHANNEL`, or via a
  repo's own `SLACK_WEBHOOK_URL` secret, which wins when present): pass/fail
  counts, failed test titles, and links to the TestLedger run and the GitHub run.
  A rerun's message says which cell's failures it reran and how each one did.

Green job = tests passed. Reporting problems can never turn a green run red —
the publish and Slack steps are deliberately non-blocking.

### Changing things — ask Claude, don't hand-edit

Open Claude Code inside the repo and say what you want. Five skills ship with
it:

| You want to… | Say to Claude | Skill |
|---|---|---|
| Add a scheduled cell | "add a test workflow" | `add-test-workflow` |
| Change a cell's schedule or specs | "change the `<cell>` workflow" | `modify-test-workflow` |
| Retire a cell | "delete the `<cell>` workflow" | `delete-test-workflow` |
| Migrate a TestLedger project into a fresh clone of this template | "migrate my TestLedger export" — the full journey, see the QA runbook | `migrate-testledger-project` |
| Pull in the latest template changes | "sync from the template" | `sync-from-template` |

The three workflow skills below ask with pick-lists — you never type a path, a
cron string or YAML. Each one shows you the change before writing it,
validates the result, and leaves committing to you: commit on a branch and
open a PR. After adding or changing a cell, run it once by hand when the PR
merges (**Actions → `<cell>-tests` → Run workflow**). The migration and sync
skills work differently — see the QA runbook and
[Staying up to date with the template](#staying-up-to-date-with-the-template).

#### The workflow skills: add, change, delete

**Add a cell — `add-test-workflow`.** Asks, in order: which test folders, which
specs to leave out, your timezone and local run time (it converts to UTC and
warns when daylight saving would shift it), the tenant, the viewport, and a
suite word (`smoke`, `seo`, `regression`, …) that becomes the first part of
the cell name. It checks the name and the time do not clash with existing cells, then writes one
new file, `.github/workflows/<suite>-<viewport>-<tenant>-tests.yml`. It offers
to start the cell manual-only (schedule written but commented out) so you can
run it by hand first, and asks whether to add it to `generate-failed-rerun` so
failures get an automatic rerun.

**Change a cell — `modify-test-workflow`.** Lists this repo's cells with their
schedule and spec count (support workflows and the template's demo cells are
left out). Pick a cell, then one change:

- **Move the schedule** to a new local time. It asks your timezone every time,
  keeps the days the cell runs on (weekdays stay weekdays), and warns when the
  new UTC time falls on a different day.
- **Pause the schedule** (commented out with the date and your reason — one
  uncomment turns it back on) or **remove** it. Manual runs keep working
  either way.
- **Turn a paused schedule back on**, or **add a schedule** to a manual-only
  cell.
- **Add or remove specs.** Works on cells made by `add-test-workflow` and on
  cells from a TestLedger migration, whose spec count check it updates with the
  list. On a production cell it asks you to confirm each added spec is safe
  to run against the live site.
  Removing one spec from a folder usually turns that folder into a list of
  its remaining spec files, and new specs added to that folder later must be
  added to the cell too. When that list would be long, it can keep the folder
  with an exclusion pattern instead; then new specs in the folder are picked
  up automatically. Folder entries end in `/`: Playwright matches each path
  as a pattern, so `tests/Search_Page` would also run
  `tests/Search_Page_Filters/`.

One change per run, and it edits only that cell's file (plus, if you say yes,
a dated note in `MIGRATION.md` for a migrated cell).

**Delete a cell — `delete-test-workflow`.** Before deleting anything it shows
everything that goes: the cell file, its `failed-<cell>` rerun, its entry in
`generate-failed-rerun`, and mentions in `.claude/CLAUDE.md`. It warns if a spec would stop running in every
cell, or if a run is in progress. Then it removes the rest and tells you what
it cannot remove from here: past TestLedger runs, the Actions run history and past
Slack messages.

Hand-editing a workflow risks missing the invariants (`script-tests` will tell
you). The deep technical map lives in [.claude/CLAUDE.md](.claude/CLAUDE.md) —
written for Claude, readable by humans.

### Staying up to date with the template

This repo was created from `MaxwellMaragia/playwright-tests-template`, the
template. The template keeps improving — reporting fixes, new workflows such as
`token-expiry-check`, updated skills. But "Use this template" copies the files
once, with no shared git history, so later template changes never reach this
repo on their own, and `git merge` cannot bring them across.

To pull them in, open Claude Code in this repo and say **"sync from the
template"**.

**How it works**

1. It checks you have no uncommitted changes, fetches the template's `main`
   (no remote is added), and creates a branch `chore/template-sync-<date>`.
2. It finds the starting point: the template version this repo was created
   from (its first commit matches one template commit exactly), or the version
   recorded in `.template-sync.json` by the last sync.
3. It lists the template changes since then, with the matching
   [CHANGELOG](CHANGELOG.md) entries and any **Action** steps they ask of you.
   For each changed template file:
   - you never changed it → it takes the template's version
   - it is new in the template → it adds it
   - you deleted it (for example the demo cells) → it stays deleted
   - both sides changed it → it merges the two, line by line, against the
     starting point
4. Conflicts are shown to you, never resolved silently. The rule: your values
   stay (cell names, tenants, environments), the template's logic comes in.
   `package.json` is merged keeping your dependencies, and the lockfile is
   regenerated with npm 10.9.8.
5. It never touches your specs (`tests/`), `plans.json`, `MIGRATION.md`,
   `config/environments.json` or `.env`. The shared `fixtures/` files come
   from the template, so they are merged like any other template file. Your
   own cells are not in the template, so no merge reaches them: when a
   template change affects how cells are built, it shows the edit each cell
   probably needs and applies it only if you say yes. It also lists new
   secrets or variables a new workflow needs.
6. It runs the script tests, `npx tsc --noEmit` and
   `npx playwright test --list`, then writes the new template version to
   `.template-sync.json`, stages everything and stops. You review, commit on
   the branch and open a PR.

**When to run it:** when a template change is announced, or once a month. Each
sync brings only the changes since the last one, so small and often is easier
than rare and large. Nothing is committed until you commit; to back out, ask
Claude to abandon the sync.

### Settings this repo reads

| Name | Kind | Where it lives |
|---|---|---|
| `TESTLEDGER_API_URL`, `TESTLEDGER_TOKEN` | variable / secret | org level (shared by every QA repo) or this repo |
| `SLACK_BOT_TOKEN` | secret | org level (your admin gives this repo access, setup Step 3) or this repo — the bot token of your own Slack app; see [docs/qa-secrets-admin-setup.md](docs/qa-secrets-admin-setup.md) |
| `TESTLEDGER_PROJECT_ID` | variable | this repo — your project's id in the viewer |
| `SLACK_CHANNEL` | variable | this repo, or org level as a shared default — **your** results channel, e.g. `#qa-results`; nothing is preset |
| `WORKFLOW_GEN_TOKEN` | secret | this repo — the PAT from first-time setup |
| `SLACK_WEBHOOK_URL` | secret | this repo, optional — post through a webhook instead of the shared bot; overrides `SLACK_CHANNEL` when present |
| `PAUSE_SCHEDULES` | variable | this repo, optional — `true` skips every **scheduled** run (manual runs still work). Set on the template repo itself so it never runs on a timer; repos made from the template do not inherit it |
