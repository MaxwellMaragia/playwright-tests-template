# QA Repo Secrets — Admin Setup

For **whoever administers your GitHub organization and your Slack workspace**.
A QA engineer sends you the message printed by `npm run admin-request`. If the
repo lives under a personal GitHub account, that person is their own admin and
can follow this page themselves.

A QA test repo needs two secrets before its first run:

| Secret | Lives on | What it does |
|---|---|---|
| `WORKFLOW_GEN_TOKEN` | the repo | lets the repo commit and delete its own rerun workflow files — the QA engineer creates it, an org owner approves it if the org requires approval |
| `SLACK_BOT_TOKEN` | the org (shared by every QA repo) or the repo | posts test results to Slack |

---

## 1. `WORKFLOW_GEN_TOKEN` — approve the request

The QA engineer creates this token themselves and saves it in their own repo.
**You never see or need the value.** Your job is to approve the request and to
check it is not asking for too much.

> Only organizations that require approval for fine-grained tokens raise a
> request. If your org does not, or the repo is under a personal account,
> there is nothing to approve: skip to [Check it](#check-it).

### Approve it

1. Go to **Organization settings → Personal access tokens → Pending
   requests** (`https://github.com/organizations/<your-org>/settings/personal-access-tokens/pending_requests`).
2. Find the request **by the name in their message**. That is normally
   `qa-workflow-gen-<repo-name>`, but the name is theirs to choose, so trust
   the message over the convention. Their own name is in the message too.
3. Check it before approving:

   | Should say | |
   |---|---|
   | Repository access | **one repository**, the one they named |
   | Metadata | Read — added automatically, cannot be removed |
   | Contents, shown as `code` | Read and write |
   | Workflows | Read and write |
   | Anything else, **Actions** included | No access |

   The whole request should summarise as *Read access to metadata, Read and
   Write access to code and workflows*. Nothing here needs **Actions** — the one
   Actions API call in these repos uses the built-in `GITHUB_TOKEN`, not this
   token.

4. Click **Approve**.

Ask them to narrow anything requesting more than one repo, or any permission
beyond those two. `Workflows: Read and write` lets the holder commit a workflow
file, and a workflow file runs code with access to that repo's secrets — so the
narrower the repo list, the smaller the problem if the token ever leaks.

**An empty queue does not mean there is nothing to do.** It can equally mean
the request was already approved or denied, or that the token was created under
the wrong **resource owner** — if they picked their own account instead of the
organization that owns the repo, no request is ever raised and the token can
never reach the repo. Ask them to confirm the resource owner on the token's own
page, then run the check below.

### Check it

Repo → **Actions** → **cleanup-failed-workflows** → **Run workflow**. **The
whole run has to go green, not just the first step.** *Verify
WORKFLOW_GEN_TOKEN is configured* only checks that the secret is not empty — a
token that is unapproved, expired, or owned by the wrong account passes it and
then fails the next step, *Checkout main with PAT for push*.

**That is an approval and authentication test, not a permission test.** Checkout
only reads. With no leftover `failed-*.yml` in the repo the sweep exits before
it pushes, so a read-only token can still produce a fully green run. The
permission table in step 3 above is the only place the two write permissions get
checked, which is why it is worth reading properly. They are first exercised for
real when a cell fails and a rerun workflow gets committed.

### When it expires

The QA engineer regenerates it and saves the new value themselves. If the org
asks for approval again, approve it again — same checks as above.

---

## 2. `SLACK_BOT_TOKEN`

The bot token of a Slack app that posts test results. Create the app once per
Slack workspace and share its token across every QA repo by storing it as an
**organization** secret; or store it as a **repository** secret on a single
repo. The workflows read `secrets.SLACK_BOT_TOKEN` either way.

Symptom when a repo cannot see the secret: the last step of the run fails with
`Cannot post to Slack: No Slack destination configured.`

### Create the Slack app (once per workspace)

Installing an app to a workspace usually needs a **Slack workspace admin**.

1. Go to `https://api.slack.com/apps` → **Create New App** → **From scratch**.
   Name it something like *QA Bot* and pick your workspace.
2. **OAuth & Permissions → Bot Token Scopes** — add these four and no more:
   `chat:write`, `chat:write.public`, `channels:read`, `channels:join`.
3. **Install to Workspace** (or request installation, if your workspace needs
   admin approval).
4. Copy the **Bot User OAuth Token**. It starts with `xoxb-`.

### Store the token on GitHub

**As an org secret (shared by every QA repo):**

1. **Organization settings → Secrets and variables → Actions → New
   organization secret**.
2. **Name:** `SLACK_BOT_TOKEN`. **Value:** the `xoxb-` token.
3. **Repository access:** **Selected repositories**, then tick the QA repos.
4. Click **Add secret**.

To add a new repo later: click the pencil next to `SLACK_BOT_TOKEN`, find
**Repository access**, click the gear or **Manage**, tick the repo, **Apply**,
then **Update secret**. You do not need the token value for this.

**As a repo secret:** repo → **Settings → Secrets and variables → Actions →
New repository secret**, same name and value.

### Change the token value

Copy the new **Bot User OAuth Token** from the app's **OAuth & Permissions**
page, then click the pencil next to `SLACK_BOT_TOKEN` wherever it is stored,
paste into **Value** and click **Update secret**. Every repo that reads it picks
up the new value on its next run.

### Check it

Re-run the job that failed. The step *Post run summary to Slack* should pass,
and a message should appear in the repo's Slack channel (the `SLACK_CHANNEL`
variable). A private channel additionally needs the bot invited:
`/invite @<your bot>` in that channel.

### Optional — cover new repos automatically

For an org secret, change **Repository access** from **Selected repositories**
to **Private repositories** (or **All repositories**). New repos are then
covered from day one.

Scope note so you can decide: any workflow in any covered repo could then use
the token. It is post-only — it cannot read Slack messages, files or private
channels — and the value can be rotated as above.

---

## Who does what

| Task | Who |
|---|---|
| Create `WORKFLOW_GEN_TOKEN` and save it on the repo | QA engineer |
| Approve the `WORKFLOW_GEN_TOKEN` request | GitHub org owner/admin |
| Create the Slack app and install it | Slack workspace admin |
| Store `SLACK_BOT_TOKEN` and give repos access | GitHub org owner/admin |
| Set `SLACK_CHANNEL` and the TestLedger variables | QA engineer |
| Ask for any of the above | QA engineer, through your team's usual admin channel |
