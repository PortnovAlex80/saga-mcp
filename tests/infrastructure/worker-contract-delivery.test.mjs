import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { prepareWorkerContract, deliverWorkerContract } from '../../dist/infrastructure/workers/worker-contract.js';
import { NodeHerdrCli, defaultHerdrCommandRunner } from '../../dist/infrastructure/workers/herdr-cli.js';

const sample = 'строка с пробелами "кавычки" 😀\r\n';
function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'worker delivery spaces '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function prepare(root, prompt = sample, executionId = '../unsafe/исполнение') {
  return prepareWorkerContract({ contractRoot: root, prompt, executionId, workerId: 'w', taskId: 3, projectId: 2 });
}
const templates = { status: 0, stdout: JSON.stringify({ templates: [{ name: 'selected-template', command: 'mock-agent' }] }), stderr: '' };
function command(task) { return { name: 'saga-w-test', template: 'selected-template', cwd: 'C:/desk with spaces', task, flags: ['--no-parent', '--no-notify'] }; }
function response(request, changes = {}) {
  return { jsonrpc: '2.0', id: request.id, result: {
    address: 't123', name: request.params.name, template: request.params.argv[0],
    first_message: { sent: true, started: null }, labels: request.params.labels, ...changes,
  } };
}

test('originals are unique, immutable, complete and outside identifier-derived paths', t => {
  const root = fixture(t);
  const body = ['You are a single-use Saga CLI worker.', 'Hard rules:',
    '--- PROTOCOL SKILL BEGIN (physics) ---', sample, '--- PROTOCOL SKILL END ---',
    'Assigned task payload:', sample].join('\n');
  const one = prepare(root, body);
  const two = prepare(root, body);
  assert.notEqual(one.originalPath, two.originalPath);
  assert.notEqual(one.marker, two.marker);
  assert.equal(readFileSync(one.originalPath, 'utf8'), one.text);
  assert.equal(one.bytes, Buffer.byteLength(one.text));
  assert.equal(one.text.split('\n').at(-1), one.marker);
  assert.ok(one.text.indexOf(one.marker) < one.text.lastIndexOf(one.marker));
  assert.ok(one.text.includes(body));
  assert.match(one.text, /consecutive chunks/);
  assert.match(one.text, /worker_ask_need/);
  assert.match(one.text, /no second read is required/);
  assert.ok(one.originalPath.startsWith(root));
  assert.throws(() => writeFileSync(one.originalPath, 'overwrite', { flag: 'wx' }), /EEXIST/);
});

test('missing parent storage and non-directory storage fail before transmission', t => {
  const root = fixture(t);
  const blocked = path.join(root, 'file'); writeFileSync(blocked, 'blocked');
  assert.throws(() => prepare(blocked), /WORKER_CONTRACT_WRITE_FAILED/);
  assert.throws(() => prepare(root, ''), /WORKER_CONTRACT_IDENTITY_REQUIRED/);
});

for (const kib of [32, 64, 128, 256, 512]) {
  test(`${kib} KiB Unicode contract: exact original, backpressured Claude pipe and actual hc process boundary`, async t => {
    const root = fixture(t);
    const contract = prepare(root, sample.repeat(Math.ceil(kib * 1024 / Buffer.byteLength(sample))));
    const chunks = [];
    const sink = new Writable({ highWaterMark: 8, write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk)); setImmediate(callback);
    } });
    await new Promise((resolve, reject) => deliverWorkerContract(sink, contract.text, error => error ? reject(error) : resolve()));
    assert.equal(Buffer.concat(chunks).toString('utf8'), readFileSync(contract.originalPath, 'utf8'));

    const pipeReceiver = path.join(root, 'claude pipe receiver.mjs');
    const pipeCapture = path.join(root, 'claude received.txt');
    writeFileSync(pipeReceiver, `import fs from 'node:fs'; const chunks=[];
process.stdin.on('data', c=>chunks.push(c));
process.stdin.on('end', ()=>fs.writeFileSync(process.argv[2], Buffer.concat(chunks)));`);
    const child = spawn(process.execPath, [pipeReceiver, pipeCapture], { stdio: ['pipe', 'ignore', 'ignore'], shell: false, windowsHide: true });
    const closed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error('dummy receiver failed')));
    });
    await new Promise((resolve, reject) => deliverWorkerContract(child.stdin, contract.text, error => error ? reject(error) : resolve()));
    await closed;
    assert.ok(readFileSync(pipeCapture).equals(readFileSync(contract.originalPath)), 'real prompt pipe preserves every UTF-8 byte');
    assert.ok(child.spawnargs.every(arg => !arg.includes(contract.text)));

    const receiver = path.join(root, 'mock hc receiver.mjs');
    const received = path.join(root, 'received.json');
    writeFileSync(receiver, `import fs from 'node:fs';
if (process.argv[2] === 'templates') { process.stdout.write(JSON.stringify({templates:[{name:'selected-template',command:'mock-agent'}]})); process.exit(0); }
if (process.argv[2] !== 'connect') process.exit(1);
let text=''; process.stdin.setEncoding('utf8');
process.stdin.on('data', c => text += c); process.stdin.on('end', () => {
 const request=JSON.parse(text); fs.writeFileSync(${JSON.stringify(received)}, JSON.stringify({ argv:process.argv.slice(2), text }));
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result:{address:'t123',name:request.params.name,template:request.params.argv[0],first_message:{sent:true,started:null}}})+'\\n');
});`);
    const execute = defaultHerdrCommandRunner(10_000);
    const args = [];
    const cli = new NodeHerdrCli('mock-hc', { run(argv, input) {
      args.push([...argv]);
      return execute([process.execPath, receiver, ...argv.slice(1)], input);
    } });
    assert.deepEqual(cli.run(command(contract.text)), { address: 't123' });
    const capture = JSON.parse(readFileSync(received, 'utf8'));
    assert.deepEqual(capture.argv, ['connect']);
    assert.ok(capture.text.endsWith('\n'));
    const request = JSON.parse(capture.text);
    assert.equal(request.params.argv[1], contract.text);
    assert.equal(request.params.wait, false);
    assert.equal(request.params.outlive_parent, true);
    assert.equal(request.params.no_parent, true);
    assert.equal(request.params.no_notify, true);
    assert.equal(request.params.line, undefined);
    assert.deepEqual(request.params.argv, ['selected-template', readFileSync(contract.originalPath, 'utf8')]);
    assert.ok(args.every(argv => !argv.includes(contract.text)));
    assert.equal(args.filter(argv => argv[1] === 'connect').length, 1);
  });
}

for (const failure of ['malformed', 'id', 'rpc', 'missing', 'negative', 'identity', 'timeout', 'pipe', 'overflow']) {
  test(`Herdr ${failure}: fail closed, reconcile owned address, never retry or resend`, () => {
    const calls = []; let request;
    const cli = new NodeHerdrCli('mock-hc', { run(argv, input) {
      calls.push([...argv]);
      if (argv[1] === 'templates') return templates;
      if (argv[1] === 'get') return request
        ? { status: 0, stdout: JSON.stringify({ address: 't123', labels: request.params.labels }), stderr: '' }
        : { status: 1, stdout: '', stderr: '' };
      if (argv[1] === 'kill') return { status: 0, stdout: '{}', stderr: '' };
      assert.deepEqual(argv, ['mock-hc', 'connect']);
      request = JSON.parse(input);
      const reply = response(request);
      if (failure === 'id') reply.id = 'other';
      if (failure === 'rpc') reply.error = { code: -1, message: 'secret prompt must not escape' };
      if (failure === 'missing') delete reply.result.first_message;
      if (failure === 'negative') reply.result.first_message.sent = false;
      if (failure === 'identity') reply.result.template = 'wrong-template';
      return { status: 0, stdout: failure === 'malformed' ? 'not json' : JSON.stringify(reply), stderr: 'sensitive stderr',
        ...(['timeout', 'pipe', 'overflow'].includes(failure) ? { error: new Error(`sensitive ${failure}`) } : {}) };
    } });
    assert.throws(() => cli.run(command(sample)), error => {
      assert.match(error.message, /HERDR_RUN_FAILED/);
      assert.doesNotMatch(error.message + error.stderr, /secret|sensitive|строка/); return true;
    });
    assert.equal(calls.filter(argv => argv[1] === 'connect').length, 1);
    assert.deepEqual(calls.find(argv => argv[1] === 'kill'), ['mock-hc', 'kill', 't123', '--json']);
    assert.ok(calls.every(argv => !argv.includes(sample)));
  });
}

test('uncertain start never kills a terminal without this launch label', () => {
  let gets = 0; const calls = [];
  const cli = new NodeHerdrCli('hc', { run(argv) {
    calls.push(argv); if (argv[1] === 'templates') return templates;
    if (argv[1] === 'get' && ++gets > 1) return { status: 0, stdout: '{"address":"t999","labels":{}}', stderr: '' };
    return { status: 1, stdout: '', stderr: '' };
  } });
  assert.throws(() => cli.run(command(sample)), /unresolved/);
  assert.equal(calls.some(argv => argv[1] === 'kill'), false);
});

test('existing terminal and unsupported flags do not attempt another launch', () => {
  const calls = [];
  const cli = new NodeHerdrCli('hc', { run(argv) {
    calls.push(argv); if (argv[1] === 'templates') return templates;
    return { status: 0, stdout: '{"address":"t999","name":"saga-w-test"}', stderr: '' };
  } });
  assert.throws(() => cli.run(command(sample)), /NAME_IN_USE/);
  assert.equal(calls.some(argv => argv[1] === 'connect' || argv[1] === 'kill'), false);
  assert.throws(() => cli.run({ ...command(sample), flags: ['--on', 'remote'] }), /FLAGS_UNSUPPORTED/);
});

test('sent true and started false accepts input once and leaves submission to existing runner nudge', () => {
  let launches = 0;
  const cli = new NodeHerdrCli('hc', { run(argv, input) {
    if (argv[1] === 'templates') return templates;
    if (argv[1] === 'get') return { status: 1, stdout: '', stderr: '' };
    launches += 1;
    const request = JSON.parse(input);
    return { status: 0, stdout: JSON.stringify(response(request, { first_message: { sent: true, started: false } })), stderr: '' };
  } });
  assert.equal(cli.run(command(sample)).address, 't123');
  assert.equal(launches, 1);
});

test('pipe error, early close, missing stream and timeout report failure once', async () => {
  for (const kind of ['error', 'close', 'missing', 'timeout']) {
    let calls = 0;
    const sink = kind === 'missing' ? null : new Writable({ write(_c, _e, callback) {
      if (kind === 'error') callback(new Error('private payload'));
      if (kind === 'close') this.destroy();
    } });
    const keepAlive = setInterval(() => {}, 10);
    await new Promise(resolve => deliverWorkerContract(sink, sample, error => {
      assert.match(error.message, /WORKER_CONTRACT_PIPE_FAILED/); calls += 1; resolve();
    }, 20));
    clearInterval(keepAlive); sink?.destroy();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
  }
});

test('real dummy process timeout and closed stdin are transport errors', t => {
  const root = fixture(t);
  const receiver = path.join(root, 'idle.mjs');
  writeFileSync(receiver, 'setInterval(() => {}, 1000);');
  assert.ok(defaultHerdrCommandRunner(100)([process.execPath, receiver], sample.repeat(32768)).error);
  writeFileSync(receiver, 'process.exit(0);');
  assert.ok(defaultHerdrCommandRunner(1000)([process.execPath, receiver], sample.repeat(32768)).error);
  writeFileSync(receiver, "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('x'.repeat(2*1024*1024))); ");
  assert.ok(defaultHerdrCommandRunner(1000)([process.execPath, receiver], sample).error);
});

test('missing or invalid template never sends a contract to a direct program', () => {
  const calls = [];
  const cli = new NodeHerdrCli('hc', { run(argv) {
    calls.push(argv); return { status: 0, stdout: '{"templates":[]}', stderr: '' };
  } });
  assert.throws(() => cli.run(command(sample)), /TEMPLATE_UNAVAILABLE/);
  assert.deepEqual(calls, [['hc', 'templates', '--json']]);
});
