import Database from 'better-sqlite3';
import { closeSync, openSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { compile } from './compile.js';
import { check } from './check.js';
import type { Job, Plan, Row, Status, Step } from './types.js';

type Phase = 'IDLE' | 'RUNNING' | 'REVIEW' | 'BLOCKED' | 'DONE';
interface Attempt {
  token: string;
  inputs: Record<string, string>;
  versions: Record<string, number>;
  content?: string;
}
interface Work {
  phase: Phase;
  revision: number;
  accepted?: { revision: number; content: string; versions: Record<string, number> };
  attempt?: Attempt;
  previous?: string;
  feedback: string[];
}
interface State { plan: Plan; inputs: Record<string, string>; work: Record<string, Work> }
interface Event { seq: number; action: string; detail: unknown; state: State }
const copy = <T>(value: T): T => structuredClone(value);

/** A single append-only transaction log is the authority for an order. */
export class Engine {
  private constructor(private readonly db: Database.Database) {}

  static start(dbPath: string, cards: unknown, inputs: Record<string, string>): Engine {
    const plan = compile(cards);
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) throw new Error('Invalid inputs');
    for (const name of plan.product.inputs) {
      if (!Object.hasOwn(inputs, name) || typeof inputs[name] !== 'string') throw new Error(`Missing input: ${name}`);
    }
    const fd = openSync(dbPath, 'wx');
    closeSync(fd);
    let db: Database.Database | undefined;
    try {
      db = new Database(dbPath);
      db.pragma('busy_timeout = 5000');
      db.exec('CREATE TABLE tech_card_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, detail TEXT NOT NULL, state TEXT NOT NULL)');
      db.pragma('application_id = 1396787012');
      db.pragma('user_version = 1');
      const work: Record<string, Work> = Object.create(null) as Record<string, Work>;
      for (const step of plan.steps) work[step.id] = { phase: 'IDLE', revision: 0, feedback: [] };
      const state: State = { plan: copy(plan), inputs: copy(inputs), work };
      db.prepare('INSERT INTO tech_card_log(action, detail, state) VALUES (?, ?, ?)').run('start', '{}', JSON.stringify(state));
      return new Engine(db);
    } catch (error) {
      db?.close();
      try { unlinkSync(dbPath); } catch { /* Preserve original error. */ }
      throw error;
    }
  }

  static open(dbPath: string): Engine {
    const db = new Database(dbPath, { fileMustExist: true });
    try {
      db.pragma('busy_timeout = 5000');
      if (db.pragma('application_id', { simple: true }) !== 1396787012 || db.pragma('user_version', { simple: true }) !== 1) throw new Error('Not a tech-card order');
      const engine = new Engine(db);
      const state = engine.state();
      if (!state.plan || !Array.isArray(state.plan.steps) || !state.work || !state.inputs) throw new Error('Invalid tech-card order');
      return engine;
    } catch (error) { db.close(); throw error; }
  }

  close(): void { this.db.close(); }
  private state(): State {
    const row = this.db.prepare('SELECT state FROM tech_card_log ORDER BY seq DESC LIMIT 1').get() as { state: string } | undefined;
    if (!row) throw new Error('Empty tech-card order');
    return JSON.parse(row.state) as State;
  }
  private change<T>(action: string, detail: unknown, fn: (state: State) => T): T {
    return this.db.transaction(() => {
      const state = this.state();
      const result = fn(state);
      this.db.prepare('INSERT INTO tech_card_log(action, detail, state) VALUES (?, ?, ?)').run(action, JSON.stringify(detail), JSON.stringify(state));
      return result;
    }).immediate();
  }
  get plan(): Plan { return copy(this.state().plan); }
  history(): unknown[] {
    return (this.db.prepare('SELECT seq, action, detail, state FROM tech_card_log ORDER BY seq').all() as { seq: number; action: string; detail: string; state: string }[])
      .map(row => ({ seq: row.seq, action: row.action, detail: JSON.parse(row.detail) as unknown, state: JSON.parse(row.state) as State } satisfies Event));
  }
  private step(state: State, id: string): Step {
    const step = state.plan.steps.find(item => item.id === id);
    if (!step) throw new Error(`Unknown operation: ${id}`);
    return step;
  }
  private material(state: State, name: string): { content: string; revision: number } | undefined {
    if (Object.hasOwn(state.inputs, name) && state.plan.product.inputs.includes(name)) return { content: state.inputs[name]!, revision: 0 };
    const producer = state.plan.steps.find(step => step.output === name);
    const accepted = producer && state.work[producer.id]?.accepted;
    return accepted && { content: accepted.content, revision: accepted.revision };
  }
  private missing(state: State, step: Step): string[] { return step.input.filter(name => !this.material(state, name)); }
  board(): Row[] {
    const state = this.state();
    return state.plan.steps.map(step => {
      const work = state.work[step.id]!;
      const missing = this.missing(state, step);
      const status: Status = work.phase === 'IDLE' ? (missing.length ? 'WAITING' : 'READY') : work.phase;
      const source = step.input.map(name => {
        const rev = this.material(state, name)?.revision;
        return rev === undefined ? name + ' ожидается' : rev ? name + ' v' + rev : name;
      }).join(', ');
      const start = step.executor === 'manual' ? 'Сдать файл через submit' :
        step.executor === 'speed' ? 'Запустить run --speed' : 'Запустить run';
      const descriptions: Record<Status, [string, string, string]> = {
        WAITING: ['Нет принятого входа', 'Дождаться приёмки', state.plan.steps.filter(s => missing.includes(s.output)).map(s => s.id).join(', ')],
        READY: [work.feedback.at(-1) ?? 'Операция готова', start, step.executor === 'manual' ? 'оператор' : 'Saga'],
        RUNNING: ['Задание выдано', step.executor === 'speed' ? 'Дождаться ответа или выполнить resume --speed' : start, step.executor],
        REVIEW: ['Результат ожидает проверки', 'Проверить через resume', 'Saga'],
        BLOCKED: [work.feedback.join('; ') || 'Требуется исправление', 'Запустить исправление', 'оператор'],
        DONE: ['Результат принят', 'Читать через read ' + step.output, 'Saga'],
      };
      const [reason, next, owner] = descriptions[status];
      return { id: step.id, process: step.process, status, output: step.output,
        ...(work.accepted ? { revision: work.accepted.revision } : {}),
        reason: source ? reason + ' · Входы: ' + source : reason, next, owner };
    });
  }
  claim(id: string): Job {
    return this.change('claim', { id }, state => {
      const step = this.step(state, id), work = state.work[id]!;
      if (work.phase !== 'IDLE') throw new Error(`Operation ${id} is ${work.phase}`);
      const missing = this.missing(state, step);
      if (missing.length) throw new Error(`Missing inputs: ${missing.join(', ')}`);
      const inputs: Record<string, string> = Object.create(null) as Record<string, string>;
      const versions: Record<string, number> = Object.create(null) as Record<string, number>;
      for (const name of step.input) { const material = this.material(state, name)!; inputs[name] = material.content; versions[name] = material.revision; }
      work.attempt = { token: randomUUID(), inputs, versions };
      work.phase = 'RUNNING';
      return this.makeJob(step, work);
    });
  }
  private makeJob(step: Step, work: Work): Job {
    const attempt = work.attempt!;
    return { id: step.id, token: attempt.token, skill: step.skill, output: step.output, inputs: copy(attempt.inputs), feedback: copy(work.feedback), ...(work.previous === undefined ? {} : { previous: work.previous }) };
  }
  job(id: string): Job {
    const state = this.state(), step = this.step(state, id), work = state.work[id]!;
    if (work.phase !== 'RUNNING' || !work.attempt) throw new Error(`Operation ${id} is not running`);
    return this.makeJob(step, work);
  }
  private running(state: State, token: string): Work {
    const work = Object.values(state.work).find(item => item.phase === 'RUNNING' && item.attempt?.token === token);
    if (!work) throw new Error('Stale or unknown worker token');
    return work;
  }
  submit(token: string, content: string): void {
    if (typeof content !== 'string') throw new Error('Content must be text');
    this.change('submit', {}, state => { const work = this.running(state, token); work.attempt!.content = content; work.phase = 'REVIEW'; });
  }
  fail(token: string, reason: string): void {
    if (typeof reason !== 'string' || !reason.trim()) throw new Error('Failure reason required');
    this.change('fail', { reason }, state => { const work = this.running(state, token); work.phase = 'BLOCKED'; work.feedback = [reason]; delete work.attempt; });
  }
  review(id: string): string[] {
    return this.change('review', { id }, state => {
      const step = this.step(state, id), work = state.work[id]!;
      if (work.phase !== 'REVIEW' || !work.attempt || work.attempt.content === undefined) throw new Error(`Operation ${id} is not awaiting review`);
      const attempt = work.attempt;
      for (const [name, revision] of Object.entries(attempt.versions)) if (this.material(state, name)?.revision !== revision) throw new Error('Stale input revision');
      const remarks = check(step, attempt.content!, attempt.inputs);
      work.previous = attempt.content!;
      if (remarks.length) { work.phase = 'BLOCKED'; work.feedback = remarks; }
      else { work.revision++; work.accepted = { revision: work.revision, content: attempt.content!, versions: attempt.versions }; work.phase = 'DONE'; work.feedback = []; }
      delete work.attempt;
      return copy(remarks);
    });
  }
  rework(id: string, reason: string): void {
    if (typeof reason !== 'string' || !reason.trim()) throw new Error('Rework reason required');
    this.change('rework', { id, reason }, state => {
      const root = this.step(state, id);
      const affected = new Set([root.output]);
      // The compiler places every producer before its consumers.
      for (const step of state.plan.steps) {
        if (step.id !== id && !step.input.some(name => affected.has(name))) continue;
        affected.add(step.output);
        const work = state.work[step.id]!;
        if (step.id !== id && work.phase === 'IDLE' && !work.previous) continue;
        if (work.attempt?.content !== undefined) work.previous = work.attempt.content;
        else if (work.accepted) work.previous = work.accepted.content;
        work.feedback = step.id === id ? [...work.feedback, reason] : [`Отозван вход после исправления ${id}: ${reason}`];
        work.phase = 'IDLE'; delete work.accepted; delete work.attempt;
      }
    });
  }
  read(outputName: string): string {
    const state = this.state();
    const step = state.plan.steps.find(item => item.output === outputName);
    const accepted = step && state.work[step.id]?.accepted;
    if (!accepted) throw new Error(`Output not accepted: ${outputName}`);
    return accepted.content;
  }
  complete(): boolean {
    const state = this.state();
    return state.plan.product.outputs.every(name => !!this.material(state, name));
  }
}
