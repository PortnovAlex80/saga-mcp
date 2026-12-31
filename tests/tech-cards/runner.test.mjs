import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../../dist/tech-cards/runner.js';

function fake(executor, status = 'READY') {
  const step = { id: 'op', process: 'p', input: ['a', 'b'], output: 'out', skill: 's', check: [], executor };
  const job = { id: 'op', token: 'token', skill: 's', output: 'out', inputs: { a: 'first', b: 'second' }, feedback: [] };
  let state = status;
  const events = [];
  return {
    plan: { product: { id: 'p', inputs: [], outputs: [], processes: [] }, steps: [step] }, events,
    board: () => [{ id: 'op', status: state }],
    claim: () => { events.push('claim'); state = 'RUNNING'; return job; },
    job: () => { events.push('job'); return job; },
    submit: (token, content) => { events.push(['submit', token, content]); state = 'REVIEW'; },
    review: () => { events.push('review'); state = 'DONE'; return []; },
    fail: (token, reason) => { events.push(['fail', token, reason]); state = 'BLOCKED'; },
  };
}

test('automatic joins inputs in declared order and reviews', async () => {
  const e = fake('automatic'); await run(e);
  assert.deepEqual(e.events, ['claim', ['submit', 'token', 'first\nsecond'], 'review']);
});
test('speed never starts without explicit executor', async () => {
  const e = fake('speed'); await run(e); assert.deepEqual(e.events, []);
});
test('resumes a running speed job using its existing token', async () => {
  const e = fake('speed', 'RUNNING'); await run(e, async job => `answer:${job.token}`);
  assert.deepEqual(e.events, ['job', ['submit', 'token', 'answer:token'], 'review']);
});
test('timeout preserves the running job for resumption', async () => {
  const e = fake('speed'); await assert.rejects(run(e, async () => { throw new Error('SPEED_TIMEOUT worker'); }));
  assert.deepEqual(e.events, ['claim']);
});
test('executor errors block the job', async () => {
  const e = fake('speed'); await assert.rejects(run(e, async () => { throw new Error('failed'); }));
  assert.deepEqual(e.events, ['claim', ['fail', 'token', 'failed']]);
});
