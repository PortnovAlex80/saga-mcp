import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Engine } from './engine.js';
import { run } from './runner.js';
import { speed } from './speed.js';

const usage = `Техкарты:
  npm run cards -- start <новая-база> <карты.json> <входы.json>
  npm run cards -- board <база>
  npm run cards -- run <база> [--speed]
  npm run cards -- resume <база> [--speed]
  npm run cards -- submit <база> <операция> <файл>
  npm run cards -- rework <база> <операция> <причина>
  npm run cards -- history <база>
  npm run cards -- read <база> <имя-выхода>`;

async function main(args: string[]): Promise<void> {
  const [command, db, ...rest] = args;
  if (!command || !db) throw new Error(usage);
  const counts: Record<string, number[]> = { start: [2], board: [0], run: [0, 1], resume: [0, 1], submit: [2], rework: [2], history: [0], read: [1] };
  if (!counts[command]?.includes(rest.length) || ((command === 'run' || command === 'resume') && rest.length === 1 && rest[0] !== '--speed')) throw new Error(usage);
  const path = resolve(db);
  if (command === 'start' && existsSync(path)) throw new Error('База уже существует: ' + path);
  if (command !== 'start' && !existsSync(path)) throw new Error('База не найдена: ' + path);
  const engine = command === 'start'
    ? Engine.start(path, JSON.parse(readFileSync(rest[0], 'utf8').replace(/^\uFEFF/, '')), JSON.parse(readFileSync(rest[1], 'utf8').replace(/^\uFEFF/, '')))
    : Engine.open(path);
  try {
    switch (command) {
      case 'run': case 'resume':
        await run(engine, rest[0] === '--speed' ? job => speed(path + '.jobs', job) : undefined);
        break;
      case 'submit': {
        const row = engine.board().find(item => item.id === rest[0]);
        if (engine.plan.steps.find(s => s.id === rest[0])?.executor !== 'manual') throw new Error('Ручная сдача доступна только для manual');
        if (!row || (row.status !== 'READY' && row.status !== 'RUNNING')) throw new Error('Операция не готова к сдаче');
        const content = readFileSync(rest[1], 'utf8');
        const job = row.status === 'READY' ? engine.claim(row.id) : engine.job(row.id);
        engine.submit(job.token, content);
        engine.review(row.id);
        break;
      }
      case 'rework': engine.rework(rest[0], rest[1]); break;
      case 'history': console.log(JSON.stringify(engine.history(), null, 2)); return;
      case 'read': process.stdout.write(engine.read(rest[0])); return;
    }
    for (const row of engine.board()) {
      const version = row.revision ? ' v' + row.revision : '';
      console.log(`[${row.status}] ${row.process} / ${row.id} → ${row.output}${version} · ${row.reason} · ${row.owner} → ${row.next}`);
    }
    if (engine.board().some(row => row.status === 'BLOCKED') && ['submit', 'run', 'resume'].includes(command)) process.exitCode = 2;
    if (engine.complete()) console.log('Продукт завершён.');
  } finally { engine.close(); }
}

main(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
