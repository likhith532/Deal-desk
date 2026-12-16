import { test, expect } from '@playwright/test';
import crypto from 'node:crypto';

// Regression tests for the dashboard "Accepted proposal value" figure.
//
// These drive the REAL dashboard calculation (client/src/main.jsx) end to end: every test
// registers its own throwaway user and creates its own proposals through the public API of the
// test server/database that playwright.config.js starts, then reads the figure the dashboard
// actually renders. Nothing here re-implements the revenue calculation, and no production data
// is read or written.

test.use({ locale: 'en-US' });

test.beforeAll(() => {
  const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
  if (/neon\.tech/i.test(url)) {
    throw new Error('Refusing to run accepted-revenue tests: the database URL looks like a hosted Neon (production) database.');
  }
});

const item = (quantity, unit_price, description = 'Services') => ({ description, quantity, unit_price });
const fixedFee = amount => [item(1, amount, 'Fixed fee')];
const headline = page => page.locator('.revenue-card .revenue-total strong');

async function registerUser(request, label) {
  const email = `${label}-${crypto.randomUUID()}@example.test`;
  const response = await request.post('/api/auth/register', {
    data: { name: label, email, password: 'accepted-revenue-password-123' }
  });
  expect(response.status(), 'register test user').toBe(201);
  const { token } = await response.json();
  return { token, headers: { Authorization: `Bearer ${token}` } };
}

async function createProposal(request, user, { title, currency = 'INR', lineItems }) {
  const response = await request.post('/api/proposals', {
    headers: user.headers,
    data: { title, client_name: 'Isolated Test Client', currency, line_items: lineItems }
  });
  expect(response.status(), `create proposal "${title}"`).toBe(201);
  return response.json();
}

async function publishProposal(request, user, proposal) {
  const response = await request.post(`/api/proposals/${proposal.id}/publish`, { headers: user.headers });
  expect(response.status(), `publish "${proposal.title}"`).toBe(200);
  return response.json();
}

async function unpublishProposal(request, user, proposal) {
  const response = await request.post(`/api/proposals/${proposal.id}/unpublish`, { headers: user.headers });
  expect(response.status(), `unpublish "${proposal.title}"`).toBe(200);
  return response.json();
}

// Create -> publish -> client accepts through the public response endpoint (the real acceptance path).
async function createAcceptedProposal(request, user, details) {
  const proposal = await createProposal(request, user, details);
  const published = await publishProposal(request, user, proposal);
  const response = await request.post(`/api/public/${published.slug}/respond`, {
    data: { action: 'accept', name: 'Isolated Test Client' }
  });
  expect(response.status(), `accept "${proposal.title}"`).toBe(200);
  return proposal;
}

async function listProposals(request, user) {
  const response = await request.get('/api/proposals', { headers: user.headers });
  expect(response.status(), 'list proposals').toBe(200);
  return response.json();
}

// Opens the dashboard as `user` and waits until the proposal list has loaded. While loading, the stat
// tiles show an em dash but the revenue figure already shows a zero amount, so a revenue assertion made
// before this wait could pass (or fail) against the placeholder instead of real data.
async function openDashboard(page, user, expectedProposalCount) {
  await page.addInitScript(token => localStorage.setItem('dealdesk_token', token), user.token);
  await page.goto('/');
  await expect(page.locator('.stat-purple strong')).toHaveText(String(expectedProposalCount));
  return headline(page);
}

test.describe('dashboard accepted revenue', () => {
  test('1. one accepted proposal of ₹40,000 produces ₹40,000 accepted revenue', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-single');
    await createAcceptedProposal(request, user, { title: 'Proposal A', lineItems: fixedFee(40000) });

    const figure = await openDashboard(page, user, 1);
    await expect(figure).toHaveText('₹40,000.00');
  });

  test('2. draft proposals are excluded (confirmed scenario: A accepted 40,000; B, C, D drafts)', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-scenario');
    await createAcceptedProposal(request, user, { title: 'Proposal A', lineItems: fixedFee(40000) });
    await createProposal(request, user, { title: 'Proposal B', lineItems: fixedFee(77500) });
    await createProposal(request, user, { title: 'Proposal C', lineItems: fixedFee(77500) });
    await createProposal(request, user, { title: 'Proposal D', lineItems: fixedFee(110000) });

    const figure = await openDashboard(page, user, 4);
    // The fixture is what we think it is: 1 accepted, 3 drafts.
    await expect(page.locator('.stat-green strong')).toHaveText('1');
    await expect(page.locator('.stat-orange strong')).toHaveText('3');
    await expect(figure).toHaveText('₹40,000.00');
  });

  test('extra: a user with only draft and published proposals has zero accepted revenue', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-no-accepted');
    await createProposal(request, user, { title: 'Draft only', lineItems: fixedFee(77500) });
    const toPublish = await createProposal(request, user, { title: 'Awaiting response', lineItems: fixedFee(110000) });
    await publishProposal(request, user, toPublish);

    const figure = await openDashboard(page, user, 2);
    await expect(page.locator('.stat-green strong')).toHaveText('0');
    await expect(figure).toHaveText('₹0.00');
  });

  test('3. published then unpublished proposals are excluded while their current status is draft', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-unpublished');
    await createAcceptedProposal(request, user, { title: 'Proposal A', lineItems: fixedFee(40000) });

    const wasPublished = await createProposal(request, user, { title: 'Published then unpublished', lineItems: fixedFee(77500) });
    await publishProposal(request, user, wasPublished);
    await unpublishProposal(request, user, wasPublished);

    const stillPublished = await createProposal(request, user, { title: 'Still published', lineItems: fixedFee(110000) });
    await publishProposal(request, user, stillPublished);

    // Fixture check: it really was published once, and its current status is draft.
    const rows = await listProposals(request, user);
    const reverted = rows.find(row => row.id === wasPublished.id);
    expect(reverted.status).toBe('draft');
    expect(reverted.published_at).not.toBeNull();

    const figure = await openDashboard(page, user, 3);
    await expect(figure).toHaveText('₹40,000.00');
  });

  test('4. multiple accepted proposals are summed correctly', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-multiple');
    await createAcceptedProposal(request, user, { title: 'Proposal A', lineItems: fixedFee(40000) });
    await createAcceptedProposal(request, user, { title: 'Proposal E', lineItems: fixedFee(25000) });
    await createAcceptedProposal(request, user, { title: 'Proposal F', lineItems: fixedFee(10000) });
    await createProposal(request, user, { title: 'Draft excluded', lineItems: fixedFee(110000) });

    const figure = await openDashboard(page, user, 4);
    await expect(page.locator('.stat-green strong')).toHaveText('3');
    await expect(figure).toHaveText('₹75,000.00');
  });

  test('5. proposal totals are not counted twice, including across dashboard refreshes', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-not-twice');
    await createAcceptedProposal(request, user, { title: 'Proposal A', lineItems: fixedFee(40000) });

    // The API returns the accepted proposal exactly once.
    const rows = await listProposals(request, user);
    expect(rows.filter(row => row.status === 'accepted')).toHaveLength(1);
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length);

    const figure = await openDashboard(page, user, 1);
    await expect(figure).toHaveText('₹40,000.00');

    // The dashboard re-polls every few seconds. Wait for a second poll to land and be painted, then
    // confirm the figure replaced, rather than accumulated onto, the earlier value.
    await page.waitForResponse(response => response.url().endsWith('/api/proposals') && response.request().method() === 'GET');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(figure).toHaveText('₹40,000.00');
  });

  test('6. line-item values are not added again to an already calculated proposal total', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-line-items');
    // 2 x 15,000 + 1 x 10,000 = 40,000. The API calculates this as the proposal total, and the dashboard
    // must use that total once instead of also adding the line items on top (which would give 80,000).
    await createAcceptedProposal(request, user, {
      title: 'Proposal A',
      lineItems: [item(2, 15000, 'Design'), item(1, 10000, 'Build')]
    });
    const [row] = await listProposals(request, user);
    expect(row.total).toBe(40000);
    expect(row.line_items).toHaveLength(2);

    const figure = await openDashboard(page, user, 1);
    await expect(figure).toHaveText('₹40,000.00');
  });

  test('7. payment and milestone records are not added to accepted proposal revenue', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-payments');
    const accepted = await createAcceptedProposal(request, user, { title: 'Proposal A', lineItems: fixedFee(40000) });
    const draft = await createProposal(request, user, { title: 'Proposal B', lineItems: fixedFee(77500) });

    for (const proposal of [accepted, draft]) {
      const amount = proposal.id === accepted.id ? 20000 : 77500;
      const milestoneResponse = await request.post(`/api/proposals/${proposal.id}/milestones`, {
        headers: user.headers,
        data: { title: 'Milestone', amount, currency: 'INR', due_date: '2026-12-31' }
      });
      expect(milestoneResponse.status(), 'create milestone').toBe(201);
      const milestone = await milestoneResponse.json();
      const paid = await request.put(`/api/milestones/${milestone.id}`, { headers: user.headers, data: { status: 'paid' } });
      expect(paid.status(), 'mark milestone paid').toBe(200);
      const paymentResponse = await request.post(`/api/proposals/${proposal.id}/payments`, {
        headers: user.headers,
        data: { amount, currency: 'INR', milestone_id: milestone.id, payment_method: 'Bank transfer', reference: 'TEST-REF' }
      });
      expect(paymentResponse.status(), 'record payment').toBe(201);
    }
    // Fixture check: payment records exist for both proposals.
    const paymentsResponse = await request.get('/api/payments', { headers: user.headers });
    expect(await paymentsResponse.json()).toHaveLength(2);

    const figure = await openDashboard(page, user, 2);
    await expect(figure).toHaveText('₹40,000.00');
  });

  test('8a. precondition for test 8: mixed-currency accepted proposals load as two accepted proposals', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-currency-setup');
    await createAcceptedProposal(request, user, { title: 'Accepted INR', currency: 'INR', lineItems: fixedFee(40000) });
    await createAcceptedProposal(request, user, { title: 'Accepted USD', currency: 'USD', lineItems: fixedFee(500) });

    const accepted = (await listProposals(request, user)).filter(row => row.status === 'accepted');
    expect(accepted.map(row => row.currency).sort()).toEqual(['INR', 'USD']);

    const figure = await openDashboard(page, user, 2);
    await expect(page.locator('.stat-green strong')).toHaveText('2');
    // Informational only: what the dashboard currently shows for this fixture.
    const shown = (await figure.textContent()).trim();
    test.info().annotations.push({ type: 'observed headline for ₹40,000 + $500', description: shown });
    console.log(`[8a] observed accepted-revenue headline for ₹40,000 + $500 accepted: ${shown}`);
  });

  test('8. different currencies are not incorrectly combined into one figure', async ({ page, request }) => {
    test.fail(true,
      'KNOWN DEFECT (confirmed by this test, not yet fixed): the dashboard adds accepted totals of different currencies ' +
      'into one number and labels it with the first accepted proposal\'s currency, so ₹40,000 + $500 is shown as 40,500 in one ' +
      'currency. How to present mixed currencies is a product decision, so the calculation was intentionally left unchanged. ' +
      'Remove this test.fail() once the dashboard handles mixed currencies; Playwright will then flag it.');

    const user = await registerUser(request, 'rev-currency');
    await createAcceptedProposal(request, user, { title: 'Accepted INR', currency: 'INR', lineItems: fixedFee(40000) });
    await createAcceptedProposal(request, user, { title: 'Accepted USD', currency: 'USD', lineItems: fixedFee(500) });

    await openDashboard(page, user, 2);
    await expect(page.locator('.stat-green strong')).toHaveText('2');
    const shown = (await headline(page).textContent()).trim();
    // ₹40,000 + $500 must never be presented as a combined 40,500 in either currency...
    expect(shown).not.toContain('40,500');
    // ...and, more generally, accepted proposals in two currencies must not collapse into one bare amount.
    expect(shown).not.toMatch(/^\D{1,3}[\d,]+(\.\d{1,2})?$/);
  });

  test('9. proposals belonging to another user are excluded', async ({ page, request }) => {
    const owner = await registerUser(request, 'rev-owner');
    const other = await registerUser(request, 'rev-other');
    await createAcceptedProposal(request, owner, { title: 'Owner accepted', lineItems: fixedFee(40000) });
    await createProposal(request, owner, { title: 'Owner draft', lineItems: fixedFee(77500) });
    await createAcceptedProposal(request, other, { title: 'Other accepted 1', lineItems: fixedFee(90000) });
    await createAcceptedProposal(request, other, { title: 'Other accepted 2', lineItems: fixedFee(10000) });

    // Fixture check: the other user's accepted proposals genuinely exist, so excluding them is meaningful.
    const otherAccepted = (await listProposals(request, other)).filter(row => row.status === 'accepted');
    expect(otherAccepted).toHaveLength(2);
    const ownerRows = await listProposals(request, owner);
    expect(ownerRows.map(row => row.title).sort()).toEqual(['Owner accepted', 'Owner draft']);

    const figure = await openDashboard(page, owner, 2);
    await expect(figure).toHaveText('₹40,000.00');
  });

  test('10. an empty proposal list returns zero', async ({ page, request }) => {
    const user = await registerUser(request, 'rev-empty');
    expect(await listProposals(request, user)).toEqual([]);

    const figure = await openDashboard(page, user, 0);
    await expect(figure).toHaveText('₹0.00');
  });
});
