import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

const databaseUrl = process.env.TEST_DATABASE_URL;
test('DealDesk MCP-to-dashboard workflow persists securely in isolated PostgreSQL', { skip: !databaseUrl }, async t => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = databaseUrl;
  process.env.JWT_SECRET = 'integration-test-secret-at-least-32-characters-long';
  process.env.BASE_URL = 'http://127.0.0.1';
  process.env.SEED_DEMO = 'false';

  const [{ app }, db] = await Promise.all([
    import('../src/index.js'),
    import('../src/db.js')
  ]);
  const { initDb, pool, query } = db;
  await initDb();

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const createdEmails = [];
  let triggerInstalled = false;

  async function api(path, { token, ...options } = {}) {
    const response = await fetch(origin + path, {
      ...options,
      cache: 'no-store',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers
      }
    });
    const data = response.status === 204 ? null : await response.json().catch(() => null);
    return { response, data };
  }

  async function register(label) {
    const email = `${label}-${crypto.randomUUID()}@example.test`;
    createdEmails.push(email);
    const { response, data } = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name: label, email, password: 'integration-password-123' })
    });
    assert.equal(response.status, 201);
    return { token: data.token, user: data.user, email };
  }

  async function mcp(token, body) {
    const response = await fetch(origin + '/mcp/' + token, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify(body)
    });
    const payload = await response.json().catch(() => ({}));
    return { response, payload };
  }

  async function callTool(token, id, name, args) {
    const { response, payload } = await mcp(token, {
      jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args }
    });
    assert.equal(response.status, 200, JSON.stringify(payload));
    const textBlock = payload.result?.content?.find(item => item.type === 'text');
    assert.ok(textBlock, JSON.stringify(payload));
    return JSON.parse(textBlock.text);
  }

  try {
    const owner = await register('Owner');
    const other = await register('Other');

    const invalidLogin = await api('/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email: owner.email, password: 'incorrect-password' })
    });
    assert.equal(invalidLogin.response.status, 401, 'invalid credentials are rejected');
    const invalidJwt = await api('/api/proposals', { token: 'not-a-valid-jwt' });
    assert.equal(invalidJwt.response.status, 401, 'invalid JWTs are rejected');
    const expiredJwt = jwt.sign({ sub: owner.user.id }, process.env.JWT_SECRET, { expiresIn: -1 });
    const expiredSession = await api('/api/proposals', { token: expiredJwt });
    assert.equal(expiredSession.response.status, 401, 'expired JWTs are rejected');
    const invalidMcp = await mcp('not-a-real-mcp-token', {
      jsonrpc: '2.0', id: 99, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'Invalid token test', version: '1.0.0' } }
    });
    assert.equal(invalidMcp.response.status, 401, 'invalid MCP tokens are rejected');

    const unauthenticated = await api('/api/proposals');
    assert.equal(unauthenticated.response.status, 401, 'workspace APIs require authentication');

    const initialize = await mcp(owner.user.id ? (await query('SELECT mcp_token FROM users WHERE id=$1', [owner.user.id])).rows[0].mcp_token : '', {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'DealDesk integration test', version: '1.0.0' } }
    });
    assert.equal(initialize.response.status, 200, JSON.stringify(initialize.payload));

    const ownerToken = (await query('SELECT mcp_token FROM users WHERE id=$1', [owner.user.id])).rows[0].mcp_token;
    const otherMcpToken = (await query('SELECT mcp_token FROM users WHERE id=$1', [other.user.id])).rows[0].mcp_token;
    const proposalInput = {
      title: 'Integration Website Redesign',
      client_name: 'Northstar Studio',
      client_email: 'hello@northstar.example',
      summary: 'Improve usability, visual consistency and conversion.',
      sections: [
        { heading: 'Discovery and Planning', body: 'Stakeholder interviews, analytics review and project plan.' },
        { heading: 'UI/UX Design', body: 'Wireframes, prototypes and responsive design system.' },
        { heading: 'Development', body: 'Accessible responsive implementation and integrations.' },
        { heading: 'Testing', body: 'Cross-browser, device and acceptance testing.' }
      ],
      line_items: [
        { description: 'Discovery and planning', quantity: 1, unit_price: 15000 },
        { description: 'UI/UX design', quantity: 1, unit_price: 25000 },
        { description: 'Development', quantity: 1, unit_price: 55000 },
        { description: 'Testing', quantity: 1, unit_price: 15000 }
      ],
      currency: 'INR',
      valid_until: '2027-01-31',
      terms: '40% on kickoff, 40% on design approval and 20% on delivery.'
    };

    const created = await callTool(ownerToken, 2, 'create_proposal', proposalInput);
    assert.equal(created.status, 'draft');
    assert.equal(created.proposal.total, 110000);
    const proposalId = created.id;
    const stored = await query('SELECT * FROM proposals WHERE id=$1 AND user_id=$2', [proposalId, owner.user.id]);
    assert.equal(stored.rowCount, 1);
    assert.equal(stored.rows[0].source, 'claude');
    const createdEvent = await query("SELECT id FROM proposal_events WHERE proposal_id=$1 AND type='created'", [proposalId]);
    assert.equal(createdEvent.rowCount, 1, 'MCP draft and created event are both persisted');

    const ownerList = await callTool(ownerToken, 3, 'list_proposals', {});
    assert.ok(ownerList.some(item => item.id === proposalId));
    const fullMcpRecord = await callTool(ownerToken, 8, 'get_proposal', { id: proposalId });
    assert.equal(fullMcpRecord.proposal.client_name, 'Northstar Studio');
    assert.equal(fullMcpRecord.total, 110000);
    const otherList = await callTool(otherMcpToken, 4, 'list_proposals', {});
    assert.ok(!otherList.some(item => item.id === proposalId), 'MCP list is scoped to the token owner');

    await new Promise(resolve => setTimeout(resolve, 20));
    const updated = await callTool(ownerToken, 5, 'update_proposal', {
      id: proposalId,
      summary: 'Updated scope: improve usability, visual consistency, accessibility and conversion.'
    });
    assert.equal(updated.success, true);
    const afterMcpUpdate = await query('SELECT summary,updated_at FROM proposals WHERE id=$1', [proposalId]);
    assert.match(afterMcpUpdate.rows[0].summary, /^Updated scope/);
    assert.ok(new Date(afterMcpUpdate.rows[0].updated_at) > new Date(stored.rows[0].updated_at), 'MCP edits advance updated_at');

    const otherRead = await api('/api/proposals/' + proposalId, { token: other.token });
    assert.equal(otherRead.response.status, 404, 'another account cannot read the proposal');
    const otherWrite = await api('/api/proposals/' + proposalId, {
      token: other.token, method: 'PUT', body: JSON.stringify(proposalInput)
    });
    assert.equal(otherWrite.response.status, 404, 'another account cannot modify the proposal');

    const proposalList = await api('/api/proposals', { token: owner.token });
    assert.equal(proposalList.response.status, 200);
    assert.equal(proposalList.response.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, private');
    assert.ok(proposalList.data.some(item => item.id === proposalId), 'MCP proposal appears in dashboard API');

    const humanEdit = { ...proposalInput, title: 'Integration Website Redesign — reviewed', summary: 'Human-reviewed proposal content.' };
    const saved = await api('/api/proposals/' + proposalId, {
      token: owner.token, method: 'PUT', body: JSON.stringify(humanEdit)
    });
    assert.equal(saved.response.status, 200);
    assert.equal(saved.data.summary, humanEdit.summary);

    const published = await api('/api/proposals/' + proposalId + '/publish', { token: owner.token, method: 'POST' });
    assert.equal(published.response.status, 200);
    assert.equal(published.data.status, 'published');
    const slug = stored.rows[0].slug;

    const followUp = await api('/api/proposals/' + proposalId + '/follow-up', {
      token: owner.token, method: 'PUT',
      body: JSON.stringify({ follow_up_at: new Date(Date.now() - 60000).toISOString(), follow_up_note: 'Check the client review.' })
    });
    assert.equal(followUp.response.status, 200);
    const notifications = await api('/api/notifications', { token: owner.token });
    assert.equal(notifications.response.status, 200);
    assert.ok(notifications.data.some(item => item.type === 'follow_up_due' && item.proposal_id === proposalId));

    const publicView = await api('/api/public/' + slug);
    assert.equal(publicView.response.status, 200, 'published public proposal is accessible without login');
    assert.equal(publicView.data.status, 'published');
    const viewed = await query('SELECT view_count FROM proposals WHERE id=$1', [proposalId]);
    assert.equal(viewed.rows[0].view_count, 1);

    const unpublished = await api('/api/proposals/' + proposalId + '/unpublish', { token: owner.token, method: 'POST' });
    assert.equal(unpublished.response.status, 200);
    assert.equal(unpublished.data.status, 'draft');
    const hiddenPublic = await api('/api/public/' + slug);
    assert.equal(hiddenPublic.response.status, 404, 'unpublished proposal is no longer public');

    const republished = await api('/api/proposals/' + proposalId + '/publish', { token: owner.token, method: 'POST' });
    assert.equal(republished.response.status, 200);
    const publicResponse = await api('/api/public/' + slug + '/respond', {
      method: 'POST', body: JSON.stringify({ action: 'accept', name: 'Northstar Reviewer', comment: 'Approved.' })
    });
    assert.equal(publicResponse.response.status, 200);
    assert.equal(publicResponse.data.status, 'accepted');

    const persisted = await api('/api/proposals/' + proposalId, { token: owner.token });
    assert.equal(persisted.response.status, 200);
    assert.equal(persisted.data.status, 'accepted');
    assert.equal(persisted.data.response_name, 'Northstar Reviewer');
    assert.equal(persisted.data.view_count, 1);
    const activity = await api('/api/activity?limit=100', { token: owner.token });
    assert.equal(activity.response.status, 200);
    for (const type of ['created', 'edited', 'published', 'unpublished', 'viewed', 'accepted']) {
      assert.ok(activity.data.some(event => event.proposal_id === proposalId && event.type === type), `activity includes ${type}`);
    }

    const declineDraft = await callTool(ownerToken, 7, 'create_proposal', { ...proposalInput, title: 'Integration Decline Workflow' });
    const declinePublish = await api('/api/proposals/' + declineDraft.id + '/publish', { token: owner.token, method: 'POST' });
    assert.equal(declinePublish.response.status, 200);
    const declinePublic = await api('/api/public/' + declinePublish.data.slug + '/respond', { method: 'POST', body: JSON.stringify({ action: 'decline', name: 'Northstar Reviewer', comment: 'Not this quarter.' }) });
    assert.equal(declinePublic.response.status, 200);
    assert.equal(declinePublic.data.status, 'declined');

    const reLogin = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: owner.email, password: 'integration-password-123' }) });
    assert.equal(reLogin.response.status, 200);
    const afterFreshLogin = await api('/api/proposals/' + proposalId, { token: reLogin.data.token });
    assert.equal(afterFreshLogin.response.status, 200);
    assert.equal(afterFreshLogin.data.status, 'accepted', 'proposal status survives a new authenticated session');

    const insightsRows = await api('/api/proposals', { token: owner.token });
    assert.equal(insightsRows.data.filter(item => item.status === 'accepted').length, 1, 'saved proposal state supports dashboard insights');
    assert.equal(insightsRows.data.filter(item => item.status === 'declined').length, 1, 'declines are reflected in dashboard insights');
    assert.equal((await query('SELECT COUNT(*)::int AS count FROM proposal_events WHERE proposal_id=$1', [proposalId])).rows[0].count >= 6, true);

    // Force the activity insert to fail and prove the proposal insert rolls back too.
    await query(`CREATE OR REPLACE FUNCTION dealdesk_test_reject_claude_event() RETURNS trigger AS $$
      BEGIN
        IF NEW.type='created' AND NEW.detail->>'source'='claude' THEN
          RAISE EXCEPTION 'intentional integration-test event failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await query('CREATE TRIGGER dealdesk_test_reject_claude_event BEFORE INSERT ON proposal_events FOR EACH ROW EXECUTE FUNCTION dealdesk_test_reject_claude_event()');
    triggerInstalled = true;
    const failedCreate = await mcp(ownerToken, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'create_proposal', arguments: { ...proposalInput, title: 'Atomic rollback probe' } } });
    assert.equal(failedCreate.response.status, 200);
    assert.equal(failedCreate.payload.result?.isError, true, 'MCP reports the failed transactional write');
    const rollbackCheck = await query("SELECT id FROM proposals WHERE user_id=$1 AND title='Atomic rollback probe'", [owner.user.id]);
    assert.equal(rollbackCheck.rowCount, 0, 'proposal row rolls back when its activity event fails');
  } finally {
    if (triggerInstalled) {
      await query('DROP TRIGGER IF EXISTS dealdesk_test_reject_claude_event ON proposal_events');
      await query('DROP FUNCTION IF EXISTS dealdesk_test_reject_claude_event()');
    }
    if (createdEmails.length) await query('DELETE FROM users WHERE email = ANY($1::text[])', [createdEmails]);
    await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
});
