import { test, expect } from '@playwright/test';
import crypto from 'node:crypto';

const PASSWORD = 'browser-test-password-123';

test('settings persist appearance and logout clears the session before redirecting', async ({ page }) => {
  const email = `settings-e2e-${crypto.randomUUID()}@example.test`;
  let browserGreeting;

  await test.step('register a new account and land on the dashboard', async () => {
    await page.goto('/register');
    await page.getByLabel('Your name').fill('Settings E2E Owner');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: /create account/i }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  await test.step('dashboard greeting matches the browser local time', async () => {
    browserGreeting = await page.evaluate(() => {
      const hour = new Date().getHours();
      return hour >= 5 && hour < 12 ? 'Good Morning'
        : hour >= 12 && hour < 17 ? 'Good Afternoon'
        : hour >= 17 && hour < 21 ? 'Good Evening'
        : 'Good Night';
    });
    await expect(page.getByRole('heading', { name: new RegExp(browserGreeting) })).toBeVisible();
  });

  await test.step('open Settings and see the signed-in account email', async () => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('main').getByText(email)).toBeVisible();
  });

  await test.step('turn on dark mode and persist the preference', async () => {
    const themeToggle = page.getByRole('checkbox', { name: 'Enable dark mode' });
    await themeToggle.check();
    await expect(themeToggle).toBeChecked();
    await expect(page.locator('.app-shell')).toHaveClass(/theme-dark/);
    expect(await page.evaluate(() => localStorage.getItem('dealdesk_theme'))).toBe('dark');
  });

  await test.step('dark mode survives a page reload', async () => {
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Enable dark mode' })).toBeChecked();
    await expect(page.locator('.app-shell')).toHaveClass(/theme-dark/);
  });

  await test.step('log out, redirect to /login and clear the auth token', async () => {
    await page.getByRole('button', { name: 'Log out of DealDesk' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in to DealDesk' })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('dealdesk_token'))).toBeNull();
  });

  await test.step('the old session is really gone: a protected route redirects to /login', async () => {
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in to DealDesk' })).toBeVisible();
  });

  await test.step('log in again with the same credentials', async () => {
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(await page.evaluate(() => localStorage.getItem('dealdesk_token'))).toBeTruthy();
    await expect(page.getByRole('heading', { name: new RegExp(browserGreeting) })).toBeVisible();
  });

  await test.step('dark mode preference persisted across logout and login', async () => {
    await expect(page.locator('.app-shell')).toHaveClass(/theme-dark/);
    expect(await page.evaluate(() => localStorage.getItem('dealdesk_theme'))).toBe('dark');
  });
});
