import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { createDevelopmentOutcomeEvidenceCheckProvider } from '../../../dist/modules/development/application/development-check-providers.js';
import { DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA } from '../../../dist/modules/development/domain/development-schemas.js';
import { decodeCheckDiagnostic } from '../../../dist/process-modules/domain/workplace/check-diagnostic.js';
import { sha256Hex } from '../../../dist/shared/canonical-json.js';

// Fix C — whole-result evidence must account for EVERY required critical
// handoff: the accepted whole-result check (carried on the cell input from
// the accepted outcome map) declares which handoffs make the result count,
// and the evidence must carry one OBSERVED transfer per handoff. An empty
// transfers list never satisfies a handoff-carrying outcome.

const SUBJECT = 'candidate-set/7/solution-development@1.8.0/development-outcome-verification/w1/author';
const CANDIDATE_HASH = 'c'.repeat(64);

function outcomeEvidence(transfers) {
  return {
    schemaVersion: DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA,
    verificationItemKey: 'verify-outcome-result-a',
    outcomeKey: 'result-a',
    candidateHash: CANDIDATE_HASH,
    outcome: 'passed',
    evidence: {
      summary: 'walked the assembled candidate',
      startingInputs: ['signed-in customer'],
      actions: ['opened the entry', 'completed the flow'],
      transfers,
      finalObservation: 'receipt visible',
      discrepancies: [],
      observations: [],
      limitations: [],
    },
  };
}

function makeProvider(payload, criticalHandoffs) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE factory_managed_node_submissions (
      id INTEGER PRIMARY KEY, process_run_id INTEGER NOT NULL, task_id INTEGER,
      schema_version TEXT NOT NULL, payload_snapshot TEXT NOT NULL,
      content_hash TEXT NOT NULL, metadata TEXT NOT NULL
    );
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, metadata TEXT);
  `);
  const digest = sha256Hex(payload);
  db.prepare('INSERT INTO tasks VALUES (21, ?)').run(JSON.stringify({
    cell_input_item: {
      key: 'verify-outcome-result-a',
      outcomeKey: 'result-a',
      outcomeCheck: {
        entry: 'src/app/order.ts',
        setup: ['signed-in customer'],
        criticalHandoffs,
        expectedEnd: 'receipt visible',
      },
    },
    process_node_input: { upstream: { bindings: { candidate: { candidateHash: CANDIDATE_HASH } } } },
  }));
  db.prepare('INSERT INTO factory_managed_node_submissions VALUES (1, 7, 21, ?, ?, ?, ?)')
    .run(DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA, JSON.stringify(payload), digest, JSON.stringify({
      cell_input_item: {
        key: 'verify-outcome-result-a',
        outcomeKey: 'result-a',
        outcomeCheck: {
          entry: 'src/app/order.ts',
          setup: ['signed-in customer'],
          criticalHandoffs,
          expectedEnd: 'receipt visible',
        },
      },
      process_node_input: { upstream: { bindings: { candidate: { candidateHash: CANDIDATE_HASH } } } },
    }));
  const provider = createDevelopmentOutcomeEvidenceCheckProvider({
    db,
    candidateSets: { read: () => ({
      role: 'author',
      workplaceRef: { processRunId: 7 },
      members: [{ productRef: { schemaId: DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA, ref: 'managed-node-submission:1', digest } }],
    }) },
  });
  return provider;
}

const run = (provider) => provider.run({
  subjectCandidateSetRef: SUBJECT,
  parameters: { processRunId: 7 },
});

const diagnosticsOf = result => {
  assert.equal(typeof result, 'object', 'result carries evidence');
  return (result.evidenceRefs ?? []).map(decodeCheckDiagnostic).filter(Boolean);
};

test('red case: an empty transfers list cannot satisfy an outcome with critical handoffs', () => {
  const provider = makeProvider(outcomeEvidence([]), ['h-order', 'h-receipt']);
  const result = run(provider);
  const diagnostics = diagnosticsOf(result);
  assert.ok(diagnostics.some(d => d.code === 'outcome-evidence-handoff-missing'
    && /missing: h-order, h-receipt/.test(d.message)), JSON.stringify(diagnostics));
});

test('partial coverage is rejected: every required handoff must be observed', () => {
  const provider = makeProvider(outcomeEvidence([
    { handoffKey: 'h-order', observation: 'the order transferred with the same id' },
  ]), ['h-order', 'h-receipt']);
  const result = run(provider);
  const diagnostics = diagnosticsOf(result);
  assert.ok(diagnostics.some(d => d.code === 'outcome-evidence-handoff-missing'
    && /missing: h-receipt/.test(d.message)), JSON.stringify(diagnostics));
});

test('paired green case: one observed transfer per required handoff passes the gate', () => {
  const provider = makeProvider(outcomeEvidence([
    { handoffKey: 'h-order', observation: 'the order transferred with the same id' },
    { handoffKey: 'h-receipt', observation: 'the receipt rendered the paid order' },
  ]), ['h-order', 'h-receipt']);
  assert.equal(run(provider), 'passed');
});

test('an outcome whose whole-result check names no handoff needs no transfers', () => {
  const provider = makeProvider(outcomeEvidence([]), []);
  assert.equal(run(provider), 'passed');
});
