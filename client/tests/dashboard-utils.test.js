import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDuplicatePayload, filterAndSortProposals, getTimeGreeting, proposalsToCsv } from '../src/dashboard-utils.js';

const proposals = [
  { id: '1', title: 'Website redesign', client_name: 'Acme Co', client_email: 'hello@acme.test', status: 'draft', total: 4500, currency: 'USD', view_count: 0, updated_at: '2026-12-13T10:00:00Z', line_items: [{ description: 'Design', quantity: 2, unit_price: 100 }] },
  { id: '2', title: 'Mobile app', client_name: 'North, Inc.', client_email: 'team@north.test', status: 'published', total: 8200, currency: 'USD', view_count: 14, updated_at: '2026-12-14T10:00:00Z', summary: 'Build an app', sections: [{ heading: 'Plan', body: 'Research' }], terms: 'Net 15' },
  { id: '3', title: 'Brand refresh', client_name: 'Acme Co', status: 'accepted', total: 1200, currency: 'INR', view_count: 3, updated_at: '2026-12-12T10:00:00Z' }
];

test('filters proposals by title, client and email without mutating the source list', () => {
  const result = filterAndSortProposals(proposals, { query: 'ACME' });
  assert.deepEqual(result.map(p => p.id), ['1', '3']);
  assert.equal(proposals.length, 3);
  assert.deepEqual(filterAndSortProposals(proposals, { query: 'team@north.test' }).map(p => p.id), ['2']);
});

test('filters by status and returns only matching proposals', () => {
  assert.deepEqual(filterAndSortProposals(proposals, { status: 'published' }).map(p => p.id), ['2']);
});

test('sorts by newest, total and views', () => {
  assert.deepEqual(filterAndSortProposals(proposals, { sort: 'updated' }).map(p => p.id), ['2', '1', '3']);
  assert.deepEqual(filterAndSortProposals(proposals, { sort: 'total' }).map(p => p.id), ['2', '1', '3']);
  assert.deepEqual(filterAndSortProposals(proposals, { sort: 'views' }).map(p => p.id), ['2', '3', '1']);
});

test('sorts titles alphabetically', () => {
  assert.deepEqual(filterAndSortProposals(proposals, { sort: 'title' }).map(p => p.title), ['Brand refresh', 'Mobile app', 'Website redesign']);
});

test('exports CSV with headers and safely escapes commas and quotes', () => {
  const csv = proposalsToCsv([proposals[1]]);
  assert.match(csv, /^Proposal,Client,Email,Status,Total,Currency,Views,Updated/);
  assert.match(csv, /"North, Inc\."/);
});

test('duplicates all editable proposal content into a fresh draft payload', () => {
  const copy = buildDuplicatePayload(proposals[1]);
  assert.equal(copy.title, 'Mobile app (Copy)');
  assert.equal(copy.client_name, 'North, Inc.');
  assert.deepEqual(copy.sections, [{ heading: 'Plan', body: 'Research' }]);
  assert.deepEqual(copy.line_items, []);
  assert.equal(copy.terms, 'Net 15');
  assert.equal('status' in copy, false);
});


test('selects the correct greeting at every local-time boundary', () => {
  const at = (hour, minute = 0) => new Date(2026, 11, 16, hour, minute);
  assert.equal(getTimeGreeting(at(4, 59)), 'Good Night');
  assert.equal(getTimeGreeting(at(5)), 'Good Morning');
  assert.equal(getTimeGreeting(at(11, 59)), 'Good Morning');
  assert.equal(getTimeGreeting(at(12)), 'Good Afternoon');
  assert.equal(getTimeGreeting(at(16, 59)), 'Good Afternoon');
  assert.equal(getTimeGreeting(at(17)), 'Good Evening');
  assert.equal(getTimeGreeting(at(20, 59)), 'Good Evening');
  assert.equal(getTimeGreeting(at(21)), 'Good Night');
  assert.equal(getTimeGreeting(at(23, 59)), 'Good Night');
  assert.equal(getTimeGreeting(at(0)), 'Good Night');
});
