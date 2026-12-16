import { defineConfig, devices } from '@playwright/test';
import type { TestOptions, TenantSlug } from './fixtures';
import tenants from './tenants.json';

// tenants.json is the single source of truth for the tenant list and default
// base URLs. Adding/removing a tenant: edit tenants.json — the projects array,
// the TenantSlug union (in fixtures/types.ts), and the watcher matrix all
// derive from it.
const TENANT_SLUGS = Object.keys(tenants) as TenantSlug[];

// Viewport comes from VIEWPORT so a cell, a rerun and an on-demand run all
// select it the same way, matching the Cypress repo (where the env var is the
// ONLY reliable route, because e2e-block config beats --config).
//
// desktop 1366x768 and mobile 414x896 are migration fidelity, not taste:
// 1366x768 is what the TestLedger desktop plans actually ran with, and 414x896 is
// the portrait viewport of the mobile plans (per plans.json). Those two must
// never drift. Desktop Chrome's own default is 1280x720, which matches
// neither, so it is overridden below. The rest were added later for suites
// with no TestLedger ancestor.
//
// `mobile` here is Playwright's isMobile + hasTouch pair, NOT the viewport
// name: it is true for the tablet shapes as well as the phone, because real
// iPadOS Safari honours the meta viewport tag and is a touch device. This half
// of the config has no Cypress counterpart — Cypress emulates neither — so it
// is the one place the two repos deliberately differ in what a viewport means.
//
// Deliberately NOT a device descriptor: devices['iPhone 11'] is 414x715 (not
// the plan's 896) AND carries defaultBrowserType 'webkit', which CI never
// installs — the cells run `playwright install chromium` only, so every
// mobile run would fail on a missing browser. Chromium plus an explicit
// viewport keeps the shape exact and the browser one we actually have.
//
// KNOWN LIMIT: mobile mode changes viewport, touch and Chromium's mobile
// emulation, but NOT the user agent — it stays Desktop Chrome's. A site that
// sniffs the UA server-side will serve desktop markup to a 414x896 window.
// That is deliberate for now, for two reasons: the TestLedger plans being migrated
// ran under Cypress, which has no UA emulation at all, so viewport-only is
// what those plans actually exercised; and the Cypress repo cannot match a UA
// override, so adding one here would make the two suites disagree about what
// "mobile" means. If a tenant turns out to serve different markup by UA, set
// `userAgent` (and probably deviceScaleFactor) here and mirror the decision in
// CLAUDE.md — it is a fidelity change worth making deliberately, not a
// default worth drifting into.
// Each key is also the viewport segment of a cell name,
// <suite>-<viewport>-<tenant> — so `ipad-landscape` is a legal segment, and
// anything matching on these names must try it BEFORE `ipad`, or it matches the
// prefix and strands `-landscape`.
const VIEWPORTS = {
  desktop: { width: 1366, height: 768, mobile: false },
  wide: { width: 1920, height: 1080, mobile: false },
  ipad: { width: 768, height: 1024, mobile: true },
  'ipad-landscape': { width: 1024, height: 768, mobile: true },
  mobile: { width: 414, height: 896, mobile: true },
} as const;

type ViewportName = keyof typeof VIEWPORTS;

// Unset falls back to desktop so a bare `playwright test` works locally. CI must
// never lean on that default: workflow-invariants.test.mjs fails any
// suite-running workflow that omits VIEWPORT.
//
// An UNKNOWN value throws rather than falling back, which the boolean this
// replaced could not do: MOBILE_VIEWPORT="yes" or "True" was !== 'true' and so
// ran desktop in silence, turning a one-character typo into a full green run at
// the wrong viewport.
const VIEWPORT_NAME = (process.env.VIEWPORT || 'desktop') as ViewportName;
if (!Object.prototype.hasOwnProperty.call(VIEWPORTS, VIEWPORT_NAME)) {
  throw new Error(
    `Unknown VIEWPORT "${VIEWPORT_NAME}". Valid values: ${Object.keys(VIEWPORTS).join(', ')}`,
  );
}
const SHAPE = VIEWPORTS[VIEWPORT_NAME];
const VIEWPORT = { width: SHAPE.width, height: SHAPE.height };
const MOBILE = SHAPE.mobile;

export default defineConfig<TestOptions>({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // One retry differentiates flake from a real bug; more just burns CI time.
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [['html', { open: 'never' }], ['list']],
  use: {
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: TENANT_SLUGS.map((slug) => ({
    name: slug,
    use: {
      ...devices['Desktop Chrome'],
      // Spread first, override after: the descriptor carries its own 1280x720.
      viewport: VIEWPORT,
      isMobile: MOBILE,
      hasTouch: MOBILE,
      // `||` not `??`: an unset repo variable arrives as an EMPTY STRING, which
      // `??` would happily accept, leaving baseURL blank. Matches the truthy
      // check in scripts/post-cell-summary.mjs so both agree on the URL.
      // '-' maps to '_': GitHub variable names cannot contain hyphens.
      baseURL: process.env[`${slug.toUpperCase().replace(/-/g, '_')}_BASE_URL`] || tenants[slug],
      tenant: slug,
    },
  })),
});
