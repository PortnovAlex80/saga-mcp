import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from '../../dist/tech-cards/compile.js';

const fixture = () => JSON.parse(readFileSync(new URL('../../examples/tech-cards/moon.json', import.meta.url), 'utf8'));
test('compiles example without mutating input', () => {
  const cards = fixture();
  const before = structuredClone(cards);
  const plan = compile(cards);
  assert.deepEqual(plan.steps.map(s => s.process), ['moonPlan', 'moonSpec']);
  assert.deepEqual(plan.product, cards.product);
  assert.deepEqual(cards, before);
});
test('orders by materials with process priority only for ready steps', () => {
  const c = fixture();
  c.product.processes.reverse();
  assert.deepEqual(compile(c).steps.map(s => s.output), ['plan', 'spec']);
  const op = c.processes[0].operations[0];
  c.processes[0].operations.push({ ...op, id: 'other', input: [], output: 'extra' });
  c.product.outputs.push('extra');
  assert.deepEqual(compile(c).steps.map(s => s.output), ['plan', 'spec', 'extra']);
});
test('rejects invalid shapes and unsafe identifiers', () => {
  for (const mutate of [
    c => { c.extra = 1; },
    c => { c.product.id = '__proto__'; },
    c => { c.product.id = 'constructor'; },
    c => { c.product.id = 'a'.repeat(65); },
    c => { c.processes[0].operations[0].skill = '  '; },
    c => { c.processes[0].operations[0].executor = 'other'; },
    c => { c.processes[0].operations[0].check = []; },
    c => { c.processes[0].operations[0].check = [{ kind: 'nonempty', extra: 1 }]; },
    c => { c.processes[0].operations[0].check = [{ kind: 'equalsInput', input: 'missing' }]; },
    c => { c.processes[0].operations[0].check = [{ kind: 'json', required: [] }]; },
    c => { c.product.inputs.push('idea'); },
    c => { c.product.processes.push('missing'); },
    c => { c.processes[0].operations[0].input = ['missing']; },
    c => { c.product.outputs = ['idea']; },
    c => { c.processes[0].operations[0].output = 'idea'; },
    c => { c.processes[1].operations[0].output = 'plan'; },
    c => { c.processes[1].operations[0].id = c.processes[0].operations[0].id; },
    c => { c.processes[0].operations[0].input = ['spec']; },
    c => { c.product.outputs = ['plan']; },
  ]) {
    const c = fixture();
    mutate(c);
    assert.throws(() => compile(c), /Invalid tech cards/);
  }
});
test('accepts declared equality checks', () => {
  const c = fixture();
  c.processes[0].operations[0].check = [{ kind: 'equalsInput', input: 'idea' }];
  assert.equal(compile(c).steps.length, 2);
});
