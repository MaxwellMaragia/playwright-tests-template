import { test, expect } from '../../fixtures';

// Deliberately tenant-asymmetric: this exact title belongs to example.com
// (tenant bm), so smoke-bm passes and smoke-brk (httpbin.org) fails. That is intentional — the failing
// cell is what exercises the failed-rerun generation path end to end.
const EXPECTED_TITLE = 'Example Domain';

test('home page title matches the expected value', async ({ page, tenant, baseURL }) => {
  await page.goto('/');
  await expect(page, `tenant "${tenant}" (${baseURL})`).toHaveTitle(EXPECTED_TITLE);
});
