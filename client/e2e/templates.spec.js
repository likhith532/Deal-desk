import { test, expect } from '@playwright/test';
import crypto from 'node:crypto';

test('a saved proposal template prefills every proposal field and leaves client details blank', async ({ page }) => {
  const suffix = crypto.randomUUID();
  const email = `template-e2e-${suffix}@example.test`;

  await page.goto('/register');
  await page.getByLabel('Your name').fill('Template E2E Owner');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill('browser-test-password-123');
  await page.getByRole('button', { name: /create account/i }).click();

  await expect(page).toHaveURL(/\/$/);
  await page.goto('/templates');
  await expect(page.getByRole('heading', { name: 'Proposal templates' })).toBeVisible();

  await page.getByLabel('Template name').fill('E2E Verification Template');
  await page.getByPlaceholder('When should this template be used?').fill('Browser test only');
  await page.getByLabel('Default proposal title').fill('E2E Website Redesign');
  await page.getByLabel('Summary').fill('Improve accessibility and usability');
  await page.getByPlaceholder('Section heading').fill('Discovery');
  await page.getByPlaceholder('Describe the work and deliverables').fill('Research and planning');
  await page.getByLabel('Price item description').fill('UI/UX Design');
  await page.getByLabel('Quantity').fill('2');
  await page.getByLabel('Unit price').fill('15000');
  await page.getByLabel('Currency').selectOption('INR');
  await page.getByLabel('Terms and conditions').fill('50% advance, 50% on completion');
  await page.getByRole('button', { name: 'Save template' }).click();

  const templateCard = page.locator('.template-card').filter({ hasText: 'E2E Verification Template' });
  await expect(templateCard).toBeVisible();
  await expect(templateCard).toContainText('1 scope sections');
  await expect(templateCard).toContainText('1 price items');
  await templateCard.getByRole('link', { name: /use template/i }).click();

  await expect(page.getByRole('heading', { name: 'Create a proposal' })).toBeVisible();
  await expect(page.getByLabel('Proposal title')).toHaveValue('E2E Website Redesign');
  await expect(page.getByLabel('Client name')).toHaveValue('');
  await expect(page.getByLabel('Client email')).toHaveValue('');
  await expect(page.getByLabel('Short summary')).toHaveValue('Improve accessibility and usability');
  await expect(page.getByPlaceholder('Section heading')).toHaveValue('Discovery');
  await expect(page.getByPlaceholder('Describe the work, process or deliverable…')).toHaveValue('Research and planning');
  await expect(page.getByLabel('Line item description')).toHaveValue('UI/UX Design');
  await expect(page.getByLabel('Quantity')).toHaveValue('2');
  await expect(page.getByLabel('Unit price')).toHaveValue('15000');
  await expect(page.getByLabel('Currency')).toHaveValue('INR');
  await expect(page.getByLabel('Terms and conditions')).toHaveValue('50% advance, 50% on completion');

  // Applying a template only opens a draft editor; it must never publish automatically.
  await expect(page.getByText('Loaded template: E2E Verification Template')).toBeVisible();
  await expect(page.locator('.published-banner')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /publish proposal/i })).toBeVisible();
});
