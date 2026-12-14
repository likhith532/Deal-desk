import test from 'node:test';
import assert from 'node:assert/strict';
import { createPollingGate } from '../src/polling.js';

test('polling gate skips a second request while the first request is pending', async () => {
  const gate = createPollingGate();
  let release;
  let runs = 0;
  const first = gate.run(async () => {
    runs += 1;
    await new Promise(resolve => { release = resolve; });
  });
  const overlapping = await gate.run(async () => { runs += 1; });
  assert.equal(overlapping, false);
  assert.equal(runs, 1);
  release();
  assert.equal(await first, true);
  assert.equal(await gate.run(async () => { runs += 1; }), true);
  assert.equal(runs, 2);
});

test('polling gate ignores pending results after the component stops', async () => {
  const gate = createPollingGate();
  let release;
  let applied = false;
  const pending = gate.run(async () => {
    await new Promise(resolve => { release = resolve; });
    if (gateIsActive) applied = true;
  });
  let gateIsActive = true;
  gate.stop();
  gateIsActive = false;
  release();
  await pending;
  assert.equal(applied, false);
  assert.equal(await gate.run(async () => { applied = true; }), false);
});
