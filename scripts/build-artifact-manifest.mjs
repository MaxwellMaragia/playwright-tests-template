#!/usr/bin/env node
// Builds the artifact manifest the TestLedger publisher uses to attach screenshots,
// videos and traces to the *individual test* that produced them. Without a
// manifest the publisher still uploads every artifact, but attaches them to the
// run as a whole — which is the difference between "this test failed, here is
// its screenshot" and "here are 40 pngs, good luck".
//
// Inputs (env):
//   JUNIT_PATH      default "junit.xml" — the MERGED document, i.e. exactly the
//                   one we hand the publisher. Keys must be derived from the
//                   same document the server parses or they will not match.
//   ARTIFACT_DIRS   comma-separated, default "cypress/screenshots,cypress/videos,
//                   test-results" — missing directories are skipped, not fatal.
//   MANIFEST_PATH   default "artifact-manifest.json"
//
// THE CONTRACT (from testledger, app/Support/Junit/ParsedCase::externalKey and
// ImportTestResults::storeAttachments):
//
//   external_test_key = ascii_strtolower(collapse_ws(trim(suitePath.'::'.name)))
//                       — the separator is '::' with NO surrounding spaces
//   suitePath         = names of ancestor <testsuite> elements joined by " / ",
//                       falling back to the <testcase classname> attribute
//
// The server looks up `$resultsByKey[$attachment->test]` — an exact string
// match. A near-miss is not a partial success: the attachment silently falls
// back to run-level. So we mirror that normalisation character for character,
// and log every artifact we could NOT place so a wrong guess is visible in the
// run log instead of quietly degrading.

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, basename, extname } from 'node:path';

const JUNIT_PATH = process.env.JUNIT_PATH || 'junit.xml';
const MANIFEST_PATH = process.env.MANIFEST_PATH || 'artifact-manifest.json';
const ARTIFACT_DIRS = (process.env.ARTIFACT_DIRS || 'cypress/screenshots,cypress/videos,test-results')
  .split(',')
  .map((d) => d.trim())
  .filter(Boolean);

// ---------------------------------------------------------------- JUnit parse
//
// A dependency-free scan. fast-xml-parser is present in node_modules but only
// transitively (via junit-report-merger), and this repo pins npm 10.9.8 — a
// lockfile regeneration to promote it to a direct dependency is a bigger risk
// than 40 lines of tag scanning. JUnit is a flat, attribute-only format; we
// need nothing a real DOM would give us.
function parseJunitCases(xml) {
  const cases = [];
  const suiteStack = [];
  const tagRe = /<(\/?)(testsuite|testcase)\b([^>]*?)(\/?)>/g;
  let m;
  while ((m = tagRe.exec(xml)) !== null) {
    const [, closing, tag, attrs, selfClosing] = m;
    if (tag === 'testsuite') {
      if (closing) suiteStack.pop();
      else if (!selfClosing) suiteStack.push(attr(attrs, 'name'));
      continue;
    }
    if (closing) continue;
    const name = attr(attrs, 'name');
    const classname = attr(attrs, 'classname');
    const named = suiteStack.filter((s) => s !== '');
    const suitePath = named.length > 0 ? named.join(' / ') : classname;
    cases.push({ name, classname, suitePath, key: externalKey(suitePath, name) });
  }
  return cases;
}

function attr(attrs, wanted) {
  const m = new RegExp(`\\b${wanted}\\s*=\\s*"([^"]*)"`).exec(attrs);
  return m ? decodeEntities(m[1]).trim() : '';
}

function decodeEntities(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

// Character-for-character mirror of ParsedCase::externalKey().
//
// asciiLower, NOT toLowerCase(): PHP's strtolower() is byte-wise and leaves
// non-ASCII alone, so it turns "ÉCHEC Test" into "Échec test" while JS would
// produce "échec test". Every test whose title carries an uppercase accented
// character would then miss its key by one byte and lose its screenshot to the
// run. Mirror the server's quirk rather than the "correct" behaviour.
function asciiLower(s) {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function externalKey(suitePath, name) {
  const parts = [suitePath, name].filter((p) => p !== '');
  return asciiLower(parts.join('::').trim().replace(/\s+/g, ' '));
}

// ------------------------------------------------------------ artifact lookup
// Dotfiles are runner bookkeeping, not test evidence: Playwright writes
// test-results/.last-run.json (which powers --last-failed) on every run,
// green ones included, and macOS sprinkles .DS_Store. Left in, they upload as
// run-level attachments and accumulate one per run forever.
//
// NOTE this only stops them being LISTED in the manifest. The publisher walks
// artifacts-path itself and uploads whatever it finds, so the workflow must
// also remove them from disk before publishing — see the "Drop runner
// bookkeeping" step. Both halves are needed; neither is sufficient.
function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const KIND_BY_EXT = {
  '.png': 'screenshot', '.jpg': 'screenshot', '.jpeg': 'screenshot', '.gif': 'screenshot',
  '.webm': 'video', '.mp4': 'video',
  '.zip': 'trace',
  '.txt': 'log', '.log': 'log',
};

// Both runners encode the test's title into the artifact path, but differently:
//   Cypress    cypress/screenshots/<spec>/<title path -- joined> (failed).png
//   Playwright test-results/<file>-<title-slug>-<project>/test-failed-1.png
// Normalising both to a bag of words lets one matcher serve both, and lets a
// title survive the separator mangling each tool applies.
function normalizeWords(s) {
  return s
    .toLowerCase()
    .replace(/\.(png|jpe?g|gif|webm|mp4|zip|txt|log)$/i, '')
    .replace(/\(failed\)|\(attempt \d+\)|test-failed-\d+|retry\d+/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

// Score = share of the TEST's words present in the artifact path. Anchoring on
// the test (not the path) matters: paths carry extra noise (spec file, project
// name, retry suffix) that would otherwise dilute a correct match.
//
// Takes the path's words as a prepared Set: this runs once per (file × test),
// so building the Set here would rebuild it for every test on every file.
function score(testWords, pathBag) {
  if (testWords.length === 0) return 0;
  let hit = 0;
  for (const w of testWords) if (pathBag.has(w)) hit += 1;
  return hit / testWords.length;
}

const MIN_SCORE = 0.8;   // below this we decline to guess and let it attach to the run

function main() {
  if (!existsSync(JUNIT_PATH)) {
    console.log(`No ${JUNIT_PATH} — writing an empty manifest.`);
    writeFileSync(MANIFEST_PATH, '[]\n');
    return;
  }

  const cases = parseJunitCases(readFileSync(JUNIT_PATH, 'utf-8'));
  const testIndex = cases.map((c) => ({
    key: c.key,
    // Match on the test TITLE alone, de-duplicated. Not the suite path, and not
    // the classname: mocha-junit-reporter puts the full title in `name` and the
    // bare title in `classname`, Playwright does the reverse and puts the spec
    // FILE in `classname`. Folding the classname in therefore adds words the
    // artifact path cannot contain (".spec", ".ts") and drags a correct match
    // below the threshold. `name` carries the title under both conventions.
    words: [...new Set(normalizeWords(c.name !== '' ? c.name : c.classname))],
  }));

  const files = [];
  for (const dir of ARTIFACT_DIRS) {
    if (!existsSync(dir)) continue;
    for (const f of walk(dir)) files.push(f);
  }

  const manifest = [];
  const unmatched = [];
  for (const file of files) {
    const rel = relative(process.cwd(), file);
    const pathBag = new Set(normalizeWords(rel.replace(/[\\/]/g, ' ')));
    // Ratio alone cannot separate a test whose title is a word-subset of a
    // sibling's ("Post a Standard Job WF" vs "Post a Standard Job without
    // credit WF"): the sibling's artifact path contains BOTH word sets, so both
    // score a perfect 1.0 — and document order used to break the tie, handing
    // the evidence to the WRONG test, deterministically (caught live:
    // jobs-tatc run 1465). On a ratio tie the test matching MORE words is the
    // more specific title and wins; a tie on both ratio and word count is
    // genuinely ambiguous, and run-level beats a guess.
    let best = null;
    let bestScore = 0;
    let bestHits = 0;
    let ambiguous = false;
    for (const t of testIndex) {
      const s = score(t.words, pathBag);
      if (s === 0) continue;
      const hits = Math.round(s * t.words.length);
      if (s > bestScore || (s === bestScore && hits > bestHits)) {
        bestScore = s;
        bestHits = hits;
        best = t;
        ambiguous = false;
      } else if (s === bestScore && hits === bestHits && best !== null && t.key !== best.key) {
        ambiguous = true;
      }
    }
    const kind = KIND_BY_EXT[extname(rel).toLowerCase()] || 'generic';
    if (best && !ambiguous && bestScore >= MIN_SCORE) {
      manifest.push({ file: rel, test: best.key, kind, name: basename(rel) });
    } else {
      unmatched.push(rel);
      // Deliberately omitted from the manifest rather than guessed at: the
      // publisher still uploads it, attached to the run.
    }
  }

  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`JUnit cases: ${cases.length}`);
  console.log(`Artifacts found: ${files.length} in [${ARTIFACT_DIRS.join(', ')}]`);
  console.log(`Attached to a specific test: ${manifest.length}`);
  for (const e of manifest) console.log(`  ${e.file}  →  ${e.test}`);
  if (unmatched.length > 0) {
    console.log(`Attached to the run instead (no confident test match): ${unmatched.length}`);
    for (const u of unmatched) console.log(`  ${u}`);
    console.log('If these should have matched, compare the filename against the JUnit case names above.');
  }
}

main();
