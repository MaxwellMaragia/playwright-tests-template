---
name: delete-test-workflow
description: Delete a scheduled test cell (GitHub Actions workflow) from this Playwright QA repo and remove every reference to it — the failed-rerun listener entry, any ephemeral failed-<cell>.yml, and the docs. Also reports the traces that cannot be deleted from here (TestLedger runs, Actions run history). Use when asked to delete, remove, retire or decommission a workflow, test cell, or scheduled suite.
---

# Delete a test workflow (Playwright)

A **cell** is one scheduled test run: `<suite>-<viewport>-<tenant>`. Deleting
one is not `rm`. The workflow file is the *smallest* part of a cell — the rest
is a set of references in other files, and a set of artefacts outside the repo
entirely.

**Deleting the file alone leaves four traces**, and all of them fail silently:

| Trace | What breaks if you leave it |
|---|---|
| entry in `generate-failed-rerun.yml`'s `workflows:` list | no rerun is ever generated for that cell; removing the *last* entry is invalid YAML that no CI check here catches — Step 3.1 |
| an ephemeral `failed-<cell>.yml` | dispatchable rerun for a cell that no longer exists |
| `.claude/CLAUDE.md` cell table and count | the docs describe a cell nobody can find |
| specs no remaining cell runs | they still pass locally and never run in CI again |

Your job is to interview the user, show the full blast radius **before** touching
anything, then remove the cell and every in-repo reference — and report plainly
what could not be removed from here.

**You may only ever delete or edit these:** the cell's own
`.github/workflows/<cell>-tests.yml`, its `failed-<cell>.yml` if one exists, the
one list entry in `generate-failed-rerun.yml`, prose in `.claude/CLAUDE.md`, and — **only** in the confirmed
final-entry case of Step 3.1, and only with the user's explicit yes — the
`workflow_run:` trigger block of `generate-failed-rerun.yml`. **Never** touch
`scripts/`,
`infra/`, a runner config, another cell, or a test file. If one of those needs a
change, report it as a follow-up.

---

## Step 0 — Preflight

```sh
ls .github/workflows/
grep -h '^name:' .github/workflows/*-tests.yml
```

Never accept a guessed cell name. Every cell you offer must come from a file
that exists on disk.

The suffix matters: the cell is `smoke-bm`, the file is `smoke-bm-tests.yml`,
and the *workflow name* — which is what the listener list
references — is `smoke-bm-tests`. Get those three straight before you start;
most of the traps below are one of them being confused for another.

---

## Step 1 — Which cell?

Present the real cells as selectable options with `AskUserQuestion`.

`AskUserQuestion` allows at most **4 options per question**. A mature repo has
more cells than that, so **page** — `Cells 1-4`, `Cells 5-8`, … — exactly as
`add-test-workflow` does. Never silently show only the first four.

Exclude from the list:
- `failed-*` workflows. Those are ephemeral rerun output, not cells.
  `cleanup-failed-workflows` sweeps them after 24h. If a user asks to delete
  one, say that and offer to delete the *parent* instead, or to leave it for the
  sweeper.
- the supporting workflows — `heartbeat`, `generate-failed-rerun`,
  `cleanup-failed-workflows`, `copilot-setup-steps`, `script-tests`,
  `on-demand-tests`. None is a cell, and deleting any of them is out of scope
  for this skill. Say so and stop.

**Deleting more than one cell:** do them **one at a time, start to finish**. The
Step 3 checks are all relative to what remains — run them once against a batch
and each answer is wrong for every cell after the first.

---

## Step 2 — Impact report (show this BEFORE deleting anything)

Find every reference. Do not rely on the table above being complete for this
repo — read it off disk:

```sh
CELL=smoke-mobile-bm
# --include MUST come before --. `--` ends option parsing, so any --include
# after it is treated as a FILENAME: grep warns "No such file or directory",
# applies no filter, and scans the whole tree — and 2>/dev/null hides the
# warning. Verified: filters-after-`--` returned 33 hits here, before it 13.
grep -rn --include='*.yml' --include='*.mjs' --include='*.md' --include='*.json' \
  -- "$CELL" . 2>/dev/null | grep -v node_modules | grep -v '/\.git/'
```

Group the hits into three buckets and show the user all three:

1. **The cell's own file** — deleted wholesale.
2. **References you will edit** — the listener list, CLAUDE.md.
3. **Mentions you will NOT touch** — comments in `scripts/`, fixtures in
   `scripts/*.test.mjs`, examples in other skills. These are prose and test
   data, not wiring. Editing them is out of scope; *report* them so the user
   can decide separately.

Bucket 3 matters more than it looks. `scripts/generate-failed-rerun.mjs` and
`generate-failed-rerun.test.mjs` name `smoke-bm`/`smoke-brk` in comments and
fixtures because those two cells justify the optional viewport group in the
parent-name regex. Delete both cells and that rationale is gone, but the regex
is still correct and the tests still pass — the fixtures build their own temp
workflow files and never read the real ones. So: **report, never edit.** A test
that stops describing reality is a docs problem, and it belongs in its own
change with its own review.

---

## Step 3 — The four checks that must happen before deletion

Each is a failure that physical deletion causes and nothing in the repo catches.

### 3.1 — Is this the last entry in the failed-rerun listener?

```sh
sed -n '/workflows:/,/types:/p' .github/workflows/generate-failed-rerun.yml
```

- **Removing a non-final entry** — safe, do it.
- **Removing the final entry** — STOP and ask, because it cannot be done by
  deleting the line.

An empty `workflows:` filter is **invalid**, and every shape you might leave
behind is rejected by `actionlint`, verified:

| What you leave | `actionlint` says |
|---|---|
| `workflows:` with nothing under it | `string should not be empty [syntax-check]` |
| `workflows: []` | `"workflows" section should not be empty` **+** `no workflow is configured for "workflow_run" event` |
| the `workflows:` key deleted entirely | `no workflow is configured for "workflow_run" event [events]` |

**But nothing in this repo will catch it.** `actionlint` is a local tool —
`script-tests.yml` runs only `node --test scripts/*.test.mjs`, and no test
asserts the *contents* of that list. So an empty filter reaches `main` looking
fine, and GitHub is handed a malformed `workflow_run` trigger whose behaviour
with an empty filter is **not documented**. Do not guess which way it fails, and
do not reassure the user that it simply stops firing — the honest statement is
that it is invalid and its runtime behaviour is unspecified.

So when the final entry is the one being removed, offer two options and let the
user pick:

- **keep the last cell** — the listener has something to watch and stays valid;
- **comment out the whole `workflow_run:` trigger block**, leaving the listener
  `workflow_dispatch`-only — valid, inert, and reversible by uncommenting.

Never "fix" it by deleting the `workflows:` key. `actionlint` rejects that too,
and it is the same bug with fewer characters.

### 3.2 — Will the heartbeat still have a cell to watch?

The heartbeat picks its canary at run time (`scripts/pick-canary.mjs`): the
cell with an active schedule that should have fired most recently.
Deleting the cell it watches needs no heartbeat edit — the next run picks
another.

Check whether this is the last cell with an active schedule:

```sh
grep -l -E '^[[:space:]]*-[[:space:]]*cron:' .github/workflows/*.yml \
  | xargs grep -l 'npx playwright test' \
  | grep -v -e '/failed-' -e "/${CELL}-tests.yml\$"
```

No output means it is. Tell the user: after the deletion, the weekly heartbeat
posts "no active schedule" instead of a pulse, until another cell's schedule
is turned on. That is not a blocker.

### 3.3 — Would any spec stop running entirely?

A cell is the only thing that executes a spec in CI. Delete the last cell whose
test arguments cover a folder and those specs still exist, still pass locally,
and never run in CI again. Nothing in the repo detects this.

```sh
node .claude/skills/delete-test-workflow/orphan-check.mjs "$CELL"
```

It prints the remaining test arguments and any `*.spec.ts` no remaining cell
would run. It skips `failed-*` workflows, because an ephemeral rerun is scoped to
one past failure and is never coverage.

Three Playwright-specific things it has to handle, and does:

- **There is no `--spec`.** Cells pass *positional* arguments to
  `npx playwright test`, and Playwright matches each one as a **regular
  expression against the test file path** — `tests/smoke/` covers everything
  whose path contains that substring (without the slash, `tests/smoke` would
  also cover `tests/smoke_extra/`). Coverage is therefore a regex test, not a
  glob match.
- **extglob is expanded by the shell, not by Playwright.** A cell written as
  `tests/x/!(a.spec.ts|b.spec.ts)` is expanded by bash before Playwright sees
  it, so the checker expands it too. Without that, an extglob cell would read as
  covering nothing and every spec under it would be falsely reported orphaned.
- **Rerun filters are `file:line`.** Only `failed-*` workflows carry those and
  they are skipped, but the `:line` suffix is stripped anyway so a hand-written
  one in a real cell still resolves to its file.

If it reports orphans, **say so before deleting** and name the files. This is
usually the point at which someone realises they wanted to repoint a cell rather
than delete it. It is advisory, not blocking — retiring a whole suite along with
its specs is legitimate, and so is deleting a cell whose specs are being deleted
in the same change. What is not legitimate is finding out in three weeks.

### 3.4 — Is a run in flight?

```sh
gh run list --workflow="${CELL}-tests.yml" --limit 5 \
  --json status,conclusion,createdAt,url
```

**A `404: workflow ... not found on the default branch` here is not an error.**
It is the expected answer for a cell that has never been merged to `main` — a
cell added and then abandoned on a feature branch has no run history to check,
and nothing to race. Treat it as "no runs in flight", say so, and carry on. Do
not report it as a failure and do not let it block the deletion.

If a run is `in_progress` or `queued`, deleting the file mid-run means the
listener fires for a `workflow_run` whose parent file is gone. The generator
then warns `Parent workflow file for "…" not found — defaulting the rerun to
desktop` and commits a `failed-<cell>.yml` for a cell that no longer exists. It
self-heals — `cleanup-failed-workflows` sweeps it within 24h — but it lands one
confusing commit on `main` first, and a mobile cell's rerun would have been
generated at the wrong viewport.

Offer to wait for the run to finish, or to proceed and mention that a stray
`failed-<cell>.yml` may appear and will be swept.

---

## Step 4 — Confirm before deleting

Show a plain-language summary and wait for a yes. Deletion is not reversible
from here — the file is recoverable from git, but a listener entry silently
removed is not something the user will notice later.

> Deleting cell `seo-mobile-bm`:
> - **removes** `.github/workflows/seo-mobile-bm-tests.yml`
> - **removes** `.github/workflows/failed-seo-mobile-bm.yml` (an ephemeral rerun)
> - **removes** `- seo-mobile-bm-tests` from `generate-failed-rerun.yml`
>   (2 watched parents remain)
> - **updates** `.claude/CLAUDE.md` — cell count 4 → 3, table row removed
> - **leaves** 1 spec with no cell running it: `tests/seo/pagination.spec.ts`
> - **cannot remove** the TestLedger runs — see below

State the leftover count for the listener explicitly. "2 watched parents remain"
is what tells the user Step 3.1 does not apply.

---

## Step 5 — Execute, in this order

The order is not cosmetic.

1. **Remove the listener entry first.** While the entry exists and the cell
   exists, a run finishing mid-deletion generates a rerun. Removing the entry
   first closes that window. Touch exactly one line; do not reflow the block,
   and keep the `MUST NOT include any failed-*` comment above it.
2. **Delete `failed-<cell>.yml`** if present. Use `git rm` so the deletion is
   staged, not an untracked-file surprise.
3. **Delete `<cell>-tests.yml`**, likewise with `git rm`.
4. **Update `.claude/CLAUDE.md`** — the cell count in the `## CI layout — N
   cells` heading, the row in the cell table, and any prose naming the cell.
   Read the section first; do not pattern-match blindly.

Use `git rm` rather than `rm`: it stages the removal, so `git status` shows
`D` and the user reviews a deletion instead of discovering a missing file.

---

## Step 6 — Validate

```sh
# 1. Nothing anywhere still references the cell, except history you chose to keep.
grep -rn --include='*.yml' --include='*.mjs' --include='*.md' \
  -- "$CELL" . 2>/dev/null | grep -v node_modules | grep -v '/\.git/'

# 2. The workflow you edited still lints. THIS IS NOT OPTIONAL: actionlint
#    does not run in CI here (script-tests.yml runs only `node --test`), so this
#    command is the only thing that will ever catch a malformed edit to them.
actionlint .github/workflows/generate-failed-rerun.yml

# 3. Either the listener still names at least one parent and no failed-* name,
#    OR — the Step 3.1 final-entry case — the whole workflow_run: block is
#    commented out and the listener is dispatch-only. Those are the only two
#    valid end states; a `workflows:` key with nothing under it is neither.
sed -n '/workflow_run:/,/types:/p' .github/workflows/generate-failed-rerun.yml

# 4. What the heartbeat will watch now (empty = no active schedule left).
node scripts/pick-canary.mjs

# 5. The repo's own invariants still hold over the REMAINING workflows.
node --test scripts/workflow-invariants.test.mjs scripts/generate-failed-rerun.test.mjs
```

Check 1 is the one that catches a half-deletion. Expect hits only in `scripts/`
comments and test fixtures (bucket 3 from Step 2) — anything in
`.github/workflows/` is a real leftover and must be fixed before finishing.

Check 5 matters because `workflow-invariants.test.mjs` iterates over every
workflow on disk, so it re-validates the two files you edited against the
repo's own invariants. It will not complain about a deleted cell — and it will
not notice an empty listener list either, which is why check 2 exists.

Report the result honestly. A half-deleted cell is worse than an untouched one:
the workflow no longer runs, so nobody sees the failure that would have told
them something is wrong.

---

## Step 7 — What you cannot delete from here (always report this)

None of these blocks the deletion. All of them surprise someone later.

- **TestLedger runs.** Already published runs remain under the project and
  environment — usually desirable, that is the historical record — but a TestLedger
  dashboard will keep listing a cell that no longer exists. Recreating a cell
  of the same name does **not** graft it onto the old cell's history: TestLedger keys
  run identity on (project, provider, repository, run ID, run attempt) and
  receives no cell name at all. Worth saying explicitly to anyone who remembers
  the object-store pipeline, where reusing a name *did* inherit stale trend
  data — that trap is gone.
- **Actions run history.** The workflow disappears from the Actions sidebar once
  the deletion is on the default branch, but past runs remain and stay
  queryable by name.
- **Slack messages.** Past posts stay in the channel.

There is nothing to run for any of these: none are reachable from this repo.
Removing published TestLedger runs, if the user really wants that, is done in TestLedger
by someone with project access.

---

## Step 8 — Final message

Tell them, in this order:

1. What was deleted and what was edited, file by file.
2. **The deletion only takes effect on the default branch.** A cell deleted on
   a feature branch keeps running on its schedule from `main` until the change
   is merged. This is the mirror image of the trap in `add-test-workflow`, where
   a new cell does not start until merge — and it surprises people harder,
   because they watch the schedule fire after "deleting" it.
3. Whether any cell with an active schedule is left. If not, the weekly
   heartbeat posts "no active schedule" until one is turned on.
4. Any specs now orphaned, by name, and that nothing in CI will flag them.
5. The un-deletable traces from Step 7.
6. Anything in bucket 3 you deliberately did not edit, as a follow-up.

Do not commit or push. Leave the staged deletions for the user to review.
