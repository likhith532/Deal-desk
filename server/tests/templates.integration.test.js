import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('proposal templates are validated, persisted and isolated by workspace', { skip: !databaseUrl }, async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = databaseUrl;
  process.env.JWT_SECRET = 'template-integration-secret-at-least-32-characters';
  process.env.BASE_URL = 'http://127.0.0.1';
  process.env.SEED_DEMO = 'false';

  const [{ app }, db] = await Promise.all([
    import('../src/index.js'),
    import('../src/db.js')
  ]);
  const { initDb, query, pool } = db;
  await initDb();

  const suffix = crypto.randomUUID();
  const email = 'templates-' + suffix + '@example.test';
  const otherEmail = 'templates-other-' + suffix + '@example.test';
  const passwordHash = await bcrypt.hash('integration-password-123', 4);
  const user = (await query(
    'INSERT INTO users(name,email,password_hash,mcp_token) VALUES($1,$2,$3,$4) RETURNING id',
    ['Template Owner', email, passwordHash, crypto.randomBytes(32).toString('hex')]
  )).rows[0];
  const other = (await query(
    'INSERT INTO users(name,email,password_hash,mcp_token) VALUES($1,$2,$3,$4) RETURNING id',
    ['Other Owner', otherEmail, passwordHash, crypto.randomBytes(32).toString('hex')]
  )).rows[0];
  const token = jwt.sign({ sub: user.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const otherToken = jwt.sign({ sub: other.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;

  async function api(path, options = {}) {
    const response = await fetch(origin + path, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.token ? { Authorization: 'Bearer ' + options.token } : {})
      }
    });
    return { response, data: response.status === 204 ? null : await response.json() };
  }

  try {
    const payload = {
      name: 'Website Design Package',
      description: 'Standard website project scope.',
      title: 'Website redesign proposal',
      summary: 'A responsive website redesign.',
      sections: [{ heading: 'Discovery', body: 'Research and planning.' }],
      line_items: [{ description: 'Design', quantity: 1, unit_price: 25000 }],
      currency: 'INR',
      terms: '50% upfront, 50% on completion.'
    };
    const invalid = await api('/api/templates', { method: 'POST', token, body: JSON.stringify({ ...payload, unexpected: true }) });
    assert.equal(invalid.response.status, 400, 'unknown fields are rejected');

    const created = await api('/api/templates', { method: 'POST', token, body: JSON.stringify(payload) });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.name, payload.name);
    assert.equal(created.data.sections[0].heading, 'Discovery');
    const id = created.data.id;

    const duplicate = await api('/api/templates', { method: 'POST', token, body: JSON.stringify(payload) });
    assert.equal(duplicate.response.status, 409, 'duplicate names in one workspace are rejected');

    const ownerList = await api('/api/templates', { token });
    assert.equal(ownerList.response.status, 200);
    assert.ok(ownerList.data.some(item => item.id === id));

    const otherRead = await api('/api/templates/' + id, { token: otherToken });
    assert.equal(otherRead.response.status, 404, 'another workspace cannot read this template');

    const updatedPayload = { ...payload, name: 'Website Design Package v2', title: 'Updated website proposal' };
    const updated = await api('/api/templates/' + id, { method: 'PUT', token, body: JSON.stringify(updatedPayload) });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.data.title, updatedPayload.title);

    const otherUpdate = await api('/api/templates/' + id, { method: 'PUT', token: otherToken, body: JSON.stringify(updatedPayload) });
    assert.equal(otherUpdate.response.status, 404, 'another workspace cannot update this template');

    const removed = await api('/api/templates/' + id, { method: 'DELETE', token });
    assert.equal(removed.response.status, 204);
    const missing = await api('/api/templates/' + id, { token });
    assert.equal(missing.response.status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[user.id, other.id]]);
    await pool.end();
  }
});
