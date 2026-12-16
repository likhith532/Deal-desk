import { test, expect } from '@playwright/test';
import crypto from 'node:crypto';

test('settings persist appearance and logout clears the session before redirecting', async ({ page }) => {
  const email = `settings-e2e-${crypto.randomUUID()}@example.test`;

  await page.goto('/register');
  await page.getByLabel('Your name').fill('Settings E2E Owner');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill('browser-test-password-123');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page).toHaveURL(/\/$/);

  const browserGreeting = await page.evaluate(() => {
    const hour = new Date().getHours();
    return hour >= 5 && hour < 12 ? 'Good Morning'
      : hour >= 12 && hour < 17 ? 'Good Afternoon'
      : hour >= 17 && hour < 21 ? 'Good Evening'
      : 'Good Night';
  });
  await expect(page.getByRole('heading', { name: new RegExp(browserGreeting) })).toBeVisible();

  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await expect(page.getByRole('main').getByText(email)).toBeVisible();
  const themeToggle = page.getByRole('checkbox', { name: 'Enable dark mode' });
  await themeToggle.check();
  await expect(page.locator('.app-shell')).toHaveClass(/theme-dark/);
  expect(await page.evaluate(() => localStorage.getItem('dealdesk_theme'))).toBe('dark');

  await page.getByRole('button', { name: 'Log out of DealDesk' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in to DealDesk' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('dealdesk_token'))).toBeNull();

  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill('browser-test-password-123');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: new RegExp(browserGreeting) })).toBeVisible();
  await expect(page.locator('.app-shell')).toHaveClass(/theme-dark/);
});
