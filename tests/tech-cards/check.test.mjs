import test from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../../dist/tech-cards/check.js';

const base = {
  id: 'op1',
  process: 'proc1',
  input: [],
  skill: 's',
  output: 'out',
  executor: 'speed',
  check: [],
};

test('nonempty: пустой и пробельный вывод отклоняются', () => {
  assert.deepEqual(check({ ...base, check: [{ kind: 'nonempty' }] }, '', {}), [
    "операция «op1»: вывод пуст или состоит только из пробелов.",
  ]);
  assert.equal(check({ ...base, check: [{ kind: 'nonempty' }] }, '   \n\t', {}).length, 1);
  assert.deepEqual(check({ ...base, check: [{ kind: 'nonempty' }] }, 'ok', {}), []);
});

test('json: требует объект и собственные непустые поля', () => {
  const rule = [{ kind: 'json', required: ['a', 'b'] }];
  assert.equal(check({ ...base, check: rule }, '[1,2]', {}).length, 1);
  assert.equal(check({ ...base, check: rule }, 'not json', {}).length, 1);
  assert.equal(check({ ...base, check: rule }, '{"a":1}', {}).length, 1);
  const errors = check({ ...base, check: rule }, '{"a":"  "}', {});
  assert.equal(errors.length, 2);
  assert.match(errors[0], /«a»/);
  assert.match(errors[1], /«b»/);
  assert.equal(check({ ...base, check: rule }, '{"a":null,"b":"x"}', {}).length, 1);
  assert.deepEqual(check({ ...base, check: rule }, '{"a":0,"b":false}', {}), []);
});

test('json: markdown-ограждения отклоняются (код из ответа не выполняется)', () => {
  const rule = [{ kind: 'json', required: ['a'] }];
  const fenced = '```json\n{"a":"x"}\n```';
  assert.equal(check({ ...base, check: rule }, fenced, {}).length, 1);
});

test('contains', () => {
  const rule = [{ kind: 'contains', value: 'топливо' }];
  assert.deepEqual(check({ ...base, check: rule }, 'топливо: 100 кг', {}), []);
  assert.equal(check({ ...base, check: rule }, 'расход топлива', {}).length, 1);
  assert.equal(check({ ...base, check: rule }, 'нет слова', {}).length, 1);
});

test('sameFields сохраняет значение и тип, отклоняет пустые и потерянные данные', () => {
  const step = { ...base, check: [{ kind: 'sameFields', input: 'plan', fields: ['fuelKg'] }] };
  const inputs = { plan: '{"fuelKg":75}' };
  assert.deepEqual(check(step, '{"fuelKg":75,"extra":true}', inputs), []);
  for (const invalid of ['{"fuelKg":"75"}', '{"fuelKg":80}', '{}', 'null', 'broken']) {
    assert.ok(check(step, invalid, inputs).length);
  }
  assert.ok(check(step, '{}', { plan: '{}' }).length);
});

test('equalsInput: точное совпадение', () => {
  const rule = [{ kind: 'equalsInput', input: 'idea' }];
  assert.deepEqual(check({ ...base, check: rule }, 'полёт', { idea: 'полёт' }), []);
  assert.equal(check({ ...base, check: rule }, 'полёт ', { idea: 'полёт' }).length, 1);
  assert.equal(check({ ...base, check: rule }, 'x', {}).length, 1);
});

test('несколько правил: возвращаются все замечания', () => {
  const rule = [{ kind: 'nonempty' }, { kind: 'json', required: ['a'] }];
  const remarks = check({ ...base, check: rule }, '{"a":null}', {});
  assert.equal(remarks.length, 1);
  const remarks2 = check({ ...base, check: rule }, 'null', {});
  assert.equal(remarks2.length, 1);
  assert.deepEqual(check({ ...base, check: rule }, '{"a":"ok"}', {}), []);
});
