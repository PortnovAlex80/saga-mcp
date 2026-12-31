import type { Check, Operation, Plan, ProcessCard, ProductCard, Step } from './types.js';

const unsafe = new Set(['__proto__', 'prototype', 'constructor']);
function fail(path: string): never { throw new Error(`Invalid tech cards: ${path}`); }
function object(v: unknown, keys: string[], path: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(v))) return fail(path);
  const o = v as Record<string, unknown>;
  if (Reflect.ownKeys(o).some(k => typeof k !== 'string' || !keys.includes(k)) ||
      keys.some(k => !Object.hasOwn(o, k))) return fail(path);
  return o;
}
function list<T>(v: unknown, parse: (x: unknown, p: string) => T, p: string, empty = false): T[] {
  if (!Array.isArray(v) || (!empty && !v.length)) return fail(p);
  const result: T[] = [];
  for (let i = 0; i < v.length; i++) {
    if (!Object.hasOwn(v, i)) return fail(p);
    result.push(parse(v[i], `${p}[${i}]`));
  }
  return result;
}
function unique<T>(xs: T[], p: string): T[] {
  if (new Set(xs).size !== xs.length) return fail(p);
  return xs;
}
function str(v: unknown, p: string): string {
  if (typeof v !== 'string' || !v.trim()) return fail(p);
  return v;
}
function id(v: unknown, p: string): string {
  const s = str(v, p);
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(s) || unsafe.has(s)) return fail(p);
  return s;
}
function ids(v: unknown, p: string, empty = false): string[] {
  return unique(list(v, id, p, empty), p);
}
function check(v: unknown, p: string): Check {
  if (!v || typeof v !== 'object') return fail(p);
  const kind = (v as Record<string, unknown>).kind;
  switch (kind) {
    case 'nonempty': object(v, ['kind'], p); return { kind };
    case 'contains': {
      const o = object(v, ['kind', 'value'], p);
      return { kind, value: str(o.value, p) };
    }
    case 'json': {
      const o = object(v, ['kind', 'required'], p);
      return { kind, required: ids(o.required, p) };
    }
    case 'sameFields': {
      const o = object(v, ['kind', 'input', 'fields'], p);
      return { kind, input: id(o.input, p), fields: ids(o.fields, p) };
    }
    case 'equalsInput': {
      const o = object(v, ['kind', 'input'], p);
      return { kind, input: id(o.input, p) };
    }
    default: return fail(p);
  }
}
function operation(v: unknown, p: string): Operation {
  const o = object(v, ['id', 'input', 'skill', 'output', 'check', 'executor'], p);
  const input = ids(o.input, p, true);
  const checks = list(o.check, check, p);
  if (checks.some(c => 'input' in c && !input.includes(c.input))) return fail(p);
  const executor = o.executor;
  if (executor !== 'speed' && executor !== 'manual' && executor !== 'automatic') return fail(p);
  return { id: id(o.id, p), input, skill: str(o.skill, p), output: id(o.output, p), check: checks, executor };
}
function process(v: unknown, p: string): ProcessCard {
  const o = object(v, ['id', 'operations'], p);
  return { id: id(o.id, p), operations: list(o.operations, operation, p) };
}
function product(v: unknown, p: string): ProductCard {
  const o = object(v, ['id', 'inputs', 'outputs', 'processes'], p);
  return { id: id(o.id, p), inputs: ids(o.inputs, p, true), outputs: ids(o.outputs, p), processes: ids(o.processes, p) };
}
export function compile(cards: unknown): Plan {
  const root = object(cards, ['product', 'processes'], 'cards');
  const item = product(root.product, 'product');
  const processes = list(root.processes, process, 'processes');
  unique(processes.map(p => p.id), 'process ids');
  const byId = new Map(processes.map(p => [p.id, p]));
  if (item.processes.length !== processes.length || item.processes.some(p => !byId.has(p))) return fail('process references');
  const pending: Step[] = item.processes.flatMap(p => byId.get(p)!.operations.map(op => ({ ...op, process: p })));
  unique(pending.map(s => s.id), 'operation ids');
  const sources = new Map<string, Step>();
  for (const s of pending) {
    if (sources.has(s.output) || item.inputs.includes(s.output)) return fail(`duplicate material ${s.output}`);
    sources.set(s.output, s);
  }
  if (item.outputs.some(o => !sources.has(o))) return fail('product outputs');
  for (const s of pending) {
    if (s.input.some(i => !item.inputs.includes(i) && !sources.has(i))) return fail(`unknown input of ${s.id}`);
  }
  const used = new Set<string>();
  const visit = (material: string): void => {
    const s = sources.get(material);
    if (!s || used.has(s.id)) return;
    used.add(s.id);
    s.input.forEach(visit);
  };
  item.outputs.forEach(visit);
  if (used.size !== pending.length) return fail('unused operations');
  const available = new Set(item.inputs);
  const steps: Step[] = [];
  while (pending.length) {
    const index = pending.findIndex(s => s.input.every(i => available.has(i)));
    if (index < 0) return fail('material cycle');
    const [s] = pending.splice(index, 1);
    steps.push(s);
    available.add(s.output);
  }
  return { product: item, steps };
}
