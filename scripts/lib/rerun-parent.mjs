// Parent-name allowlist for generate-failed-rerun.mjs.
//
// The parent workflow name flows into a filename and into git commit
// arguments, so the generator only accepts names of one exact shape:
//
//   <suite>[-<viewport>]-<tenant>-tests
//
// The suite and viewport half is fixed here. The tenant half is built from
// tenants.json at run time, so adding or renaming a tenant is a tenants.json
// edit — nobody hand-edits a regex. Every tenants.json key must be a lowercase
// slug (a-z, 0-9, single hyphens): that is what makes it safe to put in the
// regex unescaped, and a key that is not one is an error, not a skip.
// A key may also not start with a viewport name (`mobile-bm`): with the
// viewport segment optional, `smoke-mobile-bm-tests` would then match both
// suite `smoke` + tenant `mobile-bm` and suite `smoke-mobile` + tenant `bm`,
// and the rerun could run against the wrong tenant.
//
// Shape rules, each load-bearing:
// - `(?!failed-)`: `failed-bm-tests` parses as suite="failed" + tenant="bm",
//   which is structurally legal. Only the lookahead stops the listener
//   generating a rerun of its own output.
// - The viewport group is optional only so the two reference cells that
//   predate the convention (smoke-bm, smoke-brk) keep generating reruns.
// - `ipad-landscape` precedes `ipad`. This regex backtracks and would recover,
//   but every other matcher on these names is first-match-wins, so one order
//   is kept everywhere.
// - Group 1 is <suite>[-<viewport>] and group 2 the bare tenant; the rerun
//   template relies on that split for its Slack cell name.
// - Anchored at both ends.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VIEWPORT_PREFIX = /^(?:desktop|wide|ipad|mobile)(?:-|$)/;

function checkSlug(slug, source) {
  if (!SLUG.test(slug)) {
    throw new Error(`${source} "${slug}" is not a lowercase slug (a-z, 0-9, single hyphens)`);
  }
  if (VIEWPORT_PREFIX.test(slug)) {
    throw new Error(`${source} "${slug}" starts with a viewport name, which makes cell names ambiguous`);
  }
}

export function loadTenantSlugs(dir = process.cwd()) {
  const tenants = JSON.parse(readFileSync(join(dir, 'tenants.json'), 'utf-8'));
  const slugs = Object.keys(tenants);
  if (slugs.length === 0) throw new Error('tenants.json has no tenants');
  for (const slug of slugs) checkSlug(slug, 'tenants.json key');
  return slugs;
}

export function parentRegex(slugs) {
  // An empty list would build an empty alternation, which matches an empty
  // tenant (`smoke--tests`). Refuse it rather than widen the allowlist.
  if (slugs.length === 0) throw new Error('no tenants to build the allowlist from');
  for (const slug of slugs) checkSlug(slug, 'tenant');
  // Longest first, so no tenant can be shadowed by a shorter one it starts with.
  const tenants = [...slugs].sort((a, b) => b.length - a.length || a.localeCompare(b)).join('|');
  return new RegExp(
    `^(?!failed-)([a-z0-9]+(?:-(?:ipad-landscape|ipad|desktop|wide|mobile))?)-(${tenants})-tests$`,
  );
}
