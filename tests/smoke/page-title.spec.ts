import { test, expect } from '../../fixtures';

// Deliberately tenant-asymmetric: this exact title belongs to BrighterMonday,
// so smoke-bm passes and smoke-brk fails. That is intentional — the failing
// cell is what exercises the failed-rerun generation path end to end.
const EXPECTED_TITLE = 'Find the Right Job Vacancies in Kenya | BrighterMonday';

test('home page title matches the expected value', async ({ page, tenant, baseURL }) => {
  await page.goto('/');
  await expect(page, `tenant "${tenant}" (${baseURL})`).toHaveTitle(EXPECTED_TITLE);
});
