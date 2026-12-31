import type { Job, Plan, Row } from './types.js';

export interface RunnerEngine {
  readonly plan: Plan;
  board(): Row[];
  claim(id: string): Job;
  job(id: string): Job;
  submit(token: string, content: string): void;
  review(id: string): string[];
  fail(token: string, reason: string): void;
}
export type Executor = (job: Job) => Promise<string>;

/** Runs available deterministic work and explicitly enabled Speed work until no progress. */
export async function run(engine: RunnerEngine, executeSpeed?: Executor): Promise<void> {
  const steps = new Map(engine.plan.steps.map(step => [step.id, step]));
  for (;;) {
    const rows = engine.board();
    const review = rows.find(row => row.status === 'REVIEW');
    if (review) { engine.review(review.id); continue; }
    const row = rows.find(item => {
      if (item.status !== 'READY' && item.status !== 'RUNNING') return false;
      const step = steps.get(item.id);
      return step?.executor === 'automatic' || (step?.executor === 'speed' && !!executeSpeed);
    });
    if (!row) return;
    const step = steps.get(row.id)!;
    const job = row.status === 'READY' ? engine.claim(row.id) : engine.job(row.id);
    let content: string;
    try {
      content = step.executor === 'automatic'
        ? step.input.map(name => job.inputs[name]).join('\n')
        : await executeSpeed!(job);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A background worker may still finish; preserve its token and mailbox for resume.
      if (!message.startsWith('SPEED_TIMEOUT ')) engine.fail(job.token, message);
      throw error;
    }
    engine.submit(job.token, content);
  }
}
