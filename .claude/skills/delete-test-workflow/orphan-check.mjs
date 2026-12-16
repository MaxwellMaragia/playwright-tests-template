// Which spec files would no remaining cell execute, if DOOMED were deleted?
//
// Usage: node orphan-check.mjs <cell> [workflowDir] [specRoot]
//
// Playwright-specific, and it differs from the Cypress twin in three ways:
//
//   1. There is no --spec. Cells pass POSITIONAL arguments to
//      `npx playwright test`, and Playwright matches each one as a REGULAR
//      EXPRESSION against the test file path — `tests/smoke` covers everything
//      whose path contains that substring. So coverage is a regex test, not a
//      glob match, which is both simpler and more faithful than globbing.
//   2. A cell may use bash extglob — `tests/x/!(a.spec.ts|b.spec.ts)` — which
//      the SHELL expands before Playwright ever sees it. Static analysis has to
//      expand it here, or an extglob cell reads as covering nothing.
//   3. Rerun filters are `file:line`, not bare files. Only failed-* workflows
//      carry those and we skip them, but the suffix is stripped anyway so a
//      hand-written `file:line` argument in a real cell still resolves.
import { readdirSync, readFileSync, existsSync } from 'node:fs';

const DOOMED = process.argv[2];
const WFDIR = process.argv[3] || '.github/workflows';
const SPECROOT = process.argv[4] || 'tests';

const isSpec = (n) => /\.spec\.(ts|js)$/.test(n);

function walk(d) {
  if (!existsSync(d)) return [];
  return readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(`${d}/${e.name}`) : (isSpec(e.name) ? [`${d}/${e.name}`] : []));
}

const specs = walk(SPECROOT);

// Positional arguments of the `npx playwright test` invocation. Everything that
// is a flag, a continuation, or part of the npx command itself is dropped.
function testArgs(src) {
  const args = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/npx playwright test/.test(lines[i])) continue;
    // Consume the backslash-continued invocation.
    let j = i;
    let block = '';
    do {
      block += lines[j].replace(/\\\s*$/, ' ');
      j++;
    } while (j < lines.length && /\\\s*$/.test(lines[j - 1]));
    const after = block.slice(block.indexOf('npx playwright test') + 'npx playwright test'.length);
    for (const tok of after.split(/\s+/)) {
      const t = tok.trim().replace(/^["']|["']$/g, '');
      if (!t || t.startsWith('-') || t === '|' || t.startsWith('$')) continue;
      args.push(t);
    }
    i = j - 1;
  }
  return args;
}

// `tests/x/!(a.spec.ts|b.spec.ts)` -> every spec directly in tests/x except
// those two. Mirrors what bash does with `shopt -s extglob`.
function expandExtglob(arg) {
  const m = /^(.*)\/!\(([^)]*)\)$/.exec(arg);
  if (!m) return null;
  const [, dir, excluded] = m;
  const skip = new Set(excluded.split('|').map((x) => x.trim()).filter(Boolean));
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.isDirectory() && isSpec(e.name) && !skip.has(e.name))
    .map((e) => `${dir}/${e.name}`);
}

const covered = new Set();
const rawArgs = [];
for (const f of readdirSync(WFDIR).filter((n) => n.endsWith('.yml'))) {
  // Skip the doomed cell, and skip every ephemeral failed-* rerun: those are
  // scoped to one past failure and are never coverage.
  if (f === `${DOOMED}-tests.yml` || f.startsWith('failed-')) continue;
  for (const arg of testArgs(readFileSync(`${WFDIR}/${f}`, 'utf-8'))) {
    rawArgs.push(arg);
    const expanded = expandExtglob(arg);
    if (expanded) {
      expanded.forEach((p) => covered.add(p));
      continue;
    }
    // Strip a :line suffix, then match as a regex against each spec path —
    // Playwright's own semantics for a positional filter.
    const pattern = arg.replace(/:\d+(?::\d+)?$/, '');
    let re;
    try {
      re = new RegExp(pattern);
    } catch {
      // An argument that is not a valid regex cannot be what Playwright used to
      // select anything, so treat it as a literal substring instead of throwing.
      re = { test: (p) => p.includes(pattern) };
    }
    specs.filter((p) => re.test(p)).forEach((p) => covered.add(p));
  }
}

const orphans = specs.filter((p) => !covered.has(p));

console.log(`remaining test arguments: ${rawArgs.length ? rawArgs.join(' | ') : '(none)'}`);
console.log(`specs on disk: ${specs.length}`);
console.log(orphans.length
  ? `ORPHANED — no remaining cell would run these:\n  ${orphans.join('\n  ')}`
  : 'ok: every spec is still covered by a remaining cell');
