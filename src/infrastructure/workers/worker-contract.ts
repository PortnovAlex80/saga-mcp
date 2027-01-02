import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { Writable } from 'node:stream';

/** Sequential bounded writes wait for each flush callback (including backpressure). */
export function deliverWorkerContract(
  stream: Writable | null | undefined,
  text: string,
  done: (error: Error | null) => void,
  timeoutMs = 120_000,
): void {
  let settled = false;
  let finished = false;
  const complete = (error: Error | null): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    done(error);
  };
  const failure = (): void => complete(new Error('WORKER_CONTRACT_PIPE_FAILED: initial message was not completely transmitted'));
  const timer = setTimeout(failure, timeoutMs);
  timer.unref?.();
  if (!stream || stream.destroyed || stream.writableEnded) { failure(); return; }
  // Retain the error listener until stream disposal, including late EPIPE.
  stream.on('error', failure);
  stream.once('close', () => { if (!finished) failure(); });
  stream.once('finish', () => { finished = true; complete(null); });
  const payload = Buffer.from(text, 'utf8');
  let offset = 0;
  const next = (): void => {
    if (settled) return;
    try {
      if (offset === payload.length) { stream.end(); return; }
      const chunk = payload.subarray(offset, Math.min(offset + 64 * 1024, payload.length));
      offset += chunk.length;
      stream.write(chunk, error => { if (error) failure(); else next(); });
    } catch { failure(); }
  };
  next();
}

/** Durable delivery copy, separate from the repository and submitted artifacts. */
export function prepareWorkerContract(input: {
  prompt: string;
  executionId: string;
  workerId: string;
  projectId: number;
  taskId: number;
  contractRoot?: string;
}): { text: string; originalPath: string; bytes: number; marker: string } {
  if (!input.executionId || !input.prompt) throw new Error('WORKER_CONTRACT_IDENTITY_REQUIRED');
  const root = path.resolve(input.contractRoot ?? path.join(os.homedir(), '.zcode', 'cli', 'worker-contracts'));
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    // Never turn execution identifiers into paths. mkdtemp + wx preserves all
    // prior copies, including repeated attempts for the same execution id.
    const directory = mkdtempSync(path.join(root, 'execution-'));
    const originalPath = path.join(directory, 'contract.md');
    const marker = `SAGA_CONTRACT_END_${randomUUID()}`;
    const identity = `execution_id=${JSON.stringify(input.executionId)} worker_id=${JSON.stringify(input.workerId)} project_id=${input.projectId} task_id=${input.taskId}`;
    const sections = [
      'You are a single-use Saga CLI worker.',
      ...input.prompt.split(/\r?\n/).filter(line => /^(project_id|task_id|worker_id|execution_id|workspace_root)=|^Allowed tools:/.test(line)),
      'Hard rules:',
      ...input.prompt.split(/\r?\n/).filter(line => /^--- .* ---$/.test(line)),
      'Assigned task payload:',
      'SAGA MCP ACCESS:',
    ].filter((line, i, all) => input.prompt.includes(line) && all.indexOf(line) === i);
    const text = [
      'SAGA WORKER CONTRACT DELIVERY', identity,
      `Original UTF-8 contract: ${JSON.stringify(originalPath)}`,
      `Expected final marker (must also be the standalone LAST line): ${marker}`,
      'Required sections in this execution (check the body, not this list):',
      ...sections.map(section => `- ${section}`),
      'Before acting, check identity, every required section and its complete contents, and the standalone matching final line. A marker quoted in this header does not prove complete delivery. Watch for missing middle sections, clipped skills, payload or feedback.',
      'If intact, proceed directly; no second read is required. If anything is missing or uncertain, read the original above in consecutive chunks from the beginning until its matching final line, checking identity and all sections. Do not guess or use a partial contract.',
      'If identity differs, or the original is unreadable or incomplete, stop work and report a CONTRACT_DELIVERY_ISSUE through the existing authorized worker_ask_need channel; if that channel is unavailable, report the issue to the operator in your response. Do not perform task actions.',
      '', input.prompt, '',
      'SAGA WORKER CONTRACT DELIVERY END', identity,
      `Original UTF-8 contract: ${JSON.stringify(originalPath)}`, marker,
    ].join('\n');
    writeFileSync(originalPath, text, { encoding: 'utf8', flag: 'wx', mode: 0o400 });
    chmodSync(originalPath, 0o400);
    return { text, originalPath, bytes: Buffer.byteLength(text, 'utf8'), marker };
  } catch {
    // Do not propagate an OS exception that could include prompt input.
    throw new Error('WORKER_CONTRACT_WRITE_FAILED: original contract could not be preserved');
  }
}
