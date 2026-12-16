// Structural invariants for .github/workflows. These are the failures that
// lint clean and pass CI while doing nothing:
//
//   - artifact-paths vs artifacts-path. The publisher declares
//     `artifacts-path` / `artifacts-manifest`. Passing the wrong name is not
//     an error: GitHub logs "Unexpected input(s)" and runs the action anyway,
//     so every artifact was silently dropped for days while the step stayed
//     green.
//   - A manifest step gated on a `steps.<id>` that does not exist in that
//     workflow. The expression evaluates to empty, the step is skipped on
//     every run, and the publish step (gated differently) still succeeds.
//   - A test workflow that grows a pull_request trigger, exposing this repo's
//     secrets to any fork PR.
//   - A checkout that leaves GITHUB_TOKEN in .git/config.
//   - A suite run with no explicit viewport, which silently inherits the
//     config default — a mobile plan comes back as a desktop cell.
//   - A Playwright folder path with no trailing slash. Path arguments are
//     regular expressions matched against part of the file path, so
//     `tests/Search_Page` also runs every sibling folder whose name starts
//     the same — extra specs, no error.
//
// Deliberately dependency-free: no YAML library. `yaml` exists in
// node_modules but only transitively, and this repo pins npm 10.9.8 — see
// build-artifact-manifest.mjs for the same reasoning.
//
// Everything is evaluated per STEP BLOCK rather than by scanning the whole
// file. The first version searched globally, which meant a publisher step
// with no `with:` at all would silently borrow a later step's `with:` and
// validate the wrong keys — the checker could not detect the very shape it
// existed to catch. The tests at the bottom feed it known-BAD workflows,
// including that one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WF_DIR = join(REPO_ROOT, '.github', 'workflows');

// Vendored from MaxwellMaragia/testledger publisher/action.yml. If the action gains
// an input, this list is what needs updating — a wrong name here fails loudly
// instead of being ignored at runtime.
const PUBLISHER_INPUTS = new Set([
  'api-url', 'token', 'project-id', 'environment-id', 'framework',
  'junit-path', 'junit-max-files', 'artifacts-path', 'artifacts-manifest',
  'plan-id', 'job', 'matrix-key', 'fail-on-error',
  // Added to the publisher 2026-09-22 (testledger PR #114, tag v1.4.0): free-text
  // release-under-test label, shown as "Release" on the run's Environment card.
  'ref-context',
]);

// These two check out with a PAT and then `git push origin HEAD:main`, which
// uses the credentials checkout persists. They are the ONLY exception, and it
// is keyed off the filename on purpose: a `token:` on the step is not proof of
// pushing, and treating it as proof would let any workflow opt out of the
// hardening by adding one.
const PUSHERS = new Set(['generate-failed-rerun.yml', 'cleanup-failed-workflows.yml']);

const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) => line.trim() === '';

// Strip a trailing YAML comment, respecting quotes. Without this, `on:
// [workflow_dispatch] # never on push` tokenises "push" and fails a perfectly
// good workflow, and `if: always()  # note` reads as a different expression
// from `if: always()`, so a parity check mismatches on comment text alone.
export function stripInlineComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === "'" && !inDouble) inSingle = !inSingle;
    else if (c === '"' && !inSingle) inDouble = !inDouble;
    else if (c === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).replace(/\s+$/, '');
    }
  }
  return line;
}

// Comment-free view with line indices PRESERVED (comment-only lines become
// blank, not removed). Every check below runs against this: raw-text regexes
// would otherwise both false-positive on commented-out YAML (`# id-token:
// write`) and false-negative on a commented mention that looks like the real
// key (`# MOBILE_VIEWPORT: ...` satisfying the viewport check).
export function codeView(lines) {
  return lines.map((l) => (/^\s*#/.test(l) ? '' : stripInlineComment(l)));
}

// Split a workflow into step blocks: [{ start, end }] over `lines`, where a
// block covers one `- ` list item under a `steps:` key. Bounding every check
// to a block is what stops one step's keys leaking into another's.
export function stepBlocks(lines) {
  const blocks = [];
  let stepsIndent = null;
  let itemIndent = null;
  let cur = null;
  const close = (endIdx) => { if (cur) { cur.end = endIdx; blocks.push(cur); cur = null; } };

  lines.forEach((line, i) => {
    if (/^\s*steps:\s*$/.test(line)) {
      close(i);
      stepsIndent = indentOf(line);
      itemIndent = null;
      return;
    }
    if (stepsIndent === null || isBlank(line)) return;

    const ind = indentOf(line);
    const isItem = /^\s*-\s/.test(line);

    // Dedented to or past `steps:` on a non-item line: the steps block ended.
    if (!isItem && ind <= stepsIndent) { close(i); stepsIndent = null; itemIndent = null; return; }

    if (isItem && (itemIndent === null || ind === itemIndent)) {
      if (itemIndent === null) itemIndent = ind;
      close(i);
      cur = { start: i, end: lines.length };
    }
  });
  close(lines.length);
  return blocks;
}

// `key:` entries directly inside a block, at any depth below `startIdx`,
// stopping when indentation returns to the anchor level.
function keysUnder(lines, startIdx, endIdx) {
  const base = indentOf(lines[startIdx]);
  const keys = [];
  for (let i = startIdx + 1; i < endIdx; i += 1) {
    const line = lines[i];
    if (isBlank(line) || line.trim().startsWith('#')) continue;
    if (indentOf(line) <= base) break;
    const m = /^\s*([A-Za-z0-9_-]+):/.exec(line);
    if (m) keys.push(m[1]);
  }
  return keys;
}

function findInBlock(lines, block, re) {
  for (let i = block.start; i < block.end; i += 1) if (re.test(lines[i])) return i;
  return -1;
}

// `if:` belonging to THIS step, wherever it sits in the block — not a fixed
// lookahead, which broke as soon as a step grew a comment or an env block.
function stepIf(lines, block) {
  const base = indentOf(lines[block.start]) + 2;
  for (let i = block.start; i < block.end; i += 1) {
    if (indentOf(lines[i]) !== base && i !== block.start) continue;
    const m = /^\s*-?\s*if:\s*(.+?)\s*$/.exec(lines[i]);
    if (m) return m[1];
  }
  return null;
}

function stepName(lines, block) {
  for (let i = block.start; i < block.end; i += 1) {
    const m = /^\s*-?\s*name:\s*(.+?)\s*$/.exec(lines[i]);
    if (m) return m[1];
  }
  return null;
}

// Triggers, including the inline forms GitHub accepts:
//   on:            / on: [push, pull_request]   / on: { pull_request: {} }
export function triggersOf(lines) {
  const idx = lines.findIndex((l) => /^on:/.test(l));
  if (idx === -1) return [];
  const inline = /^on:\s*(.+)$/.exec(lines[idx]);
  if (inline && inline[1].trim() !== '') {
    return (inline[1].match(/[A-Za-z_]+/g) || []).filter((t) => t !== 'true');
  }
  const found = [];
  for (let i = idx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (isBlank(line) || line.trim().startsWith('#')) continue;
    if (indentOf(line) === 0) break;
    const m = /^\s{2}([A-Za-z_]+):/.exec(line);
    if (m) found.push(m[1]);
  }
  return found;
}

// Path arguments written one per line after `npx playwright test \`, up to the
// first `--option`. Spec files (with or without :line), extglob lines, quoted
// values, shell variables and template placeholders are not bare folder paths,
// so they are left out.
export function playwrightFolderArgs(lines) {
  const found = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!/npx playwright test\s*\\\s*$/.test(lines[i])) continue;
    for (let j = i + 1; j < lines.length; j += 1) {
      const tokens = lines[j].trim().replace(/\\$/, '').trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0 || tokens[0].startsWith('--')) break;
      for (const t of tokens) {
        if (/\.spec\.[jt]s(:\d+)?$/.test(t) || t.includes('!(') || /^["'$]/.test(t)
          || t.includes('<<') || t.includes('{{')) continue;
        found.push(t);
      }
      if (!/\\\s*$/.test(lines[j])) break;
    }
  }
  return found;
}

export function checkWorkflow(name, rawText) {
  const lines = codeView(rawText.split('\n'));
  const text = lines.join('\n');
  const blocks = stepBlocks(lines);
  const problems = [];
  const isPusher = PUSHERS.has(name);
  const runsSuite = /uses:\s*MaxwellMaragia\/testledger\/publisher@/.test(text);

  const manifests = [];
  const publishes = [];

  for (const block of blocks) {
    // --- publisher inputs, bounded to this step ------------------------------
    if (findInBlock(lines, block, /uses:\s*MaxwellMaragia\/testledger\/publisher@/) !== -1) {
      const withIdx = findInBlock(lines, block, /^\s*with:\s*(\{.*\})?\s*$/);
      if (withIdx === -1) {
        problems.push(`${name}: publisher step has no with: block`);
      } else {
        // `with: { a: 1, b: 2 }` is valid YAML and must not read as "absent".
        const inline = /^\s*with:\s*\{(.*)\}\s*$/.exec(lines[withIdx]);
        const keys = inline
          ? inline[1].split(',').map((kv) => (kv.split(':')[0] || '').trim()).filter(Boolean)
          : keysUnder(lines, withIdx, block.end);
        for (const key of keys) {
          if (!PUBLISHER_INPUTS.has(key)) {
            problems.push(`${name}: publisher input "${key}" is not declared by the action (GitHub ignores it silently)`);
          }
        }
      }
      publishes.push(block);
    }

    // --- checkout hardening, bounded to this step ----------------------------
    if (findInBlock(lines, block, /uses:\s*actions\/checkout@/) !== -1) {
      const hardened = findInBlock(lines, block, /persist-credentials:\s*false/) !== -1;
      if (isPusher) {
        if (hardened) problems.push(`${name}: pushing checkout must NOT set persist-credentials: false (git push needs them)`);
      } else if (!hardened) {
        // A `token:` here is NOT an exemption: only the known pushers are.
        problems.push(`${name}: checkout is missing persist-credentials: false`);
      }
    }

    // Structural, not by display name: renaming the step must not silently
    // switch the parity check off.
    if (findInBlock(lines, block, /build-artifact-manifest\.mjs/) !== -1
        || (stepName(lines, block) || '') === 'Build TestLedger artifact manifest') {
      manifests.push(block);
    }
  }

  // --- triggers --------------------------------------------------------------
  if (runsSuite) {
    for (const t of triggersOf(lines)) {
      if (t === 'pull_request' || t === 'pull_request_target') {
        problems.push(`${name}: "${t}" trigger on a workflow that runs the suite — a fork PR would read this repo's secrets`);
      } else if (t === 'push') {
        problems.push(`${name}: "push" trigger on a workflow that runs the suite — every branch push would burn runners and post a Slack summary; cells are scheduled, ad-hoc runs go through on-demand-tests.yml`);
      }
    }
  }

  // --- permissions -----------------------------------------------------------
  if (/^\s*contents:\s*write/m.test(text)) {
    problems.push(`${name}: contents: write — repo writes belong to the PAT maintenance workflows only`);
  }
  // Nothing in this repo assumes a cloud role, so id-token: write is never
  // justified — it would hand the job a federated-identity token that no step
  // can use. Enforced here rather than only in the add-test-workflow skill,
  // because that skill's grep fires only when it writes a NEW file; an edit to
  // an existing cell would slip straight past it.
  if (/id-token:\s*write/.test(text)) {
    problems.push(`${name}: id-token: write — nothing here assumes a cloud role, so no step can use it`);
  }

  // --- Slack must not decide the job colour ----------------------------------
  // A Slack outage or missing token must neither turn green tests red nor
  // (by failing) skip the mark-failed gate. Any workflow posting the run
  // summary must therefore mark that step continue-on-error - this catches
  // generated cells whose generator regressed the rule.
  {
    const idx = lines.findIndex((l) => /-\s*name:\s*Post run summary to Slack/.test(l));
    if (idx !== -1) {
      const stepEnd = lines.findIndex((l, i) => i > idx && /^\s{6}-\s/.test(l));
      const step = lines.slice(idx, stepEnd === -1 ? lines.length : stepEnd).join('\n');
      if (!/continue-on-error:\s*true/.test(step)) {
        problems.push(`${name}: \"Post run summary to Slack\" is missing continue-on-error: true (Slack would decide the job colour)`);
      }
    }
  }

  // --- viewport is explicit --------------------------------------------------
  // Anchored to line start: MOBILE_VIEWPORT ENDS with this key name, so an
  // unanchored /VIEWPORT:/ would let the dead boolean satisfy the live check —
  // the exact half-migration the rejection below exists to catch.
  if (/npx (cypress run|playwright test)/.test(text) && !/^\s*VIEWPORT:/m.test(text)) {
    problems.push(`${name}: runs the suite but does not set VIEWPORT (viewport would be implicit)`);
  }
  // MOBILE_VIEWPORT was a boolean and is no longer read by the runner config.
  // A leftover is worse than nothing: the cell runs at the DEFAULT viewport
  // while its name and its Slack message both claim otherwise,
  // and nothing in the output contradicts them.
  if (/MOBILE_VIEWPORT:/.test(text)) {
    problems.push(`${name}: sets MOBILE_VIEWPORT, which the runner config no longer reads — use VIEWPORT: <desktop|wide|ipad|ipad-landscape|mobile>`);
  }

  // --- the TestLedger run link is actually wired -----------------------------------
  // The publisher exposes a `testledger-run-url` output and post-cell-summary.mjs
  // turns it into the "VIEW IN TESTLEDGER" link. NOTHING fails when the wire is
  // missing: the cell runs, publishes to TestLedger, posts to Slack, and the link is
  // simply absent — so a cell generated before the wire existed shipped without
  // it and stayed green. This is the check that makes that visible.
  //
  // Keyed off the publish step's own id rather than the literal string "testledger",
  // so renaming the step id keeps the pair consistent instead of silently
  // passing.
  const slackSteps = blocks.filter((b) => findInBlock(lines, b, /post-cell-summary\.mjs/) !== -1);
  if (publishes.length && slackSteps.length) {
    for (const block of publishes) {
      const idIdx = findInBlock(lines, block, /^\s*id:\s*["']?[A-Za-z0-9_-]+["']?\s*$/);
      if (idIdx === -1) {
        problems.push(`${name}: a TestLedger publish step has no id, so its testledger-run-url output cannot be referenced — the VIEW IN TESTLEDGER link would be silently absent from Slack`);
        continue;
      }
      const id = /id:\s*["']?([A-Za-z0-9_-]+)/.exec(lines[idIdx])[1];
      // Optional quotes: `TESTLEDGER_RUN_URL: "${{ ... }}"` is valid YAML with identical
      // behaviour, and a formatter could introduce it. Requiring the bare form
      // made this invariant FAIL a correctly wired workflow — verified. Same
      // allowance the step-id check above makes for `id: "junit"`.
      // Anchored across the WHOLE value, not just a prefix match: unanchored,
      // `${{ steps.testledger.outputs.testledger-run-url }}-ignored` satisfied this check
      // and then reached Slack as a broken link. codeView has already stripped
      // inline comments, so `$` is the real end of the value.
      // The quote is CAPTURED and back-referenced, so whitespace is allowed only
      // outside the quotes or inside `${{ }}` — never between them. With the
      // quote and the padding independent, `" ${{ ... }} "` passed here and YAML
      // kept the spaces, handing Slack a malformed URL.
      const wired = new RegExp(
        `^\\s*TESTLEDGER_RUN_URL:\\s*(["'])?\\$\\{\\{\\s*steps\\.${id}\\.outputs\\.testledger-run-url\\s*\\}\\}\\1\\s*$`);
      // Bounded to the step that actually runs post-cell-summary.mjs — an env
      // var only reaches the script if it is on THAT step. Searching the whole
      // workflow accepted TESTLEDGER_RUN_URL on any unrelated step (verified), which
      // is exactly the leak every other check in this file is block-bounded to
      // avoid.
      if (!slackSteps.some((sb) => findInBlock(lines, sb, wired) !== -1)) {
        problems.push(`${name}: publishes to TestLedger as steps.${id} but the step running post-cell-summary.mjs does not set TESTLEDGER_RUN_URL from steps.${id}.outputs.testledger-run-url — Slack would post without the VIEW IN TESTLEDGER link`);
      }
      // The outcome is the other half of the same wire. The publish step is
      // continue-on-error, so a failed publish removes the VIEW IN TESTLEDGER link
      // and changes nothing else — without the outcome post-cell-summary.mjs
      // cannot tell that apart from a normal run, and posts a summary whose
      // only report link is silently gone. Same optional-quote allowance.
      // Anchored for the same reason, and it bites harder here: a trailing
      // fragment makes the value `failure-ignored`, which matches none of the
      // reporter's states, so the guard passes CI and then stays silent on
      // exactly the failure it exists to announce.
      // Same captured-quote form, and the consequence is worse: YAML preserves
      // the padding, so the reporter receives " failure " and compares it
      // exactly against 'failure' — no match, no warning, invariant green.
      const outcomeWired = new RegExp(
        `^\\s*TESTLEDGER_OUTCOME:\\s*(["'])?\\$\\{\\{\\s*steps\\.${id}\\.outcome\\s*\\}\\}\\1\\s*$`);
      if (!slackSteps.some((sb) => findInBlock(lines, sb, outcomeWired) !== -1)) {
        problems.push(`${name}: publishes to TestLedger as steps.${id} but the step running post-cell-summary.mjs does not set TESTLEDGER_OUTCOME from steps.${id}.outcome — a failed publish would post as a normal run with its report link silently missing`);
      }
    }
  }

  // --- manifest/publish parity, over EVERY such pair -------------------------
  // A publish step is only REQUIRED to have a manifest partner when it passes
  // artifact inputs. Publishing JUnit alone is legitimate — demanding a
  // manifest there would be the checker inventing a rule of its own.
  const publishesWithArtifacts = publishes.filter(
    (b) => findInBlock(lines, b, /artifacts-(path|manifest):/) !== -1,
  );
  if (publishesWithArtifacts.length > manifests.length) {
    problems.push(`${name}: ${publishesWithArtifacts.length} publish step(s) pass artifact inputs but only ${manifests.length} step(s) build a manifest — the inputs would resolve empty`);
  }
  const pairs = Math.min(manifests.length, publishes.length);
  for (let i = 0; i < pairs; i += 1) {
    const a = stepIf(lines, manifests[i]);
    const b = stepIf(lines, publishes[i]);
    if (a !== b) {
      problems.push(`${name}: manifest if (${a}) != publish if (${b}) — one can be skipped while the other runs`);
    }
    for (const cond of [a, b].filter(Boolean)) {
      for (const m of cond.matchAll(/steps\.([A-Za-z0-9_-]+)\./g)) {
        // Quotes are valid YAML: `id: "junit"`. Trailing comments are already
        // gone via codeView, so only the quote forms need allowing here.
        if (!new RegExp(`^\\s*id:\\s*["']?${m[1]}["']?\\s*$`, 'm').test(text)) {
          problems.push(`${name}: condition references steps.${m[1]} which has no matching id in this workflow`);
        }
      }
    }
  }

  // --- Playwright folder paths end in / ------------------------------------
  for (const p of playwrightFolderArgs(lines)) {
    if (!p.endsWith('/')) {
      problems.push(`${name}: Playwright folder path "${p}" has no trailing / — it is matched as a pattern, so it also runs every sibling folder whose name starts with "${p.split('/').pop()}"`);
    }
  }

  return problems;
}

const HEAD = `name: x
on:
  workflow_dispatch:
jobs:
  test:
    steps:
`;
const CHECKOUT = `      - uses: actions/checkout@v6
        with:
          persist-credentials: false
`;

test('every workflow in this repo satisfies the invariants', () => {
  assert.ok(existsSync(WF_DIR), `${WF_DIR} should exist`);
  const all = [];
  for (const f of readdirSync(WF_DIR).filter((x) => x.endsWith('.yml'))) {
    all.push(...checkWorkflow(f, readFileSync(join(WF_DIR, f), 'utf-8')));
  }
  assert.deepEqual(all, []);
});

// The skill's embedded template is the source of every cell created from now on,
// but nothing ever executed it — so a template that drifted from these
// invariants would keep generating broken cells while the repo's own workflows
// stayed green. That is exactly how a generated cell shipped with no VIEW IN
// TESTLEDGER wiring. Render the template with plausible values and hold it to the
// SAME checks the real workflows face.
test("the add-test-workflow skill's cell template satisfies every invariant", () => {
  const skill = join(REPO_ROOT, '.claude', 'skills', 'add-test-workflow', 'SKILL.md');
  if (!existsSync(skill)) return;
  // Newlines normalised and the fence tag allowed to be yaml OR yml: this test is
  // about the template's CONTENT, and a CRLF checkout or a harmless fence rename
  // should not make it claim the template is missing.
  const md = readFileSync(skill, 'utf-8').replace(/\r\n/g, '\n');
  const block = md.match(/```ya?ml\n(name: \{\{CELL\}\}-tests\n[\s\S]*?)```/);
  assert.ok(block,
    'could not find the skill cell template (a ```yaml block starting `name: {{CELL}}-tests`)');

  const SUBS = {
    '{{CELL}}': 'smoke-mobile-bm',
    '{{SUITE}}': 'smoke',
    '{{VIEWPORT}}': 'mobile',
    '{{TENANT}}': 'bm',
    '{{CRON}}': '15 2 * * *',
    '{{CRON_COMMENT}}': '02:15 UTC (04:15 SAST)',
    '{{TENANT_ENV}}': 'BM_BASE_URL: ${{ vars.BM_BASE_URL }}',
    '{{TEST_PATHS}}': 'tests/smoke/ \\',
  };
  let rendered = block[1];
  for (const [k, v] of Object.entries(SUBS)) rendered = rendered.replaceAll(k, v);

  // A placeholder added to the template must be added here too, or it reaches
  // checkWorkflow unsubstituted and the failure points at the wrong thing.
  assert.equal(rendered.match(/\{\{[A-Z_]+\}\}/g), null,
    'the template gained a placeholder this test does not substitute');

  assert.deepEqual(checkWorkflow('smoke-mobile-bm-tests.yml', rendered), []);
});

// Same reasoning as the skill template above, for the other generator in the
// repo. The committed failed-<cell>.yml is covered by the sweep over
// .github/workflows, but that file is OUTPUT — it was generated from an earlier
// version of the template. Drop a wire from the template and the stale committed
// output keeps passing while every future rerun is broken. So check the template
// itself, rendered.
test('the failed-rerun template satisfies every invariant', () => {
  const tmpl = join(REPO_ROOT, 'scripts', 'templates', 'failed-rerun.yml.tmpl');
  if (!existsSync(tmpl)) return;

  const SUBS = {
    '<<CELL>>': 'smoke-bm',
    '<<SUITE>>': 'smoke',
    '<<PROJECT>>': 'bm',
    '<<VIEWPORT>>': 'desktop',
    '<<TEST_FILTERS>>': 'tests/smoke/page-title.spec.ts:12',
  };
  // Normalised for the same reason as the skill template above.
  let rendered = readFileSync(tmpl, 'utf-8').replace(/\r\n/g, '\n');
  for (const [k, v] of Object.entries(SUBS)) rendered = rendered.replaceAll(k, v);

  assert.equal(rendered.match(/<<[A-Z_]+>>/g), null,
    'the template gained a placeholder this test does not substitute');

  assert.deepEqual(checkWorkflow('failed-smoke-bm.yml', rendered), []);
});


// ---------------------------------------------------------------------------
// The checker is only worth having if it FAILS on the real historical bugs.

test('catches the wrong publisher input name (the artifact-paths bug)', () => {
  const bad = `${HEAD}${CHECKOUT}      - uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
          artifact-paths: cypress/screenshots
`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /artifact-paths/.test(x)));
});

// The bug the first version of this checker could not see: with a global
// search, the publisher step below borrows the LATER step's with: block and
// reports nothing wrong.
test('catches a publisher step with no with: block, even when a later step has one', () => {
  const bad = `${HEAD}${CHECKOUT}      - uses: MaxwellMaragia/testledger/publisher@v1
      - uses: actions/upload-artifact@v4
        with:
          name: results
`;
  const p = checkWorkflow('bad.yml', bad);
  assert.ok(p.some((x) => /no with: block/.test(x)), p.join('; '));
  assert.ok(!p.some((x) => /"name" is not declared/.test(x)), `leaked into the next step: ${p.join('; ')}`);
});

test('catches a pull_request trigger on a suite workflow', () => {
  const bad = `name: x
on:
  pull_request:
  workflow_dispatch:
jobs:
  test:
    steps:
${CHECKOUT}      - uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /fork PR/.test(x)));
});

test('catches inline trigger forms too', () => {
  for (const onLine of ['on: [push, workflow_dispatch]', 'on: { pull_request: {} }']) {
    const bad = `name: x
${onLine}
jobs:
  test:
    steps:
${CHECKOUT}      - uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
`;
    const p = checkWorkflow('bad.yml', bad);
    assert.ok(p.some((x) => /trigger on a workflow that runs the suite/.test(x)), `${onLine} -> ${p.join('; ')}`);
  }
});

test('push and pull_request get different, accurate messages', () => {
  const mk = (trig) => `name: x
on:
  ${trig}:
jobs:
  test:
    steps:
${CHECKOUT}      - uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
`;
  assert.ok(checkWorkflow('a.yml', mk('pull_request')).some((x) => /fork PR would read this repo's secrets/.test(x)));
  const pushMsg = checkWorkflow('a.yml', mk('push')).find((x) => /"push" trigger/.test(x));
  assert.ok(pushMsg && !/fork PR/.test(pushMsg), `push message should not talk about forks: ${pushMsg}`);
});

test('catches a checkout without persist-credentials', () => {
  assert.ok(checkWorkflow('bad.yml', `${HEAD}      - uses: actions/checkout@v6\n`)
    .some((x) => /persist-credentials/.test(x)));
});

test('a token: on the checkout is NOT an exemption for a non-pusher', () => {
  const bad = `${HEAD}      - uses: actions/checkout@v6
        with:
          token: \${{ secrets.SOME_PAT }}
`;
  const p = checkWorkflow('not-a-pusher.yml', bad);
  assert.ok(p.some((x) => /persist-credentials/.test(x)), p.join('; '));
});

test('does NOT flag the PAT-pushing maintenance workflows', () => {
  const pusher = `${HEAD}      - uses: actions/checkout@v6
        with:
          ref: main
          token: \${{ secrets.WORKFLOW_GEN_TOKEN }}
`;
  assert.deepEqual(checkWorkflow('generate-failed-rerun.yml', pusher), []);
});

test('catches a manifest step gated on a step id that does not exist', () => {
  const bad = `${HEAD}${CHECKOUT}      - name: Build TestLedger artifact manifest
        if: always() && steps.junit.outputs.produced == 'true'
        id: artifacts
      - name: Publish test results to TestLedger
        if: always()
        uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
`;
  const p = checkWorkflow('bad.yml', bad);
  assert.ok(p.some((x) => /!=/.test(x)), p.join('; '));
  assert.ok(p.some((x) => /steps\.junit/.test(x)), p.join('; '));
});

// The old fixed 8-line lookahead lost the `if:` as soon as a step grew a
// comment block or env vars — reporting "if (null) != if (null)" as a pass.
test('finds if: even when it sits far down a long step block', () => {
  const bad = `${HEAD}${CHECKOUT}      - name: Build TestLedger artifact manifest
        id: artifacts
        env:
          A: "1"
          B: "2"
          C: "3"
          D: "4"
          E: "5"
          F: "6"
          G: "7"
        if: always() && steps.nope.outputs.x == 'true'
        run: |
          echo hi
      - name: Publish test results to TestLedger
        if: always()
        uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
`;
  const p = checkWorkflow('bad.yml', bad);
  assert.ok(p.some((x) => /manifest if \(always\(\) && steps\.nope/.test(x)), p.join('; '));
});

test('rejects id-token: write outright', () => {
  const bad = `name: x
on:
  workflow_dispatch:
permissions:
  contents: read
  id-token: write
jobs:
  test:
    steps:
${CHECKOUT}`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /id-token/.test(x)),
    'id-token: write must be rejected on its own terms now that no step assumes a cloud role');
});

test('catches a suite workflow that leaves the viewport implicit', () => {
  const bad = `${HEAD}${CHECKOUT}      - name: Run
        run: npx cypress run --browser electron
`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /does not set VIEWPORT/.test(x)));
});

// The rename's failure mode, pinned: a workflow carrying only the dead boolean
// must fail BOTH checks — it does not set VIEWPORT, and it still sets the key
// nothing reads. An unanchored presence regex would have passed the first.
test('a leftover MOBILE_VIEWPORT satisfies nothing and is reported', () => {
  const bad = `${HEAD}${CHECKOUT}      - name: Run
        run: npx cypress run --browser electron
        env:
          MOBILE_VIEWPORT: "true"
`;
  const problems = checkWorkflow('bad.yml', bad);
  assert.ok(problems.some((x) => /does not set VIEWPORT/.test(x)),
    'the dead boolean must not satisfy the viewport invariant');
  assert.ok(problems.some((x) => /no longer reads/.test(x)),
    'the dead boolean must be reported in its own right');
});

// ---------------------------------------------------------------------------
// The TestLedger run link, as bad-workflow fixtures. Every other invariant in this
// file has these; this one shipped with only passing-template coverage, so
// nothing stopped the CHECKER itself from regressing.

const PUBLISH = (id) => `      - name: Publish test results to TestLedger
${id ? `        id: ${id}\n` : ''}        uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
`;
const SLACK = (env) => `      - name: Post run summary to Slack
        continue-on-error: true
${env ? `        env:\n          ${env}\n` : ''}        run: node scripts/post-cell-summary.mjs
`;
// Correct wiring is BOTH halves: the URL is the link, the outcome is what
// distinguishes "no link because the publish failed" from a normal run.
const WIRED_URL = 'TESTLEDGER_RUN_URL: ${{ steps.testledger.outputs.testledger-run-url }}';
const WIRED_OUTCOME = 'TESTLEDGER_OUTCOME: ${{ steps.testledger.outcome }}';
const WIRED = `${WIRED_URL}\n          ${WIRED_OUTCOME}`;

test('a correctly wired TestLedger run link produces no finding', () => {
  const good = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(WIRED)}`;
  assert.deepEqual(checkWorkflow('good.yml', good), []);
});

// Pins the quote allowance: these three are the same wiring, and all must pass.
test('a quoted or loosely spaced TESTLEDGER_RUN_URL expression is accepted', () => {
  for (const v of ['${{ steps.testledger.outputs.testledger-run-url }}',
                   '"${{ steps.testledger.outputs.testledger-run-url }}"',
                   "'${{ steps.testledger.outputs.testledger-run-url }}'",
                   '${{  steps.testledger.outputs.testledger-run-url  }}']) {
    const good = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(`TESTLEDGER_RUN_URL: ${v}\n          ${WIRED_OUTCOME}`)}`;
    assert.deepEqual(checkWorkflow('good.yml', good), [], `rejected an equivalent form: ${v}`);
  }
});

// The outcome half gets the same three checks the URL half has: missing,
// quote-tolerant, and not-on-the-Slack-step.
test('catches a Slack step that never sets TESTLEDGER_OUTCOME', () => {
  const bad = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(WIRED_URL)}`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /does not set TESTLEDGER_OUTCOME/.test(x)),
    'the outcome wire must be enforced too, not just the URL wire');
});

test('a quoted or loosely spaced TESTLEDGER_OUTCOME expression is accepted', () => {
  for (const v of ['${{ steps.testledger.outcome }}',
                   '"${{ steps.testledger.outcome }}"',
                   "'${{ steps.testledger.outcome }}'",
                   '${{  steps.testledger.outcome  }}']) {
    const good = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(`${WIRED_URL}\n          TESTLEDGER_OUTCOME: ${v}`)}`;
    assert.deepEqual(checkWorkflow('good.yml', good), [], `rejected an equivalent form: ${v}`);
  }
});

test('TESTLEDGER_OUTCOME on a step other than the Slack step is not accepted', () => {
  const stray = `      - name: Unrelated
        env:
          ${WIRED_OUTCOME}
        run: echo hi
`;
  const bad = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${stray}${SLACK(WIRED_URL)}`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /does not set TESTLEDGER_OUTCOME/.test(x)),
    'an env var only reaches the script if it sits on THAT step');
});

test('the outcome check follows a renamed publish step id', () => {
  const bad = `${HEAD}${CHECKOUT}${PUBLISH('publish')}${SLACK('TESTLEDGER_RUN_URL: ${{ steps.publish.outputs.testledger-run-url }}')}`;
  const p = checkWorkflow('bad.yml', bad);
  assert.ok(p.some((x) => /steps\.publish\.outcome/.test(x)), p.join('; '));
});

// Both halves are anchored to the whole value. Unanchored, a trailing fragment
// passed CI and then broke at runtime — a dead link for the URL, and for the
// outcome a value matching none of the reporter's states, silencing the warning.
test('a trailing fragment on either TestLedger wire is rejected', () => {
  const badUrl = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(
    `TESTLEDGER_RUN_URL: ${'${{ steps.testledger.outputs.testledger-run-url }}-ignored'}\n          ${WIRED_OUTCOME}`)}`;
  assert.ok(checkWorkflow('bad.yml', badUrl).some((x) => /does not set TESTLEDGER_RUN_URL/.test(x)),
    'a trailing fragment must not satisfy the URL wire');

  const badOutcome = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(
    `${WIRED_URL}\n          TESTLEDGER_OUTCOME: ${'${{ steps.testledger.outcome }}-ignored'}`)}`;
  assert.ok(checkWorkflow('bad.yml', badOutcome).some((x) => /does not set TESTLEDGER_OUTCOME/.test(x)),
    'a trailing fragment must not satisfy the outcome wire');
});

// A quoted value padded inside the quotes is NOT the same wire: YAML keeps the
// spaces, so the URL arrives malformed and the outcome arrives as " failure ",
// which the reporter compares exactly against 'failure' and never matches —
// invariant green, warning silently dead.
test('a quoted TestLedger value padded inside the quotes is rejected', () => {
  const padUrl = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(
    `TESTLEDGER_RUN_URL: ${'" ${{ steps.testledger.outputs.testledger-run-url }} "'}\n          ${WIRED_OUTCOME}`)}`;
  assert.ok(checkWorkflow('bad.yml', padUrl).some((x) => /does not set TESTLEDGER_RUN_URL/.test(x)),
    'padding inside the quotes must not satisfy the URL wire');

  const padOut = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(
    `${WIRED_URL}\n          TESTLEDGER_OUTCOME: ${'" ${{ steps.testledger.outcome }} "'}`)}`;
  assert.ok(checkWorkflow('bad.yml', padOut).some((x) => /does not set TESTLEDGER_OUTCOME/.test(x)),
    'padding inside the quotes must not satisfy the outcome wire');

  // ...while a mismatched quote pair is not accidentally allowed either.
  const mismatched = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(
    `${WIRED_URL}\n          TESTLEDGER_OUTCOME: ${'"${{ steps.testledger.outcome }}\''}`)}`;
  assert.ok(checkWorkflow('bad.yml', mismatched).some((x) => /does not set TESTLEDGER_OUTCOME/.test(x)),
    'the closing quote must match the opening one');
});

// A lone opening quote is malformed YAML — the workflow would not even load —
// so it must never read as correctly wired. The backreference is mandatory;
// JavaScript matches it as empty when the optional group did not participate,
// which is what keeps the unquoted form valid.
test('an unclosed quote on either TestLedger wire is rejected', () => {
  const badUrl = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(
    `TESTLEDGER_RUN_URL: ${'"${{ steps.testledger.outputs.testledger-run-url }}'}\n          ${WIRED_OUTCOME}`)}`;
  assert.ok(checkWorkflow('bad.yml', badUrl).some((x) => /does not set TESTLEDGER_RUN_URL/.test(x)),
    'an unclosed quote must not satisfy the URL wire');

  const badOut = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(
    `${WIRED_URL}\n          TESTLEDGER_OUTCOME: ${'"${{ steps.testledger.outcome }}'}`)}`;
  assert.ok(checkWorkflow('bad.yml', badOut).some((x) => /does not set TESTLEDGER_OUTCOME/.test(x)),
    'an unclosed quote must not satisfy the outcome wire');
});

test('catches a TestLedger publish step with no id', () => {
  const bad = `${HEAD}${CHECKOUT}${PUBLISH(null)}${SLACK(WIRED)}`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /publish step has no id/.test(x)));
});

test('catches a Slack step that never sets TESTLEDGER_RUN_URL', () => {
  const bad = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}${SLACK(null)}`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /does not set TESTLEDGER_RUN_URL/.test(x)));
});

// The leak Copilot found: an unbounded search accepted the env var anywhere in
// the file, so a TESTLEDGER_RUN_URL on an unrelated step satisfied the check while
// post-cell-summary.mjs received nothing.
test('catches TESTLEDGER_RUN_URL set on a step other than the Slack step', () => {
  const bad = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}      - name: Unrelated step
        env:
          ${WIRED}
        run: echo hi
${SLACK(null)}`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /does not set TESTLEDGER_RUN_URL/.test(x)),
    'the env var must be bound to the step that runs post-cell-summary.mjs');
});

// A renamed publish step id must keep the pair consistent, not silently pass.
test('the check follows a renamed publish step id', () => {
  const good = `${HEAD}${CHECKOUT}${PUBLISH('publish')}${SLACK('TESTLEDGER_RUN_URL: ${{ steps.publish.outputs.testledger-run-url }}\n          TESTLEDGER_OUTCOME: ${{ steps.publish.outcome }}')}`;
  assert.deepEqual(checkWorkflow('good.yml', good), []);

  const bad = `${HEAD}${CHECKOUT}${PUBLISH('publish')}${SLACK(WIRED)}`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /steps\.publish/.test(x)),
    'a TESTLEDGER_RUN_URL pointing at the wrong step id must fail');
});

// A workflow that publishes but never posts to Slack is legitimate — demanding
// the wire there would be the checker inventing a rule of its own.
test('a publish step with no Slack step in the workflow is not flagged', () => {
  const good = `${HEAD}${CHECKOUT}${PUBLISH('testledger')}`;
  assert.deepEqual(checkWorkflow('good.yml', good), []);
});

// ---------------------------------------------------------------------------
// Comments must not create findings, and must not satisfy them either.

test('a comment mentioning a forbidden trigger does not fail a good workflow', () => {
  const good = `name: x
on: [workflow_dispatch] # deliberately never push or pull_request
jobs:
  test:
    steps:
${CHECKOUT}      - uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
`;
  assert.deepEqual(checkWorkflow('good.yml', good), []);
});

test('commented-out YAML does not trigger findings', () => {
  const good = `name: x
on:
  workflow_dispatch:
permissions:
  contents: read
  # id-token: write   <- kept for reference, not active
jobs:
  test:
    steps:
${CHECKOUT}`;
  assert.deepEqual(checkWorkflow('good.yml', good), []);
});

test('a commented-out VIEWPORT does NOT satisfy the viewport invariant', () => {
  const bad = `${HEAD}${CHECKOUT}      - name: Run
        # VIEWPORT: mobile
        run: npx cypress run --browser electron
`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /does not set VIEWPORT/.test(x)));
});

test('trailing comments on if: do not create a false parity mismatch', () => {
  const good = `${HEAD}${CHECKOUT}      - name: Build TestLedger artifact manifest
        if: always()   # bounded to a produced junit
        id: artifacts
        run: node scripts/build-artifact-manifest.mjs
      - name: Publish test results to TestLedger
        if: always()
        uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
          artifacts-path: x
      - name: Run
        run: npx cypress run
        env:
          VIEWPORT: desktop
`;
  assert.deepEqual(checkWorkflow('good.yml', good), []);
});

test('with: accepts a trailing comment and an inline map', () => {
  for (const withLine of ['        with: # inputs below', '        with: { junit-path: junit.xml }']) {
    const good = `${HEAD}${CHECKOUT}      - uses: MaxwellMaragia/testledger/publisher@v1
${withLine}
          junit-path: junit.xml
`;
    const p = checkWorkflow('good.yml', good);
    assert.ok(!p.some((x) => /no with: block/.test(x)), `${withLine} -> ${p.join('; ')}`);
  }
});

test('an inline with: map still has its keys validated', () => {
  const bad = `${HEAD}${CHECKOUT}      - uses: MaxwellMaragia/testledger/publisher@v1
        with: { junit-path: junit.xml, artifact-paths: shots }
`;
  assert.ok(checkWorkflow('bad.yml', bad).some((x) => /artifact-paths/.test(x)));
});

test('a quoted or commented id: still satisfies the step-id reference check', () => {
  for (const idLine of ['        id: "junit"', '        id: junit # the merge step']) {
    const good = `${HEAD}${CHECKOUT}      - name: Merge
${idLine}
        run: echo hi
      - name: Build TestLedger artifact manifest
        if: always() && steps.junit.outputs.produced == 'true'
        run: node scripts/build-artifact-manifest.mjs
      - name: Publish test results to TestLedger
        if: always() && steps.junit.outputs.produced == 'true'
        uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
`;
    const p = checkWorkflow('good.yml', good);
    assert.ok(!p.some((x) => /no matching id/.test(x)), `${idLine} -> ${p.join('; ')}`);
  }
});

test('the manifest step is found structurally, so a rename cannot disable parity', () => {
  const bad = `${HEAD}${CHECKOUT}      - name: Prepare artefact mapping
        if: always() && steps.nope.outputs.x == 'true'
        run: node scripts/build-artifact-manifest.mjs
      - name: Publish test results to TestLedger
        if: always()
        uses: MaxwellMaragia/testledger/publisher@v1
        with:
          junit-path: junit.xml
`;
  const p = checkWorkflow('bad.yml', bad);
  assert.ok(p.some((x) => /!=/.test(x)), `rename disabled the parity check: ${p.join('; ')}`);
});

const RUN = (paths) => `name: x
on:
  workflow_dispatch:
jobs:
  test:
    steps:
      - name: Run Playwright tests
        env:
          VIEWPORT: desktop
        run: |
          npx playwright test \\
${paths.map((p) => `            ${p} \\`).join('\n')}
            --project=bm \\
            --retries=1
`;

test('catches a Playwright folder path with no trailing slash', () => {
  const problems = checkWorkflow('a-tests.yml', RUN(['tests/Search_Page']));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /"tests\/Search_Page" has no trailing \//);
});

test('accepts folder paths with a slash, spec files, extglob lines and arrays', () => {
  assert.deepEqual(checkWorkflow('a-tests.yml', RUN([
    'tests/smoke/',
    'tests/seo/home.spec.ts',
    'smoke/page-title.spec.ts:8',
    'tests/seo/!(video.spec.ts|article.spec.ts)',
    '"${SPECS[@]}"',
  ])), []);
});

// on-demand-tests.yml's `environment` choices must mirror tenants.json.
// Workflow inputs cannot be generated, so this list is kept by hand — and a
// tenant missing from it cannot be run on demand, while an extra one fails at
// config load. Neither shows up until someone clicks Run workflow.
export function choiceOptions(yaml, input) {
  const lines = codeView(yaml.split('\n'));
  const name = input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = lines.findIndex((l) => new RegExp(`^\\s+${name}:\\s*$`).test(l));
  if (start === -1) return null;
  const indent = indentOf(lines[start]);
  let options = null;
  let fallback = null;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (isBlank(line)) continue;
    if (indentOf(line) <= indent) break;
    const d = /^\s+default:\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
    if (d) fallback = d[1];
    const inline = /^\s+options:\s*\[(.*)\]\s*$/.exec(line);
    if (inline) {
      options = inline[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      continue;
    }
    if (/^\s+options:\s*$/.test(line)) {
      options = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        const item = /^\s+-\s*["']?([^"'\s]+)["']?\s*$/.exec(lines[j]);
        if (isBlank(lines[j])) continue;
        if (!item) break;
        options.push(item[1]);
        i = j;
      }
    }
  }
  return { options, default: fallback };
}

test("on-demand-tests.yml's environment choices match tenants.json", (t) => {
  const wf = join(WF_DIR, 'on-demand-tests.yml');
  const tenantsPath = join(REPO_ROOT, 'tenants.json');
  // Both ship with the template. A repo that deleted one has nothing to
  // compare; say so in the test output instead of passing silently.
  if (!existsSync(wf) || !existsSync(tenantsPath)) {
    t.skip('on-demand-tests.yml or tenants.json is missing');
    return;
  }
  const tenants = Object.keys(JSON.parse(readFileSync(tenantsPath, 'utf-8'))).sort();
  const env = choiceOptions(readFileSync(wf, 'utf-8'), 'environment');
  assert.ok(env && env.options, 'on-demand-tests.yml has no `environment` input with options');
  const options = [...env.options].sort();
  const duplicates = options.filter((o, i) => options.indexOf(o) !== i);
  assert.deepEqual(duplicates, [], 'on-demand-tests.yml `environment` options list a tenant more than once');
  const missing = tenants.filter((t) => !options.includes(t));
  const extra = options.filter((o) => !tenants.includes(o));
  assert.deepEqual({ missing, extra }, { missing: [], extra: [] },
    'on-demand-tests.yml `environment` options must list exactly the tenants.json keys');
  if (env.default) {
    assert.ok(tenants.includes(env.default), `environment default "${env.default}" is not a tenants.json key`);
  }
});

test('choiceOptions reads block and inline option lists and ignores comments', () => {
  const yaml = `on:
  workflow_dispatch:
    inputs:
      environment:
        type: choice
        default: staging   # the usual one
        options:
          - staging
          - "admin-prod"   # quoted
      viewport:
        options: [desktop, mobile]
`;
  assert.deepEqual(choiceOptions(yaml, 'environment'), { options: ['staging', 'admin-prod'], default: 'staging' });
  assert.deepEqual(choiceOptions(yaml, 'viewport').options, ['desktop', 'mobile']);
  assert.equal(choiceOptions(yaml, 'missing'), null);
  // The input name is matched literally, not as a pattern.
  assert.equal(choiceOptions('    axb:\n      options: [x]\n', 'a.b'), null);
});

// add-test-workflow Step 8 runs a grep that the user reads as pass/fail, and
// a failing cell does not ship. Nothing executes that grep in CI, so pull its
// TENANT pattern out of the skill and hold it to the same slug rule as
// scripts/lib/rerun-parent.mjs: valid tenants pass, anything else fails.
test("add-test-workflow Step 8's TENANT check accepts every valid tenant slug", (t) => {
  const skill = join(REPO_ROOT, '.claude', 'skills', 'add-test-workflow', 'SKILL.md');
  if (!existsSync(skill)) {
    t.skip('add-test-workflow skill is missing');
    return;
  }
  const md = readFileSync(skill, 'utf-8');
  const shape = md.match(/grep -qE '(\^ \+TENANT: [^']+)' "\$f"/);
  const prefix = md.match(/! grep -qE '(\^ \+TENANT: [^']+)' "\$f"/);
  assert.ok(shape && prefix, 'could not find both TENANT greps in add-test-workflow Step 8');
  // grep -E patterns; these use nothing that differs from JS RegExp.
  const ok = (slug) => {
    const line = `          TENANT: ${slug}`;
    return new RegExp(shape[1]).test(line) && !new RegExp(prefix[1]).test(line);
  };
  for (const slug of ['bm', 'brk', 'prod', 'admin-prod', 'pb-crm-mihai-1', 'crm-base', 'pre-mobile', 'mobileapp']) {
    assert.ok(ok(slug), `valid tenant "${slug}" is rejected`);
  }
  for (const slug of ['Bad', 'admin_prod', '-lead', 'trail-', 'two--hyphens', 'a b', '',
    'mobile-bm', 'desktop', 'ipad-landscape-x', 'wide-prod']) {
    assert.equal(ok(slug), false, `invalid tenant "${slug}" is accepted`);
  }
});
