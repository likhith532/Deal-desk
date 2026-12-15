import { test, expect } from '@playwright/test';
import crypto from 'node:crypto';

test('CRM, proposal approval, milestones, payments and client revision requests work together', async ({ page }) => {
  const suffix=crypto.randomUUID();
  await page.goto('/register');
  await page.getByLabel('Your name').fill('Roadmap E2E Owner');
  await page.getByLabel('Email address').fill('roadmap-e2e-'+suffix+'@example.test');
  await page.getByLabel('Password').fill('browser-test-password-123');
  await page.getByRole('button',{name:/create account/i}).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/proposals/new');
  await page.getByLabel('Proposal title').fill('Roadmap E2E Proposal');
  await page.getByLabel('Client name').fill('Roadmap E2E Client');
  await page.getByLabel('Client email').fill('client-'+suffix+'@example.test');
  await page.getByLabel('Short summary').fill('A proposal used to verify the additive roadmap modules.');
  await page.getByLabel('Line item description').fill('Design services');
  await page.getByLabel('Unit price').fill('1000');
  const createProposalResponsePromise=page.waitForResponse(response =>
    response.url().endsWith('/api/proposals') && response.request().method()==='POST'
  );
  await page.getByRole('button',{name:'Save changes'}).click();
  const createProposalResponse=await createProposalResponsePromise;
  expect(createProposalResponse.ok()).toBeTruthy();
  const createdProposal=await createProposalResponse.json();
  const proposalId=createdProposal.id;
  expect(proposalId).toBeTruthy();
  await expect(page).toHaveURL(/\/proposals\/[0-9a-f-]+$/);
  const proposalUrl=page.url();

  await page.getByLabel('Proposal title').fill('Roadmap E2E Proposal Revised');
  await page.getByRole('button',{name:'Save changes'}).click();
  await page.reload();

  await page.getByLabel('Approver name').fill('Roadmap Manager');
  await page.getByLabel('Approver email').fill('manager-'+suffix+'@example.test');
  await page.getByRole('button',{name:/request approval and copy link/i}).click();
  const approvalLink=page.getByRole('link',{name:'Open review link'});
  await expect(approvalLink).toBeVisible();
  const approvalUrl=await approvalLink.getAttribute('href');
  await page.goto(approvalUrl);
  await page.getByRole('button',{name:'Approve'}).click();
  await expect(page.getByText(/approval is recorded/i)).toBeVisible();

  await page.goto(proposalUrl);
  await page.getByRole('button',{name:/publish proposal/i}).click();
  await expect(page.locator('.published-banner')).toBeVisible();
  const publicUrl=await page.locator('.published-link code').innerText();
  await page.goto(publicUrl);
  const revision=page.locator('.roadmap-revision-form');
  await revision.getByLabel('Your name').fill('Roadmap Client Reviewer');
  await revision.getByLabel('Email').fill('reviewer-'+suffix+'@example.test');
  await revision.getByLabel('What would you like changed?').fill('Please extend the delivery timeline.');
  await revision.getByRole('button',{name:'Send revision request'}).click();
  await expect(revision.getByText(/revision request has been sent/i)).toBeVisible();

  await page.goto('/clients');
  const clientRow=page.getByRole('button',{name:/Roadmap E2E Client/});
  await expect(clientRow).toBeVisible();
  await clientRow.click();
  await page.getByLabel('Add note').fill('Follow up next week.');
  await page.getByRole('button',{name:'Save note'}).click();
  await expect(page.getByText('Follow up next week.')).toBeVisible();

  await page.goto('/payments');
  const milestoneProposal=page.getByLabel('Proposal').first();
  await expect(milestoneProposal.locator('option').filter({has:page.locator('option')}).first()).toHaveCount(1);
  await expect(milestoneProposal.locator(`option[value="${proposalId}"]`)).toHaveCount(1);
  await milestoneProposal.selectOption(proposalId);
  await page.getByLabel('Milestone').fill('Final delivery');
  await page.getByLabel('Amount').first().fill('500');
  await page.getByRole('button',{name:'Save milestone'}).click();
  await expect(page.getByText('Final delivery')).toBeVisible();
  await page.getByLabel('Proposal').nth(1).selectOption(proposalId);
  await page.getByLabel('Amount').nth(1).fill('250');
  await page.getByLabel('Method').fill('Bank transfer');
  await page.getByRole('button',{name:'Record payment'}).click();
  await expect(page.getByText('Bank transfer')).toBeVisible();
});
