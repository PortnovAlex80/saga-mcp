import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Engine } from '../../dist/tech-cards/engine.js';
import { run } from '../../dist/tech-cards/runner.js';
const op = (id, input, output, check = [{ kind: 'nonempty' }]) => ({ id, input, output, skill: id, check, executor: 'manual' });
const cards = { product: { id: 'product', inputs: ['request'], outputs: ['final', 'independent'], processes: ['first', 'second'] }, processes: [
  { id: 'first', operations: [op('plan', ['request'], 'plan'), op('independent', ['request'], 'independent')] },
  { id: 'second', operations: [op('make', ['plan'], 'final', [{ kind: 'equalsInput', input: 'plan' }])] },
] };
function setup() { const dir = mkdtempSync(join(tmpdir(), 'tech-card-')); return join(dir, 'order.sqlite'); }
function finish(e, id, text) { const job = e.claim(id); e.submit(job.token, text); assert.deepEqual(e.review(id), []); }
function status(e, id) { return e.board().find(row => row.id === id).status; }

test('versions, rejection, dependency revocation and independent work', t => {
  const path = setup(), e = Engine.start(path, cards, { request: 'hello' }); t.after(() => { e.close(); rmSync(dirname(path), { recursive: true, force: true }); });
  finish(e, 'plan', 'P1');
  assert.equal(status(e, 'make'), 'READY'); // no workshop barrier
  const old = e.claim('make');
  finish(e, 'independent', 'kept');
  e.rework('plan', 'bad plan');
  assert.throws(() => e.submit(old.token, 'P1'), /token/);
  assert.equal(e.read('independent'), 'kept');
  const redo = e.claim('plan'); assert.equal(redo.previous, 'P1'); assert.ok(redo.feedback.includes('bad plan'));
  e.submit(redo.token, 'P2'); assert.deepEqual(e.review('plan'), []);
  const second = e.claim('make'); assert.equal(second.inputs.plan, 'P2');
  e.submit(second.token, 'P1'); assert.ok(e.review('make').length); assert.equal(status(e, 'make'), 'BLOCKED');
  e.rework('make', 'correct it'); const third = e.claim('make'); assert.equal(third.previous, 'P1'); assert.ok(third.feedback.length);
  e.submit(third.token, 'P2'); assert.deepEqual(e.review('make'), []); assert.equal(e.read('final'), 'P2'); assert.equal(e.complete(), true);
  e.rework('plan', 'again'); assert.throws(() => e.read('final')); assert.equal(e.complete(), false); assert.equal(e.read('independent'), 'kept');
  assert.ok(e.history().length > 10);
});

test('P1 rejected downstream, plan reworked across workshops, P2 checked again after restart', async t => {
  const path = setup(), spec = structuredClone(cards);
  for (const p of spec.processes) for (const op of p.operations) op.executor = 'speed';
  let e = Engine.start(path, spec, { request: 'x' });
  t.after(() => { e.close(); rmSync(dirname(path), { recursive: true, force: true }); });
  await run(e, async j => j.id === 'make' ? 'wrong' : 'P1');
  assert.equal(status(e, 'make'), 'BLOCKED');
  e.rework('plan', 'revise');
  assert.equal(status(e, 'make'), 'WAITING');
  assert.throws(() => e.read('plan'));
  e.close();
  e = Engine.open(path);
  const calls = [];
  await run(e, async j => {
    calls.push(j.id);
    return j.id === 'plan' ? 'P2' : j.inputs.plan;
  });
  assert.deepEqual(calls, ['plan', 'make']);
  assert.equal(e.read('final'), 'P2');
  assert.match(e.board().find(r => r.id === 'make').reason, /plan v2/);
  assert.equal(e.history().at(-1).state.work.make.accepted.versions.plan, 2);
  assert.ok(e.complete());
});

test('restart in running and review, concurrent handles and failed worker', t => {
  const path = setup(); let a = Engine.start(path, cards, { request: 'x' });
  const job = a.claim('plan'); a.close(); a = Engine.open(path);
  const b = Engine.open(path); t.after(() => { a.close(); b.close(); rmSync(dirname(path), { recursive: true, force: true }); });
  assert.equal(a.job('plan').token, job.token); assert.throws(() => b.claim('plan'));
  b.submit(job.token, 'P1'); assert.equal(status(a, 'plan'), 'REVIEW');
  a.close(); a = Engine.open(path); assert.deepEqual(a.review('plan'), []); assert.equal(b.read('plan'), 'P1');
  const running = b.claim('make'); a.fail(running.token, 'offline'); assert.equal(status(b, 'make'), 'BLOCKED');
  assert.throws(() => b.submit(running.token, 'P1'));
  b.rework('make', 'retry'); assert.ok(b.claim('make').feedback.includes('offline'));
  assert.throws(() => Engine.start(path, cards, { request: 'x' }));
  const other = join(path + '.wrong'); writeFileSync(other, 'hello'); assert.throws(() => Engine.open(other));
});
