import { test, expect } from '@playwright/test';

test('renders without runtime or console errors', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  // Stub backend API calls (no node running during frontend smoke test) and external assets
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('http://127.0.0.1:4173')) {
      return route.continue();
    }
    if (url.startsWith('http://localhost:7000/')) {
      if (url.endsWith('/balance/' ) || url.includes('/balance/')) {
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ balance: 0 }) });
      }
      if (url.endsWith('/info')) {
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ miningReward: 100000000, minTransactionFee: 1000 }) });
      }
      return route.fulfill({ contentType: 'application/json', body: '[]' });
    }
    return route.fulfill({ status: 204, body: '' });
  });

  await page.goto('/');
  await expect(page).toHaveTitle(/Antigravity Chain Explorer/i);
  const root = page.locator('#root');
  await expect(root).not.toBeEmpty();

  expect(pageErrors, `pageerror(s): ${pageErrors.join('; ')}`).toEqual([]);
  expect(consoleErrors, `console.error(s): ${consoleErrors.join('; ')}`).toEqual([]);
});
