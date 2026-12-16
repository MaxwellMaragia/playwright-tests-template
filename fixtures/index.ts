import { test as base } from '@playwright/test';
import tenants from '../tenants.json';
import type { TestOptions, TenantSlug } from './types';

export type { TestOptions, TenantSlug } from './types';

// `tenant` is a project-scoped option set by playwright.config.ts. The
// default only applies when a spec runs outside a project.
export const test = base.extend<TestOptions>({
  tenant: [Object.keys(tenants)[0] as TenantSlug, { option: true }],
});

export { expect } from '@playwright/test';
