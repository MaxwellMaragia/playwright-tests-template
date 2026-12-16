---
name: migrate-testledger-project
description: Migrate a TestLedger project export into a QA test repo — from unzipped export ZIP to first green CI run publishing to the TestLedger viewer. Interviews for the export path, target repo and environments; handles credential scrubbing, environment mapping, fixtures inventory, workflow wiring and verification. Use when asked to migrate a TestLedger project, import a TestLedger export, or set up a test repo from TestLedger.
---

# Migrate a TestLedger project to GitHub Actions

You take one TestLedger export ZIP and produce a repo where the tests run in CI on
Ubicloud and publish results to the TestLedger viewer. The person running this is
a QA engineer who may never have set up a GitHub repo — never ask them to write
YAML, a glob, or a git command; derive everything and show them what you did.

Reference implementations (read before generating anything):
- Boilerplate structure: `RingierIMU/growth-day-qa-cypress` / `-playwright`
  (cells, tenants.json, reporting chain, `add-test-workflow` skill)
- Migration reference: `RingierIMU/ritdu-jobs-cypress` (dispatch inputs,
  env map, creds pattern)
- Runbook: the migration guide PDF pinned in the QA stream channel — this
  skill automates its steps; where they disagree, the runbook wins.

---

## Step 0 — Preflight

1. Ask for the **export ZIP path** (or already-unzipped folder).
2. Unzip to a working folder. Verify the expected layout (standard Cypress,
   post-2026-08-13 exports): `cypress/{e2e,fixtures,support}/`, `manual-tests/`,
   `config/environments/`, `cypress.config.js` (root, no folder overrides),
   `package.json`, `README.md`. Mixed exports put Playwright in `playwright/`.
3. **Date the export — but check freshness per framework, AFTER step 1's
   detection.** Older exports are stale layouts with known defects (flat
   `e2e//support/` at root, missing fixtures/harness, corrupted default
   params, unsafe `.gitignore`). Freshness markers:
   - Export contains Cypress → `cypress/support/testledger_commands.js` and
     `cypress/support/setup-node-events.js` must exist.
   - Playwright-only export → the Cypress markers legitimately don't exist;
     judge freshness by the standard layout (`playwright/` or `tests/` +
     root config, `plans.json` present on post-2026-08-19 exports) instead.
   If the applicable markers are missing, stop and tell the user to
   re-export from TestLedger — do not hand-patch a stale export.
4. Read the export README: note the **skipped cases** list (cases with no
   stored code) and the **fixtures** warning. Both go in the final report.
5. **Read `plans.json`** (root of exports made after 2026-08-19) — it carries
   every TestLedger plan: name, exact case list (with resolved `path`s), environment,
   browser/viewport, stability flag, and cron schedules (**UTC, confirmed**).
   This file is the source of truth for the plans layer — see Step 5b.
   Cases with `path: null` had no exportable file — list them in MIGRATION.md.
   Older exports have no `plans.json`: ask the user for each plan's detail
   instead (screenshot of the plan page: name, case list, environment,
   viewport, schedule) and record it in MIGRATION.md.

## Step 1 — Detect framework(s), then clone the matching template

- `*.cy.js` under `cypress/e2e/` → Cypress. `*.spec.ts` under `playwright/`
  (or `tests/`) → Playwright. `newman/` → Postman collections.
- **Newman/API tests: not wired yet** — deferred per the agreed focus order
  (Cypress+Playwright first). The gap is small (runner is trivial; exported
  collections need their embedded secrets scrubbed) and is next in line.
  Record the collections in MIGRATION.md; wire no workflows; delete nothing.

**Already inside a template clone? Skip cloning.** If the current repo has
`tenants.json` and `.claude/skills/add-test-workflow/` (the template's
fingerprint), the QA already cloned — import the export into THIS repo and
skip the rest of this cloning block. Sanity-check the framework matches the
export's target (a Playwright clone can't host a Cypress migration — say so
and stop).

**Otherwise, clone the template — the user confirms, never chooses blind.**
The detected (or converged-target) framework picks it: Cypress →
`RingierIMU/growth-day-qa-cypress`, Playwright → `-playwright`. Say which and
why, get a yes, then create the team repo from it (name:
`ritdu-<product>-<framework>`, private, under RingierIMU):
`gh repo create RingierIMU/<name> --template RingierIMU/growth-day-qa-<fw> --private --clone`
(`--clone` matters: without it only the remote is created and you'd keep
working in the wrong directory — `cd` into the fresh clone before anything
else. If the template flag fails because the repo isn't marked as a GitHub
template, clone + push to a fresh repo instead). The template brings
hardened workflows, Ubicloud, the reporting chain and Slack (channel
variable) — never overwrite the template's `.github/` with exported files.

**Then import the export into the clone — explicitly, file by file:**
1. Copy the export's `cypress/e2e/` (or Playwright `tests/`), the project's
   own support files (`cypress/support/testledger_commands.js` + harness files),
   `cypress/fixtures/`, `manual-tests/`, `plans.json`, and the env configs.
   **Rename any spec file whose name contains an apostrophe (`'`) or
   parentheses (`(` `)`)** while
   copying — Cypress injects the spec-file list into a single-quoted string,
   so a `'` in a filename silently breaks EVERY privileged command
   (`cy.task`, `cy.readFile`, …) in that spec; with the template's reporter
   calling `cy.task` in after-hooks, such specs fail before their assertions
   run. Rename the FILE only — `it()`/`describe()` titles keep their
   apostrophes/parens, so TestLedger test identity and artifact matching are
   unaffected. Parens are a SECOND failure mode: `--spec` treats `( )` as
   pattern syntax, so a literal paren path matches nothing and the spec is
   SILENTLY DROPPED while the run stays green (caught 2026-08-23: a cell ran
   38 of its 40 planned specs).
   Record the renames in MIGRATION.md: a re-export brings the old names back.
2. **Merge `package.json`, never replace it**: keep every template dependency
   (reporting chain, junit-report-merger, notification tooling) and ADD the
   export's pinned harness deps. If a dep exists in both, the template's
   version wins unless the export's specs demonstrably need theirs.
   **If an export plugin peer-caps below the template's runner version**
   (e.g. `cypress-real-events@1.11` vs `cypress@15` → npm ERESOLVE): bump
   the PLUGIN to a release that declares the template's major. Never
   downgrade the runner, never set `legacy-peer-deps` (it changes `npm ci`
   behaviour repo-wide). Drop export deps nothing imports (e.g. stray
   `faker` pins) instead of carrying them.
3. The template's starter/demo specs (e.g. `smoke/page-title`): keep them —
   they're the template's own smoke contract — unless the team says drop.
4. **`cypress/support/e2e.js` carries the export's command imports.** The
   template's copy is empty — it registers nothing — so this one is a
   straight copy of the export's half. Drop those imports and all specs fail
   on unknown commands.
5. **`cypress.config.js`/`playwright.config` is a MERGE point, never a copy —
   it goes wrong loudly both ways:**
   - the template's stays the base
     (viewport contract, reporters); wire IN the export's
     `setup-node-events`/tasks (e.g. `cy.task('isMobile')` — specs branch on
     it). Carry over only project-specific values; baseUrl comes from the
     env map anyway.
- **Both Cypress and Playwright present?** Do not build a dual setup. Ask
  which portal/codebase each suite covers:
  - Split mirrors a product migration (old portal vs new) → **sunset**: target
    framework = the new portal's; the old suite rides along frozen, marked
    "dies with <portal>" in the README.
  - Otherwise → **converge**: target = the framework holding the bulk of
    living tests; offer AI-assisted conversion of the minority suite as a
    follow-up task (do not do it inline — it needs review).

  **The non-target suite ("the passenger") gets exactly this treatment:**
  1. Its own folder in the repo, separate from the target framework's tests.
  2. NO workflows, cells or schedules — it never runs automatically.
  3. One README line stating its fate and trigger: either
     "delete this folder when <old portal> is switched off" (sunset) or
     "convert these to <target framework> by <date>" (converge).

## Step 2 — Credentials (BEFORE any git init)

The export's env files hold real credentials (incl. production) with the
password baked in. The bundled `.gitignore` covers them (post-2026-07-28), but
verify anyway:

1. Build `config/environments.json` — the committable, credential-free env map:
   for each `config/environments/*.env.json`, copy every key EXCEPT `password`
   (keep `baseUrl`, usernames, `companyName`, `jobDescription`, …).
2. Create `cypress.env.example.json` (or `.env.example`) with placeholders.
3. **Newman collections carry embedded secrets too** (auth headers/variables
   baked in by the export's live Postman fetch), and filename greps can't see
   inside them: ensure the repo's `.gitignore` covers `newman/collections/`
   (the export's does — carry the rule into the clone if missing) and never
   stage those files.
4. **Grep spec BODIES, not just filenames — env files can be clean while
   specs carry live credentials inline.** Search every spec for login-style
   commands called with two string literals (`cy.login('…','…')`,
   `csrfLogin(`, `busLogin(`, and this project's own auth commands) and for
   email-shaped string literals. ANY hit = gate failure: parameterise the
   spec (env-map username + `Cypress.env` password) BEFORE the first commit
   — plaintext admin credentials in git history is the failure mode this
   gate exists to prevent. A keyword grep for "password" does NOT find
   these: the line is just `cy.login('email', 'pass')`.
5. `git init; git add -A; git diff --cached --name-only | grep -i env` —
   the ONLY hits allowed: `environments.json`, the example file. Then also
   `git diff --cached --name-only | grep -i newman` — must return NOTHING.
   Anything else: fix `.gitignore` and re-verify. Never proceed past this
   gate on a failure.
6. Tell the user which secrets CI needs: password secrets — **one per
   distinct password found**, not automatically one shared
   `CYPRESS_PASSWORD` (a project with per-role accounts needs e.g.
   `CYPRESS_ADMIN_PASSWORD` / `CYPRESS_EMPLOYER_PASSWORD` /
   `CYPRESS_SEEKER_PASSWORD`); plus `TESTLEDGER_TOKEN`, and variables
   `TESTLEDGER_API_URL` (current URL is in the channel bookmarks),
   `TESTLEDGER_PROJECT_ID`.
7. **One IT-admin request per new repo** (agreed with Max + IT 2026-08-20)
   — two secrets only an admin can grant, done in one go. Don't write the
   request by hand: have the user run `npm run admin-request` and paste the
   printed message in `#pe-devs` (the template README's "First-time setup"
   section and `docs/qa-secrets-admin-setup.md` are the source of truth for
   the flow and the admin steps). Until the Slack secret is granted: no
   Slack messages (the run log says exactly that). Until
   `WORKFLOW_GEN_TOKEN` exists: `cleanup-failed-workflows` shows red every
   few hours (harmless) and failed runs generate no automatic rerun.

## Step 3 — Fixtures inventory

`grep -rn "cy.fixture(\|selectFile\|fixtures/" cypress/e2e/ cypress/support/`
and build the list of referenced files vs what `cypress/fixtures/` contains.
Current exports bundle fixtures (TestLedger's 7 stock files + any project fixtures,
project winning on name collisions), so normally everything resolves — this
step is a VERIFY, not a rebuild. For any referenced file that's genuinely
missing: generate a placeholder where trivial (a one-page PDF, a small PNG)
and list it as "recreate properly" in the final report. A missing fixture = a
failing spec, so none may be skipped silently.

## Step 4 — Environments and stale data

1. Flag dead URLs in the env map (TestLedger's `qa` env usually points at an
   expired PR stack — blank it and note that `qa` requires a `base-url` at
   dispatch).
2. Flag duplicate keys (`BASE_URL` vs `baseUrl`) and normalise to what the
   config actually reads.
3. Map environments to the boilerplate's `tenants.json` if the target repo
   uses cells (one slug per environment/brand). **This is a four-file
   change, not one** — replacing the template's demo tenants means touching:
   1. `tenants.json` (keys must be lowercase slugs: a-z, 0-9, single hyphens,
      not starting with a viewport name — `desktop`, `wide`, `ipad`,
      `mobile`)
   2. the `environment` choice list in `on-demand-tests.yml` — must match
      `tenants.json` exactly; `workflow-invariants.test.mjs` checks it
   3. the watched-workflow list in `generate-failed-rerun.yml`
   4. `.claude/CLAUDE.md`
   (The failed-rerun allowlist is built from `tenants.json` and the heartbeat
   picks its canary at run time, so neither needs an edit.)
   Plus a decision on the demo cells + demo spec (delete or keep). Run
   `script-tests` after — the invariant tests catch most misses.

## Step 5 — Workflow

Generate from the boilerplate's `add-test-workflow` skill when the repo is
cloned from a boilerplate — do not reinvent it. What migration ADDS on top of
the generated cell:

- `workflow_dispatch` inputs: `environment` (choice from the env map),
  `base-url` (override for ephemeral stacks), `spec` (optional filter),
  plus the `viewport` choice input (see the viewport contract below).
- Publisher `environment-id` = the selected environment slug, never a
  hardcoded value.
- Secrets wiring: `CYPRESS_PASSWORD` → `CYPRESS_password` env var (password
  only via secret; usernames from the env map).
- Hardening (verify, the boilerplate may already have it): triggers =
  dispatch/cron only; `permissions: contents: read` and nothing else;
  `persist-credentials: false`.
- JUnit chain: per-spec XML → merge (`jrm`) → single file for the publisher;
  guard the empty case (skip publish + warn when zero testcases — defect #11).
- Slack notification per run — the standard: org-level qa-test-reporter bot
  token (`SLACK_BOT_TOKEN`, inherited by template clones) + the
  `SLACK_CHANNEL` repo variable (default channel applies if unset). Verified
  on the reference repo 2026-08-18. Repos not cloned from a template must be
  added to the org secret's list (ask Max). Webhook override
  (`SLACK_WEBHOOK_URL` secret) takes precedence when set — private channels
  etc. The notify step must be `continue-on-error` and skip silently when no
  transport is configured (see the reference repo's "Notify Slack" step).

## Step 5b — Rebuild the plans layer from plans.json

Each TestLedger plan becomes ONE of two things, and the mapping is mechanical:

1. **Plan with schedules → one scheduled cell** (via `add-test-workflow` in
   template repos, or the reference repo's cell pattern). Feed the answers
   straight from the plan — never re-interview the user for data the file has:
   - spec = the plan's case `path`s, comma-joined, quoted — **the exact list,
     never folder globs** (hard rule below; prod plans especially).
     **Apply the filename rename map first**: plans.json still carries the
     ORIGINAL names, so any spec renamed at import (apostrophes/parens) must
     have its plan path rewritten too, or the cell silently drops it — the
     exact bug the rename exists to prevent. Record the old→new map in
     MIGRATION.md (a re-export needs it again).
   - environment = `environments[0].key`
   - cron = the plan's cron string verbatim (TestLedger UTC = GitHub UTC, no math)
   - viewport = the plan's, expressed in the clone's viewport contract
     (see "Viewport contract — detect it first" below): desktop plans →
     `desktop` (1366x768), mobile plans → `mobile` (414x896)
   - cell name = `<suite>-<viewport>-<tenant>` (e.g.
     `sanity-desktop-prod`) — the viewport is a REQUIRED middle segment:
     without it, a suite's desktop and mobile cells collide on filename,
     concurrency group and results artifact
   - **Everything above is HARDCODED into the cell — scheduled workflows must
     never read `workflow_dispatch` inputs for env/spec/viewport.** Cron
     events populate NO inputs: an input-driven workflow fired by cron gets
     empty values, and an empty spec silently expands the run to the FULL
     suite — on a prod plan that's the exact disaster the exact-list rule
     exists to prevent. Inputs belong only to the manual on-demand workflow;
     never add a `schedule:` trigger to an input-driven workflow.
   - **Bake two guards into every cell**, before the run step: abort if the
     spec list is EMPTY (an empty `--spec` does not fail — Cypress silently
     runs EVERY spec, the full-suite-on-prod disaster), and abort if the
     spec COUNT differs from the number the plan defines (catches silent
     list drift after renames/deletions).
   - Verify the generated cell passes `TESTLEDGER_RUN_URL` (publish step
     `id: testledger` → Slack env) — older generator versions may lack it; patch
     the generated file if so.
   - **Artifacts/video — parity means FAILURE-ONLY.** Old TestLedger kept
     video/screenshots only for FAILED tests (verified 2026-08-20). The
     stock template ships `video: false` (no video at all); keep-everything
     is MORE than parity and uploads hundreds of MB per green cell run into
     a viewer that never deletes. For parity: set `video: true` PLUS an
     `after:spec` hook that deletes the spec's `.mp4` when no attempt of
     any test failed (a pass-on-retry keeps its video — flaky is evidence).
     **Cypress keeps ONE handler per event**, so if anything else in
     `setupNodeEvents` already registers `after:spec`, chain onto it rather
     than replacing it. Reference implementation:
     ritdu-jobradar24-cypress `cypress.config.js`.
     Also set `artifacts-upload: all` on the publisher step: its default
     (`failed`, a run-level gate) skips upload on green runs — which
     silently drops the flaky pass-on-retry videos the runner kept.
     And derive the publisher paths from `ARTIFACT_DIRS` (one path per
     line — `artifacts-path` is not comma-separated), listing only
     directories that exist and are non-empty; the stock manifest step
     hardcodes `cypress/screenshots` and would silently drop videos.
   - Browser: `plans.json` records what TestLedger ran (usually `chrome`); the
     template cells deliberately run Electron (no browser provisioning).
     Don't silently auto-switch — TELL the team when a plan specifies a
     different browser, and note it in MIGRATION.md; real-Chrome parity is a
     deliberate later choice (browser-actions/setup-chrome), not a default.
2. **Plan without schedules → a dispatch preset**: record its name + exact
   spec list + environment in MIGRATION.md (and the repo README) so a QA can
   run it on demand by copy-pasting the spec value. (When the repo gains a
   plans-dropdown, these become its entries.)

Offer schedules as dispatch-only first (cron written but commented) so the
team verifies each cell once by hand before it runs unattended — especially
the plans targeting PRODUCTION.

## Playwright migrations — command differences

The flow is identical; the Cypress-specific mechanics are not. For a
Playwright target: run with `npx playwright test` (not `npx cypress`);
JUnit comes from `--reporter=junit` via `PLAYWRIGHT_JUNIT_OUTPUT_FILE` and is
a SINGLE file — **no jrm merge step**; fixtures live in the Playwright
template's own structure (no `cypress/fixtures`); credentials follow the
template's env pattern rather than `CYPRESS_*` vars; the viewport contract
is shared with the Cypress template (detect which generation, below). Where this
skill says a Cypress command, translate — if a step has no obvious
Playwright equivalent, STOP and say so rather than improvising.

## Step 6 — Local smoke, then CI smoke

1. Pick 1–2 READ-ONLY specs (logged-out search/browse/static-page). Never a
   spec that posts jobs, signs up, applies, or pays. If unsure whether a spec
   writes, treat it as writing.
2. `npm ci && npx cypress run --spec <read-only spec>` locally. Quote wildcards
   around filenames containing `(` `)` — `--spec` is a glob.
3. Triage failures into: migration issue (fix now) vs app-changed/stale test
   (report, don't chase) vs missing fixture (step 3 list) vs **plan-chained
   spec** — a spec whose first command is a `cy.get`/click with no `cy.visit`
   or login relied on TestLedger running it after earlier cases in a test plan
   (shared session/state). Standalone it can never pass; it needs a preamble
   (login command + navigation) added. Detect these up front: grep specs whose
   body reaches an element before any `visit`/login call.
4. Fixture paths *(legacy exports only — fixed since 2026-08-13)*: old flat
   exports shipped `fixtures/` at root while specs reference
   `cypress/fixtures/...` literally — mirror the folder, or better, re-export.
4. Push, dispatch the same spec in CI, confirm: green job → results + correct
   environment in the viewer → artifacts present.

## Step 7 — Final report (always produce)

A `MIGRATION.md` in the repo recording: export date/source project; cases
skipped by TestLedger (no stored code); fixtures to recreate; frozen/sunset suites
and their trigger for deletion; specs failing for app-change reasons; env
slugs and their secrets/variables; what was verified green and when. This file
is the handover — a colleague must be able to take over from it alone.

## Hard rules

- **Production schedules use the exact case list from plans.json — NEVER
  folder globs.** TestLedger plans are curated prod-safe selections; the same
  folders also contain cases that publish real jobs or touch payments.
  A folder glob against prod is how a scheduled run posts live job ads.
- Desktop viewport = 1366x768 (what TestLedger plans ran with; migration
  fidelity). Mobile = 414x896. Don't "improve" viewport sizes during
  migration — that's a post-cut-over decision from analytics.

## Viewport contract — detect it first (the template changed 2026-08-19)

Template clones are snapshots; two generations exist in the wild. Check the
clone's `cypress.config.js` (Playwright: the template's runner config) BEFORE
writing any workflow, and emit cells in the SAME contract:

- **Named viewports (current)**: config contains `const VIEWPORTS = {` and
  reads `process.env.VIEWPORT`. Every suite-running workflow MUST set
  `VIEWPORT: <name>` (`desktop`, `wide`, `ipad`, `ipad-landscape`, `mobile`)
  — unset is rejected by `workflow-invariants.test.mjs`, and any leftover
  `MOBILE_VIEWPORT:` line fails the same test on purpose. The on-demand
  input is a `viewport` choice, not a boolean.
- **Boolean (pre-2026-08-19 clones)**: config reads
  `process.env.MOBILE_VIEWPORT === 'true'`. Cells set
  `MOBILE_VIEWPORT: "true"|"false"`; on-demand exposes `is-mobile`.

Never mix the two in one repo, and never assume from the template name —
only the config file on disk tells the truth. Mixing them is silent: the
config ignores the env var it doesn't read and runs at the DEFAULT viewport,
which is the exact wrong-viewport class of bug the contract exists to stop.

- Never commit or push credentials; the step-2 gate is not skippable.
- Never run the full suite as part of migration — side effects on shared
  staging are the team's call, not the skill's.
- Never modify test assertions to "make them pass" — stale tests get reported,
  not silently fixed.
- Leave changes staged/committed locally for user review before any push,
  and never push to `main` of a shared repo without the user saying so.
