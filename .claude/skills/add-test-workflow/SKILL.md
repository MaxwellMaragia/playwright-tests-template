---
name: add-test-workflow
description: Add a new scheduled test cell (GitHub Actions workflow) to this Playwright QA repo. Interviews you for folders, exclusions, schedule, tenant and viewport, then writes a correct .github/workflows/<suite>-<viewport>-<tenant>-tests.yml. Use when asked to add a workflow, add a test cell, schedule a test run, or create a new nightly/scheduled suite.
---

# Add a test workflow (Playwright)

A **cell** is one scheduled test run: `<suite>-<viewport>-<tenant>` — e.g.
`smoke-mobile-bm`, `seo-desktop-brk`. One cell = one workflow file = one Slack
message = one TestLedger run. The viewport is part of the name because a suite's
runs at different viewports are different cells, not one cell run several
ways.

Your job is to interview the user, then write ONE new file:
`.github/workflows/<cell>-tests.yml`.

The **only** other file you may ever touch is
`.github/workflows/generate-failed-rerun.yml`, only by adding one line to its
`workflows:` list, and only if the user says yes when you ask at Step 9b.
Nothing else: no `scripts/`, no `infra/`, no config, no existing test cell.

The person running this is often a QA engineer who has never written a GitHub
Actions workflow. Never ask them to type a path, a filename or a cron string.
Everything is a selectable option or something you derive and show them.

---

## Step 0 — Preflight

If `.github/workflows/smoke-bm-tests.yml` exists, read it. It is the
template's reference cell and the template below is copied from it. If it has
drifted from this skill, **the file on disk wins** — tell the user what
differs and follow disk.

If it does not exist — repos made from the template usually delete the demo
cells — use the template in Step 7 as written, and say so in one line. Do not
copy another cell in this repo instead: migrated cells have a different shape
(a `SPEC_LIST` block and a spec-count guard), and older generated cells may
predate fixes in this skill.

Do not modify `scripts/`, `infra/`, any config file, or any existing test cell.
The single exception is the one-line `generate-failed-rerun.yml` addition the
user may approve at Step 9b — everything else is add-one-file-only.

---

## Step 1 — Folder scope (ask this FIRST)

Ask whether they want **one folder or multiple folders**, then present the real
directories.

Discover them at runtime — never hardcode:

```sh
ls -d tests/*/ | sed 's|tests/||;s|/$||'
```

Present those as selectable options with `AskUserQuestion`.

**Paging is mandatory.** `AskUserQuestion` allows at most **4 options per
question** and 4 questions per call. This repo starts with one test folder but
a mature suite has 14+. If there are more than 4 folders:

- Split into successive `multiSelect: true` questions of 4 options each.
- Label them `Folders 1-4`, `Folders 5-8`, `Folders 9-12`, …
- Accumulate every selection across all calls.
- **Never** silently show only the first 4. If you truncate, the user cannot
  select what they came for and will not know why.

If they picked "one folder", use `multiSelect: false` and still page.

---

## Step 2 — Exclusions

Ask whether any specs inside the chosen folders should be excluded (e.g. a spec
that only makes sense for a different tenant). List the actual spec files as
selectable options — same discovery, same paging rule:

```sh
find tests/<folder> -name '*.spec.ts' | sort
```

If nothing is excluded, the test paths are the folder paths, each ending in
`/`: `tests/smoke/`, never `tests/smoke`. Done.

> **The trailing slash is required.** Playwright treats each path argument as
> a regular expression matched against part of the test file path, so
> `tests/Search_Page` also runs `tests/Search_Page_Filters/` and every other
> folder whose name starts the same — extra specs, no error.
> `workflow-invariants.test.mjs` fails a folder path without the slash.

If specs ARE excluded, you have two ways to write it. **Prefer the first.**

### Preferred — list the wanted specs explicitly

```
tests/seo-social-sharing/home-page.spec.ts \
tests/seo-social-sharing/listing-pages.spec.ts \
```

No shell glob, nothing to get wrong. Use this whenever the kept list is not
much longer than the excluded list.

### Only when the kept list is unwieldy — bash extglob

```
tests/seo-social-sharing/!(article-pages.spec.ts|video-articles.spec.ts) \
```

If and only if you emit an `!(...)` pattern, `shopt -s extglob` MUST be the
first line of that `run:` block.

> **This has already caused a production outage.** GitHub Actions runs `run:`
> steps with `bash -e`, where extglob is **OFF** by default. Without the
> `shopt`, bash fails to *parse* the script before a single test runs. The
> test step is `continue-on-error: true`, so the parse error is swallowed and
> neither `junit.xml` nor `results.json` is written — TestLedger receives nothing
> and Slack posts its "no results.json" message instead of a result. The final
> gate still marks the cell failed, but the actual cause is visible only in the
> test step's own log. Cost a full debugging cycle on 2026-06-23 across two
> cells.

---

## Step 3 — Schedule

Three things, in this order: **timezone, then local time, then the UTC
conversion you show back to them.** Never skip straight to offering times.

### 3a — Timezone (ask; never infer)

**Do not infer the timezone.** Not from the repo, not from the existing cells'
`# … (04:25 SAST)` comments, not from the user's email domain, not from the
tenants' country TLDs. Ask.

A wrong cron minute is embarrassing. A cell that has been firing three hours
off since the day it was created is worse, because a suite that passes at the
wrong hour looks exactly like a suite that passes — nothing in the run, the
Slack message or the report says "this fired at the wrong time".

Present a list with `AskUserQuestion`. These four are the defaults; the user
can type any other IANA zone through "Other":

| Option | IANA zone | Offset | Observes DST? |
|---|---|---|---|
| SAST — South Africa | `Africa/Johannesburg` | UTC+02:00 | never |
| EAT — Kenya | `Africa/Nairobi` | UTC+03:00 | never |
| CET/CEST — Central Europe | `Europe/Zurich` | UTC+01:00 / +02:00 | **yes** |
| GMT/BST — United Kingdom | `Europe/London` | UTC+00:00 / +01:00 | **yes** |

`AskUserQuestion` always offers "Other", so a user in any other zone can type
one. Take an **IANA name** (`Asia/Manila`), never an abbreviation:
abbreviations are ambiguous — `CST` is three different zones and `IST` is two.

### 3b — Local time (ask), then convert with a tool

**Now ask what time they want it to run, in the zone they just picked.** Step 3
promises timezone-then-time, and this is the "then time" half — without it you
would convert the example below and schedule a time nobody chose.

Offer concrete local times as options rather than asking them to type one, and
pick candidates that are already clear of the collisions found in 3c. Say the
zone back to them in the question ("05:35 EAT"), so the answer cannot be
ambiguous.

Then run the conversion; do not do it in your head. Two dates six months apart,
because that is what exposes DST:

```sh
node -e '
const TZ = process.argv[1], LOCAL = process.argv[2];
const off = (tz, iso) => new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" })
  .formatToParts(new Date(`${iso}T12:00:00Z`)).find(p => p.type === "timeZoneName").value.replace("GMT", "") || "+00:00";
for (const iso of ["2026-01-15", "2026-07-15"]) {
  const o = off(TZ, iso);
  const sign = o.startsWith("-") ? -1 : 1;
  const [oh, om] = o.slice(1).split(":").map(Number);
  const [lh, lm] = LOCAL.split(":").map(Number);
  let mins = ((lh * 60 + lm - sign * (oh * 60 + om)) % 1440 + 1440) % 1440;
  console.log(`${iso}: ${TZ} is UTC${o} -> ${LOCAL} local = ${String(Math.floor(mins/60)).padStart(2,"0")}:${String(mins%60).padStart(2,"0")} UTC`);
}' 'Europe/London' '06:00'
```

Both lines agree → a stable zone. One cron line, no caveat, move on.

Both lines disagree → **say so out loud**, quote both, and ask which half of
the year they want to be correct:

> `Europe/London` shifts. `0 5 * * *` is 06:00 BST in summer but 05:00 GMT in
> winter; `0 6 * * *` is 06:00 GMT in winter but 07:00 BST in summer. GitHub
> cron has no timezone field and does not observe DST, so one of those two is
> what you get for the whole year. Which matters more?

**Do not quietly pick one.** This is the most common surprise in scheduled
workflows and it stays invisible for six months.

### 3c — Collision check

Read every existing schedule *with its owner*, so you can name what clashes:

```sh
grep -n "cron:" .github/workflows/*.yml
```

If the requested minute is taken, say which workflow owns it and offer a free
staggered slot nearby — cells that fire together contend for runners. Note that
a `*/6`-style entry occupies its minute several times a day, not once.

### 3d — Emit it

Comment the line **UTC first, then their local time** — UTC because that is
what GitHub actually uses, local because that is what the reader wants:

```yaml
    - cron: "25 2 * * *"  # 02:25 UTC (04:25 SAST)
```

Validate the 5-field format before writing:

```sh
node -e 'const c=process.argv[1].trim().split(/\s+/); if(c.length!==5){console.error(`cron needs 5 fields, got ${c.length}`);process.exit(1)} console.log("ok: 5 fields")' '25 2 * * *'
```

Never write a cron string you have not validated.

Also offer to start the cell **`workflow_dispatch`-only**, with the `schedule:`
block written but commented out, so they can test it by hand before it goes
nightly. Offer this by default — it is the safer first run.

## Step 4 — Tenant

Present tenants as selectable options. Read them from `tenants.json`:

```sh
node -e "console.log(Object.keys(require('./tenants.json')).join('\n'))"
```

`tenants.json` is the single source of truth. `playwright.config.ts` builds its
`projects` array from `Object.keys(tenants)` — so do **not** try to read
`projects[].name` out of the TypeScript, you will find the literal string
`slug`, not the tenant names.

The chosen slug becomes `--project=<slug>`.

---

---

## Step 4b — Viewport

Ask which viewport this cell runs at. **There is no default** — the answer
becomes a segment of the cell name in Step 5, and a cell cannot inherit half its
own name. Several TestLedger plans are mobile, and a mobile plan rebuilt as a desktop
cell is not the same test, so ask every time.

There are five viewports and `AskUserQuestion` allows only **four options per
question**, so this is **two questions, and only for iPad**:

**Q1 — device class** (four options, no free text):

| Answer | `{{VIEWPORT}}` | Viewport |
|---|---|---|
| Desktop | `desktop` | 1366x768 |
| Wide desktop | `wide` | 1920x1080 |
| iPad | *ask Q2* | *see Q2* |
| Mobile | `mobile` | 414x896 portrait |

**Q2 — orientation, only if they picked iPad** (two options):

| Answer | `{{VIEWPORT}}` | Viewport |
|---|---|---|
| Portrait | `ipad` | 768x1024 |
| Landscape | `ipad-landscape` | 1024x768 |

Do not collapse these into one four-option question by dropping a viewport —
a viewport the skill never offers is unreachable, and
`scripts/viewport-contract.test.mjs` fails if the skill and the config disagree
about the list.

Five things to say plainly if they come up:

- **The answer names the cell.** `{{VIEWPORT}}` is the middle segment of
  `<suite>-<viewport>-<tenant>` — `smoke-mobile-bm`, `seo-ipad-brk`. Two
  viewports of the same suite against the same tenant are two separate cells:
  separate workflow files, separate Slack messages, separate TestLedger runs. Step 5 has the full derivation.
- **desktop and mobile are migration fidelity, not preference.** 1366x768 is
  what the TestLedger desktop plans actually ran with; 414x896 is the mobile plans'
  portrait viewport. Revisiting *those two* happens after cut-over, from real
  user analytics. `wide`, `ipad` and `ipad-landscape` carry no such constraint —
  they exist for suites with no TestLedger ancestor.
- **There is deliberately no `laptop`.** 1366x768 already is a laptop-class
  panel, so a 1280x800 cell beside it renders near-identically for double the
  CI cost. If someone asks for one, offer `wide` instead: the useful gap is
  upward, not sideways.
- **iPad and mobile also switch on touch emulation.** This repo's config maps
  each viewport to `isMobile` and `hasTouch` as well as width/height, and both
  are ON for `ipad`, `ipad-landscape` and `mobile`. That is a deliberate
  asymmetry with the Cypress repo, which can emulate neither — the viewport
  numbers match across the two, the emulation does not. It also means a
  Playwright iPad cell exercises the meta viewport tag, which a Cypress iPad
  cell does not.
- **The user agent stays Desktop Chrome's**, at every viewport. A site that
  sniffs the UA server-side serves desktop markup to a 414x896 window. Say so if
  someone expects a mobile cell to catch UA-driven differences; it will not.
- **It is an env var, not a CLI flag.** The runner config resolves the viewport
  from `VIEWPORT`. In Cypress, values in the `e2e` block beat `--config`, so
  `--config viewportWidth=…` is accepted and then silently ignored. An
  unrecognised value throws at config load; unset falls back to desktop.
- **A rerun inherits its viewport.** `generate-failed-rerun.mjs` reads
  `VIEWPORT` off the parent workflow, because a failure found at 414x896 cannot
  be reproduced at 1366x768.

---

## Step 5 — Cell name and collision checks

Cell = `<suite>-<viewport>-<tenant>`. Ask for the suite word (`smoke`, `seo`,
`priority`, `regression`, …), then combine it with the viewport from Step 4b and
the tenant from Step 4: `smoke-mobile-bm`, `seo-desktop-brk`.

**The viewport segment is not decoration.** Leave it out and the desktop and
mobile runs of one suite against one tenant share a single cell name, colliding
on four things: the workflow filename, the concurrency group, the results
artifact, and the Slack cell name — `post-cell-summary.mjs` builds that as
`${SUITE}-${TENANT}`, so both cells post under one name and no reader can tell
which viewport a result came from. TestLedger is not the fourth item: it keys run
identity on the GitHub run, not the cell name, so the two runs stay distinct
there — but it receives no cell name at all, so the workflow name is its only
handle on which shape was under test.

**The segment goes in the MIDDLE, and that position is a contract.**
`post-cell-summary.mjs` builds `cellName = ${SUITE}-${TENANT}`, and resolves the
base URL from `TENANT` alone. So the viewport rides in `SUITE` while `TENANT`
stays a bare `tenants.json` slug — and the Slack cell name then matches the
workflow name for free, with no script change. Put the viewport last instead
(`smoke-bm-mobile`) and Slack posts `*smoke-bm*` for two different cells.

Everything below derives from `<cell>` and must stay consistent:

| Thing | Value | Example |
|---|---|---|
| filename | `.github/workflows/<cell>-tests.yml` | `smoke-mobile-bm-tests.yml` |
| `name:` | `<cell>-tests` | `smoke-mobile-bm-tests` |
| `concurrency.group` | `<cell>` | `smoke-mobile-bm` |
| job `name:` | `<cell>` | `smoke-mobile-bm` |
| upload artifact | `results-<cell>-tests` | `results-smoke-mobile-bm-tests` |
| Slack `SUITE` | `<suite>-<viewport>` | `smoke-mobile` |
| Slack `TENANT` | `<tenant>`, bare slug | `bm` |
| `VIEWPORT` | the segment, verbatim | `mobile` |

`VIEWPORT` is what actually sets the viewport; the name segment only
describes it. **They must agree.** A cell called `…-mobile-…` running
`VIEWPORT: desktop` is worse than either half of that mistake alone,
because the workflow name, the Slack message and the TestLedger run all then label
a desktop run as mobile, and nothing in the output contradicts
them. Step 8 checks the pair explicitly.

**The artifact name is a contract.** `generate-failed-rerun.yml` downloads
`results-${{ parent workflow name }}`. If the artifact is named anything else,
the cell still passes CI and every failed-rerun silently does nothing.

**STOP and ask** before continuing if:

- a workflow with that name already exists — it would clash on concurrency
  group and on the results-artifact name, and both cells would post to Slack
  under the same cell name;
- the file already exists — never overwrite without explicit confirmation.

A cell that differs from an existing one **only** in its viewport segment is
not a collision — that is exactly what the segment is for. Say so and carry on.

**The reference cells predate this convention.** `smoke-bm` and `smoke-brk`
carry no viewport segment and are deliberately not renamed: renaming breaks
the failed-rerun listener entry, and
splits their Slack history across two cell names. Do not "fix" them, and do not
copy their two-segment shape for anything new.

---

## Step 6 — Confirm before writing

Show a plain-language summary and wait for a yes:

> Cell `seo-mobile-bm` — runs every day at **04:25 SAST** (02:25 UTC), covering
> **3 folders** (`seo-breadcrumbs`, `seo-canonical-urls`, `seo-pagination`)
> with **2 specs excluded**, against tenant **bm**
> (`https://www.brightermonday.co.ke`), at **mobile — 414x896 portrait**.
> Writes `.github/workflows/seo-mobile-bm-tests.yml`.

Give the viewport in words *and* numbers. "Mobile" on its own gets read as a
real device or a device emulation; it is the same headless Chromium at a 414x896
viewport, and whoever approves the cell should know that before it runs.

---

---

## Step 6b — Invariants every generated workflow is born with

These are not style preferences. Each one is either a security boundary or a
failure already paid for. **Check them before you write, and again in Step 8.**

### Triggers: `schedule` and `workflow_dispatch` only

Never `pull_request`. Never `push`. A QA suite triggered by a pull request
runs attacker-authored code paths against a job that can read this repo's
secrets — the Slack bot token, the TestLedger ingestion token, the shared test
password — and a fork PR is opened by anyone. It would also post a Slack
message and create a TestLedger run per PR, which is noise that trains people to
ignore the channel.

If someone wants pre-merge feedback, that is what the on-demand workflow
(`on-demand-tests.yml`) is for: same suite, run deliberately, by someone with
write access.

### Permissions: `contents: read`, and nothing else by default

```yaml
permissions:
  contents: read
```

That is the whole block. A test cell reads the repo and publishes over HTTPS
with a token — it needs nothing else. In particular **do not add
`id-token: write`**: nothing in this repo assumes a cloud role, so the
permission would hand the job a federated-identity token no step ever uses.

Never add `contents: write`. Only the two maintenance workflows
(`generate-failed-rerun`, `cleanup-failed-workflows`) write to the repo, and
they do it with a scoped PAT, not `GITHUB_TOKEN`.

### `persist-credentials: false` on checkout

```yaml
      - uses: actions/checkout@v6
        with:
          # Tests never push. Don't leave GITHUB_TOKEN in .git/config.
          persist-credentials: false
```

By default `actions/checkout` writes the job's token into `.git/config`, where
any test, dependency or postinstall script in the run can read it. A test cell
never pushes, so it never needs it.

**The exception is the two maintenance workflows**, which check out with the
PAT and then `git push origin HEAD:main` from a script — the push uses exactly
those persisted credentials. Setting `persist-credentials: false` there breaks
the failed-rerun machinery silently. This skill does not generate those, so:
in anything you write, always `false`.

### A spec that comes from an input goes through a quoted bash array

A generated cell bakes its spec list in, single-quoted, so the shell cannot
touch it. If you ever write a step whose spec comes from a **workflow input**,
it must be built as an array:

```bash
ARGS=(tests)
if [ -n "$SPEC" ]; then ARGS=("$SPEC"); fi
npx playwright test "${ARGS[@]}" --project="$ENVIRONMENT" --retries=1
```

Unquoted, bash does two destructive things before the runner ever sees the
value: it splits on spaces, so `page (mobile).cy.js` arrives as two arguments;
and it glob-expands the pattern against the filesystem, so `smoke/*.cy.js`
becomes a list of literal filenames. Both were verified under `bash`, not
`zsh` — zsh does not word-split unquoted expansions and will hide the bug.

## Step 7 — Write the file

Substitute `{{CELL}}`, `{{SUITE}}`, `{{VIEWPORT}}`, `{{TENANT}}`,
`{{CRON}}`, `{{CRON_COMMENT}}`, `{{TEST_PATHS}}` and `{{TENANT_ENV}}` into the
template below.

`{{SUITE}}` is the bare suite word and `{{VIEWPORT}}` is one of `desktop`,
`wide`, `ipad`, `ipad-landscape` or `mobile`;
`{{CELL}}` is the three of them joined, `{{SUITE}}-{{VIEWPORT}}-{{TENANT}}`.
Keep `{{SUITE}}` and `{{VIEWPORT}}` as separate values — the Slack env block
joins them itself, and pre-joining them into `{{SUITE}}` is how `TENANT` ends up
decorated too.

`{{TENANT_ENV}}` is one `<SLUG>_BASE_URL: ${{ vars.<SLUG>_BASE_URL }}` line per
key in `tenants.json` — all of them, not just the selected tenant. `<SLUG>` is
the tenant key UPPERCASED **with every `-` replaced by `_`** (GitHub variable
names cannot contain hyphens): `crm-base` → `CRM_BASE_BASE_URL`. The runner
config and `post-cell-summary.mjs` apply the same transform — all three must
agree or the override is silently ignored.

Keep every comment. They encode failures already paid for.

```yaml
name: {{CELL}}-tests

on:
  schedule:
    - cron: "{{CRON}}"  # {{CRON_COMMENT}}
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: {{CELL}}
  cancel-in-progress: false

jobs:
  test:
    name: {{CELL}}
    runs-on: ubicloud-standard-2
    timeout-minutes: 60
    env:
      # Per-tenant base URL overrides, optional. Unset repo variables arrive as
      # empty strings, which the configs and the Slack reporter both treat as
      # absent and fall back to tenants.json.
      #
      # Keys must match the tenant slugs in tenants.json — rename a tenant and
      # you must rename its variable here too.
      {{TENANT_ENV}}
    steps:
      - uses: actions/checkout@v6
        with:
          # Tests never push. Don't leave GITHUB_TOKEN in .git/config.
          persist-credentials: false

      - uses: actions/setup-node@v6
        with:
          node-version: '22'
          cache: npm

      - name: Pin npm to the CI-locked version
        run: npm install -g npm@10.9.8

      - name: Install dependencies
        run: npm ci

      - name: Install Playwright browser
        run: npx playwright install --with-deps chromium

      - name: Run Playwright tests
        id: run
        continue-on-error: true
        env:
          # Viewport for this cell. Desktop 1366x768 / mobile 414x896 are
          # resolved in the runner config from this variable.
          VIEWPORT: {{VIEWPORT}}
          # Shared test password, same org secret the Cypress repos use
          # (hence the name). Playwright has no CYPRESS_ prefix convention, so
          # tests read it as process.env.TEST_PASSWORD.
          TEST_PASSWORD: ${{ secrets.CYPRESS_PASSWORD }}
          PLAYWRIGHT_JSON_OUTPUT_NAME: results.json
          # Without this the JUnit reporter prints XML to stdout
          # instead of writing a file for the TestLedger publisher.
          PLAYWRIGHT_JUNIT_OUTPUT_NAME: junit.xml
        run: |
          npx playwright test \
            {{TEST_PATHS}}
            --project={{TENANT}} \
            --retries=1 \
            --reporter=list,json,junit

      - name: Upload results.json for failed-rerun generator
        if: steps.run.outcome == 'failure'
        uses: actions/upload-artifact@v4
        with:
          name: results-{{CELL}}-tests
          path: results.json
          retention-days: 7
          if-no-files-found: warn

      # Publish JUnit results to TestLedger.
      #
      # continue-on-error so a TestLedger outage cannot turn a green test cell red —
      # a reporting problem must not masquerade as a test failure.
      # Correlate screenshots and traces to the individual test that produced them.
      # Without a manifest the publisher still uploads every artifact, but
      # attaches them to the run as a whole — the difference between "this test
      # failed, here is its screenshot" and "here are N files, good luck".
      # Emits an empty artifact-paths when nothing was produced (a green run):
      # the publisher errors on a path it cannot read, so we must not name a
      # directory that does not exist.
      # The publisher walks artifacts-path and uploads whatever it finds, so
      # skipping these in the manifest is not enough — they must not be on
      # disk. Playwright writes test-results/.last-run.json on EVERY run,
      # green ones included; left in, TestLedger collects one junk run-level
      # attachment per run forever. Safe to delete: CI checks out fresh and
      # never uses --last-failed.
      - name: Drop runner bookkeeping from the artifact dirs
        if: always()
        env:
          ARTIFACT_DIRS: test-results
        run: |
          IFS=',' read -ra DIRS <<< "$ARTIFACT_DIRS"
          for d in "${DIRS[@]}"; do
            [ -d "$d" ] || continue
            find "$d" -type f -name '.*' -print -delete
          done

      - name: Build TestLedger artifact manifest
        # Must match the publish step's condition exactly. There is no
        # `id: junit` step in this repo — Playwright writes junit.xml directly —
        # so gating on steps.junit.outputs.produced silently skips this step
        # forever while the publisher still runs with empty artifact inputs.
        if: always()
        id: artifacts
        env:
          ARTIFACT_DIRS: test-results
        run: |
          node scripts/build-artifact-manifest.mjs
          # Publisher paths derive from ARTIFACT_DIRS (one per line, only
          # existing non-empty dirs) - never hardcode a directory here, or
          # enabling video records files that silently never reach TestLedger.
          FOUND=()
          IFS=',' read -ra DIRS <<< "$ARTIFACT_DIRS"
          for d in "${DIRS[@]}"; do
            if [ -d "$d" ] && [ -n "$(ls -A "$d" 2>/dev/null)" ]; then FOUND+=("$d"); fi
          done
          echo "Artifact dirs handed to the publisher: ${FOUND[*]:-(none)}"
          {
            echo "paths<<__ARTIFACT_PATHS__"
            if [ ${#FOUND[@]} -gt 0 ]; then printf '%s\n' "${FOUND[@]}"; fi
            echo "__ARTIFACT_PATHS__"
          } >> "$GITHUB_OUTPUT"
          # Never hand the publisher a manifest path it cannot read: loadManifest
          # reads the file outside its try/catch, so a missing file throws rather
          # than degrading. Empty input means "no manifest", which is safe.
          if [ -f artifact-manifest.json ]; then
            echo "manifest=artifact-manifest.json" >> "$GITHUB_OUTPUT"
          else
            echo "manifest=" >> "$GITHUB_OUTPUT"
          fi

      # What was DEPLOYED on the site under test — one line for the viewer's
      # "Release" field on the Environment card. The site self-reports at
      # <base>/release.txt; no file or unreachable site leaves the field empty.
      - name: Resolve release under test
        id: refctx
        if: always()
        continue-on-error: true
        env:
          TENANT: {{TENANT}}
        run: node scripts/build-ref-context.mjs >> "$GITHUB_OUTPUT"

      - name: Publish test results to TestLedger
        id: testledger
        if: always()
        continue-on-error: true
        uses: MaxwellMaragia/testledger/publisher@v1
        with:
          api-url: ${{ vars.TESTLEDGER_API_URL }}
          token: ${{ secrets.TESTLEDGER_TOKEN }}
          project-id: ${{ vars.TESTLEDGER_PROJECT_ID }}
          environment-id: {{TENANT}}
          framework: playwright
          ref-context: ${{ steps.refctx.outputs.label }}
          junit-path: junit.xml
          artifacts-path: ${{ steps.artifacts.outputs.paths }}
          artifacts-manifest: ${{ steps.artifacts.outputs.manifest }}

      - name: Post run summary to Slack
        if: always()
        # continue-on-error: the job colour must reflect the TESTS, not the
        # reporter - a Slack outage or missing token must not turn a green
        # run red or skip the mark-failed gate.
        continue-on-error: true
        env:
          # Slack: set one repository variable — SLACK_CHANNEL (e.g.
          # "#qa-alerts"), and the inherited bot posts there. A repo
          # that sets its own SLACK_WEBHOOK_URL keeps using it instead.
          # Precedence and the private-channel caveat: scripts/lib/slack.mjs
          #
          # The GitHub secret SLACK_BOT_TOKEN (repo or org level) holds your
          # Slack app's bot token. Mapping it here keeps the shared transport
          # free of secret naming — only this line changes if you store the
          # token under another name.
          SLACK_CHANNEL: ${{ vars.SLACK_CHANNEL }}
          SLACK_BOT_TOKEN: ${{ secrets.SLACK_BOT_TOKEN }}
          SLACK_WEBHOOK_URL: ${{ secrets.SLACK_WEBHOOK_URL }}
          # cellName in post-cell-summary.mjs is `${SUITE}-${TENANT}`, so the
          # viewport segment rides in SUITE and TENANT stays a bare tenants.json
          # slug — TENANT is what resolveBaseUrl looks up, and a decorated one
          # resolves to no base URL. This is what makes the Slack cell name
          # identical to this workflow's name with no script change.
          SUITE: {{SUITE}}-{{VIEWPORT}}
          TENANT: {{TENANT}}
          RESULTS_PATH: results.json
          RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
          # NOTE: github.run_started_at does not exist in the github context.
          # Omitted deliberately — post-cell-summary.mjs defaults RUN_TIMESTAMP
          # to the current time.
          # TestLedger run detail page, from the publisher's testledger-run-url output.
          # the only report link in the message. The step id above is what
          # makes it referenceable; drop either half and Slack posts with no
          # VIEW IN TESTLEDGER link and nothing fails.
          TESTLEDGER_RUN_URL: ${{ steps.testledger.outputs.testledger-run-url }}
          # The outcome, not just the URL. The publish step is
          # continue-on-error, so a failed publish removes the VIEW IN TESTLEDGER
          # link and changes nothing else — without this the Slack summary
          # looks like any other run, minus the only link to its report.
          TESTLEDGER_OUTCOME: ${{ steps.testledger.outcome }}
        run: node scripts/post-cell-summary.mjs

      - name: Mark cell failed if tests failed
        if: steps.run.outcome == 'failure'
        run: exit 1
```

### `{{TEST_PATHS}}` formatting

One path per line, each ending in ` \`, indented 12 spaces to match the
template. The last path still needs its trailing `\` — `--project` follows it.
Folder paths end in `/` (`tests/smoke/ \`); see Step 2.

If any line uses `!(...)`, insert `shopt -s extglob` as the first line of the
`run:` block, above `npx playwright test`.

---

## Step 8 — Validate

```sh
actionlint .github/workflows/<cell>-tests.yml
```

Run it from the repo root. `.github/actionlint.yaml` declares the
`ubicloud-standard-2` runner label; run it from anywhere else and you get a
bogus "label is unknown" error.

A correct file from this template lints clean, with zero findings.

If `actionlint` is not installed, say so and suggest `brew install actionlint`.
Then do what you can without it: confirm the file parses as YAML, and check by
inspection that `name:`, `concurrency.group`, the job name, the artifact name
all agree with `<cell>`.

**A green lint does not prove the test paths are safe.** actionlint — even with
shellcheck installed — does not flag an `!(...)` pattern that is missing its
`shopt -s extglob`. That is verified, not assumed. Check the extglob rule from
Step 2 by eye; the linter will not do it for you.

Report the result honestly. If it does not lint, fix it before finishing.


### Invariant check (run this too)

`actionlint` will not catch any of Step 6b — a `pull_request` trigger and a
missing `persist-credentials` both lint perfectly clean. Check them explicitly:

```sh
f=.github/workflows/<cell>-tests.yml
grep -qE '^\s*(pull_request|push):' "$f" && echo "FAIL: forbidden trigger" || echo "ok: triggers"
grep -q 'contents: read' "$f"            && echo "ok: permissions"       || echo "FAIL: permissions"
grep -q 'persist-credentials: false' "$f" && echo "ok: checkout"         || echo "FAIL: checkout"
grep -q 'id-token: write' "$f" && echo "FAIL: id-token is never needed here" || echo "ok: no id-token"

# The viewport segment in the name must match the viewport actually set.
# ipad-landscape MUST be tested before ipad: a case glob is first-match-wins,
# so *-ipad-* also matches -ipad-landscape- and would demand VIEWPORT: ipad.
case "$f" in
  *-ipad-landscape-*) want=ipad-landscape ;;
  *-ipad-*)           want=ipad ;;
  *-desktop-*)        want=desktop ;;
  *-wide-*)           want=wide ;;
  *-mobile-*)         want=mobile ;;
  *)                  want="" ;;
esac
if [ -z "$want" ]; then
  echo "FAIL: no viewport segment in the cell name"
elif grep -qE "^ +VIEWPORT: ${want}\$" "$f"; then
  echo "ok: ${want} name, ${want} viewport"
else
  echo "FAIL: -${want}- in the name but VIEWPORT is not ${want}"
fi
# The VIEW IN TESTLEDGER link must be wired: the publisher step needs an id, and the
# Slack step must read testledger-run-url off it. Missing either half posts to Slack
# with no results link, and nothing fails — the cell stays green.
# Derived from the file, not hardcoded. The template emits `id: testledger`, but the
# invariant in workflow-invariants.test.mjs follows whatever id is present — a
# hand-check that disagreed with it would report FAIL on a correctly wired cell
# whose publish step had been renamed.
YID=$(grep -oE 'steps\.[A-Za-z0-9_-]+\.outputs\.testledger-run-url' "$f" | head -1 | cut -d. -f2)
if [ -n "$YID" ] && grep -qE "^ +id: [\"']?${YID}[\"']?$" "$f"; then
  echo "ok: VIEW IN TESTLEDGER link wired (publish step id: ${YID})"
else
  echo "FAIL: TestLedger run link not wired — the publish step needs an id, and the Slack step must set TESTLEDGER_RUN_URL from that id's testledger-run-url output"
fi
# The outcome is the other half of the wire, and gets its OWN if/fi — checking it
# inside the branch above would only ever run it when the URL check had already
# failed, so the case that matters most (URL wired, outcome missing, cell looks
# perfectly healthy) would never be reported. Keyed to the same derived ${YID}
# as the URL check, not to any step: an outcome read off the wrong step reaches
# the reporter as an empty string and silently disables the warning.
# The trailing `( *#.*)?` matters: this greps the RAW file, where a trailing
# YAML comment is still present, while the invariant runs on a comment-stripped
# view. Without it a perfectly wired `TESTLEDGER_OUTCOME: ... # note` reports FAIL,
# and Step 8 says a cell with any FAIL must not ship.
# Built once so the bare and quoted forms cannot drift, and spelled as an
# alternation because grep -E has no portable backreference: an opening quote
# must be closed by the SAME quote. `( +#.*)?` needs the space — YAML only
# starts a comment at whitespace, so `}}#ignored` stays part of the value.
YEXPR='\$\{\{ *steps\.'"${YID}"'\.outcome *\}\}'
if [ -n "$YID" ] && grep -qE "^ +TESTLEDGER_OUTCOME: (${YEXPR}|\"${YEXPR}\"|'${YEXPR}')( +#.*)?$" "$f"; then
  echo "ok: TestLedger outcome wired (publish step id: ${YID})"
else
  echo "FAIL: TESTLEDGER_OUTCOME not wired from steps.${YID:-<publish id>}.outcome — a failed publish would post as a normal run with its report link silently missing"
fi
# The dead boolean must not survive anywhere.
grep -q 'MOBILE_VIEWPORT' "$f" \
  && echo "FAIL: MOBILE_VIEWPORT is no longer read by the runner config" \
  || echo "ok: no leftover MOBILE_VIEWPORT"
# SUITE must carry the viewport; TENANT must stay a bare slug.
grep -qE '^ +SUITE: [a-z0-9]+-(ipad-landscape|ipad|desktop|wide|mobile)$' "$f" \
  && echo "ok: SUITE carries the viewport" || echo "FAIL: SUITE is missing the viewport segment"
# Same rule as scripts/lib/rerun-parent.mjs: a lowercase slug that does not
# start with a viewport name (mobile-bm would make cell names ambiguous).
if grep -qE '^ +TENANT: [a-z0-9]+(-[a-z0-9]+)*$' "$f" \
  && ! grep -qE '^ +TENANT: (desktop|wide|ipad|mobile)(-|$)' "$f"; then
  echo "ok: TENANT is a bare slug"
else
  echo "FAIL: TENANT is not a valid tenants.json slug (a-z, 0-9, single hyphens, not starting with a viewport name)"
fi
```

**Run these against `$f` only — the file you just wrote.** Do not loop them
over `.github/workflows/*.yml`: `smoke-bm` and `smoke-brk` have no viewport
segment by design (Step 5), so they FAIL the `case` above and there is nothing
to fix. A sweep would report two permanent failures and train whoever reads it
to ignore the check.

The name/viewport pair is the one thing here that no other check can catch.
`workflow-invariants.test.mjs` asserts `VIEWPORT` is *present* and that no dead
`MOBILE_VIEWPORT` survives, but never that either agrees with the name —
nothing in the repo knows the naming convention but this skill.

Report the result honestly. A cell that fails any of these does not ship.


---

## Step 9 — Heartbeat (nothing to edit)

`heartbeat.yml` is **not** a registry of cells. The heartbeat picks its
canary at run time (`scripts/pick-canary.mjs`): the cell with an active
schedule that should have fired most recently. A new cell needs no heartbeat
change — **do not add one.**

Only worth a sentence when it applies: if this is the repo's first cell with
an active schedule, the weekly heartbeat starts watching it (until now it
posted "no active schedule"). A cell written dispatch-only, with its
schedule commented out, is not watched until the schedule is turned on.

---

## Step 9b — Failed-rerun hookup

Creating a cell does **not** wire it into the failed-rerun machinery. Two
things gate that, and both fail silently: the cell runs, goes red, posts to
Slack, and no rerun is ever generated. Check both — but they are not handled
the same way. **Ask about the first. Only ever report the second.**

### 1. The listener must watch the new parent — ASK, then edit

`generate-failed-rerun.yml` triggers on `workflow_run` against an explicit list
of parent workflow names:

```sh
sed -n '/workflows:/,/types:/p' .github/workflows/generate-failed-rerun.yml
```

If `<cell>-tests` is already in that list, say so and move on.

If it is not, **ask** — do not decide for them, and do not silently leave it
unwired:

> This cell has no failed-rerun yet. `generate-failed-rerun.yml` watches an
> explicit list of parent workflows, and `<cell>-tests` is not on it. Until it
> is, a red run posts to Slack and no rerun is generated — with nothing in the
> output saying one was skipped. Add `- <cell>-tests` to that list?

Offer **"Yes, add it"** as the recommended option: it is one line, and a cell
with no rerun is exactly the silent-failure mode CLAUDE.md warns about.

**If they say yes**, `generate-failed-rerun.yml` is the one file outside
`<cell>-tests.yml` you may touch. Add the entry, then:

- **Never add a `failed-*` name.** The list must not contain the listener's own
  output, or it triggers on itself. There is a comment above the list saying
  so — keep it, and do not add a cell whose name starts with `failed-`.
- Insert at the same indentation alongside the existing entries. Do not
  reformat, reorder or reflow the block: a diff that touches exactly one line
  is a diff a reviewer can approve at a glance.
- **Re-run the two test files that cover this workflow**, and report the result
  honestly:

  ```sh
  node --test scripts/workflow-invariants.test.mjs scripts/generate-failed-rerun.test.mjs
  ```

- Re-lint it: `actionlint .github/workflows/generate-failed-rerun.yml`.

Nothing in the repo asserts the *contents* of that list, so no test will catch
a typo in the name you add. Check it character-for-character against the `name:`
line of the workflow you just wrote — a name that does not match exactly is
indistinguishable from not having added it at all.

**If they say no**, report it as a follow-up in the final message and say
plainly that this cell has no failed-rerun until that line is added.

### 2. The parser must accept the new name — report only, never edit

`generate-failed-rerun.mjs` re-validates the parent name against an anchored
allowlist before rendering any YAML — deliberately, because that name flows
into a filename and into git commit arguments. The allowlist is built at run
time by `scripts/lib/rerun-parent.mjs`: a fixed suite/viewport shape plus the
tenant slugs from `tenants.json`. Test the new name against it, from the repo
root:

```sh
node --input-type=module -e "import { loadTenantSlugs, parentRegex } from './scripts/lib/rerun-parent.mjs'; console.log(parentRegex(loadTenantSlugs()).test('<cell>-tests'))"
```

`false` means the generator exits 1 with `Unrecognised parent workflow`. Two
possible causes:

- the tenant is not a key in `tenants.json` — adding it there is the fix, and
  adding a tenant is its own change;
- the name is not `<suite>-<viewport>-<tenant>` with a one-word suite
  (a-z, 0-9) and a known viewport.

Five properties of the shape matter, and each is tested in
`scripts/rerun-parent.test.mjs`:

- The `?` on the viewport group is what keeps the un-renamed `smoke-bm` and
  `smoke-brk` reference cells working. Drop it and both stop generating reruns.
- `ipad-landscape` precedes `ipad` in the alternation. This regex backtracks and
  would recover either way, but every other matcher on these names is
  first-match-wins, so one order is kept everywhere.
- Capture group 1 must stay `<suite>-<viewport>` and group 2 the bare tenant.
  The script does ``cell = `${suite}-${tenant}` ``, and the rerun template sets
  `SUITE: failed-<<SUITE>>` / `TENANT: <<PROJECT>>` — which is what makes the
  rerun's Slack cell name come out as `failed-<cell>`.
- **The `(?!failed-)` lookahead is what stops the listener looping on its own
  output — not the shape.** `failed-bm-tests` parses as suite=`failed` plus
  tenant=`bm`, which is structurally legal; only the lookahead rejects it.
  Longer forms like `failed-smoke-brk-tests` fall out anyway because
  `failed-smoke` is not a legal suite token, which is exactly why the short form
  is easy to miss. Never drop the lookahead on the grounds that the tests pass —
  check that the short forms are among them.
- Anchored at both ends, so nothing can prefix or suffix its way in.

**This one stays report-only even when it fails.** A missing tenant is fixed in
`tenants.json`, as its own change. Anything else means changing
`scripts/lib/rerun-parent.mjs`, which alters a security boundary on an
attacker-reachable input and is exercised by `rerun-parent.test.mjs` — so it
belongs in its own change, with its own test run and its own review. Report it
as a follow-up and name the exact edit; do not make it from here.

## Step 10 — Final message

Tell them, in this order:

1. What you created, and the resolved schedule in **their** local time *and*
   UTC — they chose a local time, GitHub stores UTC, and both belong in the
   summary.
2. **If their timezone observes DST**, restate which half of the year is exact
   and by how much the other half drifts. They agreed to this at Step 3b; it
   still belongs in the summary they will scroll back to in November.
3. **Scheduled workflows only run from the default branch.** A new cell on a
   feature branch will not fire until it is merged to `main`. Beginners hit
   this constantly and conclude the workflow is broken.
4. How to test it now: Actions tab → the new workflow → **Run workflow**
   (`workflow_dispatch` is always enabled). Note that the button only appears
   once the file is on the default branch — before that it is
   `gh workflow run <cell>-tests.yml --ref <their-branch>`.
5. If they chose the commented-out schedule, exactly which lines to uncomment
   once they are happy.
6. **The failed-rerun outcome from Step 9b**, either way:
   - added → say the line was added to `generate-failed-rerun.yml`, and give
     the result of the two test files you re-ran;
   - declined → say plainly that a red run on this cell generates no rerun,
     and give the exact one-line edit that would fix it.
Do not commit or push. Leave the file — or both files, if they approved the
Step 9b edit — for the user to review.
