# Changelog

Changes to this template that matter to repos created from it. Newest first.
Pull them into your repo with the `sync-from-template` skill ("sync from the
template"); it shows you the entries added since your last sync.

Each entry says what changed and, when your repo needs more than a sync, what
to do: **Action** lines.

Maintainers: add an entry under **Unreleased** in the same PR as any change a
consumer repo would notice, and cite the PR number once the PR is open — the
sync skill uses it to tell which entries a repo already has, so cite the PR
that merges into `main` (not one merged into another branch). Use an
**Action** line only for work a sync does not do. When it merges, the date
heading replaces Unreleased.

## Unreleased

- **Demo tenants point at public test sites.** `tenants.json` is now
  `bm → https://example.com` and `brk → https://httpbin.org`, and the smoke
  test asserts the title `Example Domain`. The suite stays deliberately
  asymmetric: `smoke-bm` passes, `smoke-brk` fails to exercise the rerun path.
  **Action:** none if you replaced the demo tenants with your own; keep your
  `tenants.json` and specs when syncing.
- **GitHub-hosted runners.** Every cell, the on-demand workflow and the
  failed-rerun template now run on `ubuntu-latest` instead of
  `ubicloud-standard-2`, so a fresh repo runs with no runner provider set up.
  `.github/actionlint.yaml` (which only declared the Ubicloud label) is gone.
  **Action:** if you use Ubicloud or another custom runner, put your label back
  in the `runs-on:` line of each cell.
- **No org-specific naming left.** The PAT-name suggestion no longer strips a
  `ritdu-` prefix (long names are simply truncated to 40 characters), and the
  package names are now `cypress-tests-template` / `playwright-tests-template`.
- **Yuvee is now TestLedger.** Every reference is renamed, settings included:
  `TESTLEDGER_API_URL` and `TESTLEDGER_PROJECT_ID` (variables),
  `TESTLEDGER_TOKEN` (secret). The publish step uses
  `MaxwellMaragia/testledger/publisher@v1` and reads its
  `testledger-run-url` output; the `migrate-yuvee-project` skill is now
  `migrate-testledger-project`.
  **Action:** recreate the three settings under their new names (repo or
  org level) and delete the old `YUVEE_*` ones.
- **Public template, no org ties.** The README, admin setup doc and
  `npm run admin-request` message no longer name a company, admin handle or
  Slack channel: they say *your admin* (your GitHub org owner / Slack
  workspace admin) and *your* `SLACK_CHANNEL`. The sync skill now fetches
  from `MaxwellMaragia/playwright-tests-template`.
- **Slack secret renamed to `SLACK_BOT_TOKEN`.** Every workflow now maps
  `secrets.SLACK_BOT_TOKEN` (was `secrets.GROWTHDAY_QA_SLACK_BOT_TOKEN`).
  **Action:** store your Slack app's bot token as a `SLACK_BOT_TOKEN` secret
  (repo or org level) — see `docs/qa-secrets-admin-setup.md` — or keep your
  old secret name by editing the `SLACK_BOT_TOKEN:` env line in each cell.
- **`PAUSE_SCHEDULES` variable.** Scheduled jobs skip when the repo variable
  `PAUSE_SCHEDULES` is `true`; manual runs are unaffected. The template repo
  sets it so it never runs on a timer. Repos made from the template do not
  inherit variables, so nothing changes for them unless they set it.

## 2026-10-09

- **Heartbeat picks its own cell.** The weekly heartbeat no longer watches a
  hardcoded cell. It picks the cell with an active schedule that should have
  fired most recently, sets its freshness window from that cell's cron, and
  counts only scheduled runs. With no scheduled cell it posts a quiet note
  instead of an alert. Adding, pausing or deleting a cell no longer touches
  `heartbeat.yml`. (#36)
- **`add-test-workflow` works without the demo cell.** It used to read
  `smoke-bm-tests.yml` as its reference; it now uses its own template when
  that file is gone. (#37)
- **Folder paths end in `/`.** Playwright matches each path argument as a
  pattern, so `tests/Search_Page` also ran `tests/Search_Page_Filters/` and
  any other folder starting with the same name. Cells now write
  `tests/<folder>/`, and `workflow-invariants.test.mjs` fails a folder path
  without the slash. (#37)
  **Action:** after syncing, add the trailing `/` to folder paths in your own
  cells if `script-tests` reports any.
- **Tenants drive the rerun allowlist.** The failed-rerun generator builds
  its tenant list from `tenants.json`, so the regex and its test fixtures are
  no longer edited per repo. A new test checks that the `environment` choices
  in `on-demand-tests.yml` match `tenants.json`. (#40)
  **Action:** if any `tenants.json` key is not a lowercase slug (a-z, 0-9,
  single hyphens) or starts with a viewport name (`desktop`, `wide`, `ipad`,
  `mobile`), rename it; failed-run reruns stop until you do.
- **`add-test-workflow` accepts hyphenated tenants** in its final checks
  (`TENANT: admin-prod` used to be reported as a failure). (#40)
- **This changelog.** (#40)
- **New skill: `modify-test-workflow`.** Move, pause or remove a cell's
  schedule, add one to a manual-only cell, or add and remove specs. (#34)
- **New skill: `sync-from-template`.** Brings template changes into your repo
  with a three-way merge on a branch. (#33)
  Repos created before this need the skill file copied in once by hand;
  after that, syncs keep it current.
- **README:** token expiry check, the workflow skills, and template sync.
  (#35)

## 2026-10-08

- **New workflow: `token-expiry-check`.** Every Tuesday it checks that
  `WORKFLOW_GEN_TOKEN` still works and posts the days left to Slack; it
  alerts with `@channel` in the last week and when the token is expired,
  missing or has no access. (#31, #32)
  It uses the Slack settings and token you already have, so the sync is all
  it needs.

## 2026-09-23

- **Release under test on the TestLedger run page.** Cells read `<base>/release.txt`
  from the site under test and pass it to the publisher as `ref-context`,
  shown as "Release" in the viewer. (#30)
  **Action:** your own cells are not in the template, so add the "Resolve
  release under test" step and the `ref-context` input to each one (the sync
  skill offers the edit per cell).
- **Artifacts attached to the right test** when one test title is a prefix
  of another. (#29)

## 2026-09-09

- **Heartbeat separates the pulse from the outcome.** "Did a scheduled run
  happen recently" and "how did the last run end" are now two separate
  signals in the message. (#28)
- **README:** day-to-day guide, and the real error message for an expired
  `WORKFLOW_GEN_TOKEN`. (#27)

## 2026-08-24

- **Heartbeat names itself after the repo** instead of "Sports", or after
  `PROJECT_LABEL` if you set one. (#26)
- **Hyphenated tenants work with base-URL overrides** (`crm-base` →
  `CRM_BASE_BASE_URL`). (#25)
- **`npm run admin-request` shortens long token names** to GitHub's
  40-character limit. (#25)

Earlier history: `git log` in this repo.
