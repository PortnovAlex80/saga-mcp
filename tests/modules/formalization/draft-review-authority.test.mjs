import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { SCHEMA_SQL } from '../../../dist/schema.js';
import { sha256Hex } from '../../../dist/shared/canonical-json.js';
import { serializeWorkplaceRef } from '../../../dist/process-modules/domain/workplace/workplace-ref.js';
import { SqliteWorkplaceRepository } from '../../../dist/infrastructure/workplace/sqlite-workplace-repository.js';
import { SqliteWorkplaceProductionRevisionRepository } from '../../../dist/infrastructure/workplace/sqlite-workplace-production-revision-repository.js';
import { SqliteCandidateSetRepository } from '../../../dist/infrastructure/workplace/sqlite-candidate-set-repository.js';
import { SqliteSealedProductMaterialRepository } from '../../../dist/infrastructure/workplace/sqlite-sealed-product-material-repository.js';
import { assembleRevision, buildContribution } from '../../../dist/process-modules/domain/workplace/workplace-production-revision.js';
import { readExactArtifactContent } from '../../../dist/modules/formalization/index.js';
import { readReviewOutcomeMap, readAcceptedOutcomeMapArtifact, uniqueOutcomeMapTip } from '../../../dist/modules/formalization/infrastructure/read-accepted-outcome-map.js';
import { createFormalizationOutcomeDecisionsHook } from '../../../dist/modules/formalization/application/outcome-decisions-hook.js';
import { createOutcomeAvailabilityCheckProvider, OUTCOME_AVAILABILITY_CHECK_REF } from '../../../dist/modules/formalization/application/outcome-availability-check-provider.js';
import { createFormalizationAcceptProductsEffect } from '../../../dist/modules/formalization/application/formalization-accept-products-effect.js';
import { createReviewVerdictCheckProvider, resetReviewOutcomeKeyReaders } from '../../../dist/process-modules/application/review-verdict-check-provider.js';
import { SqliteGateRepository } from '../../../dist/infrastructure/workplace/sqlite-gate-repository.js';
import { driveGateRun } from '../../../dist/process-modules/application/gate-run-driver.js';
import { FactoryCheckProviderRegistry, buildCheckPlan } from '../../../dist/process-modules/application/standard-check-providers.js';
import { decodeCheckDiagnostic } from '../../../dist/process-modules/domain/workplace/check-diagnostic.js';
import { formalizationProcessModule } from '../../../dist/process-modules/modules/formalization/formalization-process-module.js';
import { formalizationRevisionProcessModule } from '../../../dist/process-modules/modules/formalization/formalization-revision-process-module.js';

const moduleRef = 'solution-formalization@1.1.0';
const digest = text => createHash('sha256').update(text).digest('hex');
function map(key, parentArtifactId) {
  return {
    schemaVersion: 'factory.outcome-map.v1', parentArtifactId,
    outcomes: [{ key, source: { artifactId: 2, anchor: 'PRD-1:success-1', statement: 'Result completes.' },
      beneficiary: 'user', start: { trigger: 'request', authorizedInputs: ['request'], assumptions: [] },
      progress: [{ key: 'step', useCaseCode: 'UC-1', actor: 'user',
        requires: [{ condition: 'request', origin: 'authorized' }], produces: ['result'] }],
      finish: { observable: 'result', falsifiers: ['wrong result'] },
      wholeResultCheck: { entry: 'request', setup: ['user'], criticalHandoffs: [], expectedEnd: 'result' },
      atomicCriterionIds: [30] }],
    handoffs: [], unresolvedGaps: [],
  };
}

function reviewer(f, decisions) {
  f.db.exec('CREATE TABLE IF NOT EXISTS factory_managed_node_submissions(id INTEGER PRIMARY KEY,schema_version TEXT,payload_snapshot TEXT,content_hash TEXT)');
  const payload = { subject_candidate_set_ref: f.set.candidateSetRef, verdict: 'approved', findings: [],
    outcome_decisions: decisions };
  const hash = sha256Hex(payload);
  const id = Number(f.db.prepare('INSERT INTO factory_managed_node_submissions(schema_version,payload_snapshot,content_hash) VALUES(?,?,?)')
    .run('factory.review-verdict.v1', JSON.stringify(payload), hash).lastInsertRowid);
  const ref = { schemaId: 'factory.review-verdict.v1', ref: `managed-node-submission:${id}`, digest: hash };
  const contribution = buildContribution({ workplaceRef: serializeWorkplaceRef(f.workplace), contributorExecutionRef: 'reviewer',
    sourceAdapter: 'typed-submission', parentContributionRef: null, operations: [{
      op: 'create', memberKey: `product/${encodeURIComponent(ref.schemaId)}/0`, productRef: ref.ref,
      contentDigest: ref.digest, sourceAdapter: 'typed-submission',
    }] });
  const revision = assembleRevision({ workplaceRef: serializeWorkplaceRef(f.workplace), parent: null,
    contributions: [contribution], presenterRef: 'reviewer' });
  new SqliteWorkplaceProductionRevisionRepository(f.db).appendRevision(revision);
  return f.candidates.seal({ workplaceRef: f.workplace, productionRevisionRef: revision.revisionRef,
    role: 'reviewer', subjectCandidateSetRef: f.set.candidateSetRef,
    members: [{ productRef: ref, origin: 'produced', sourceCandidateSetRef: null }],
    candidateSetDigest: sha256Hex(ref), sealReceiptRef: 'execution-complete:reviewer', sealedAt: '2026-01-01T00:00:00Z' }).set;
}
function fixture(t, cell, schema, keys, reverse = false, module = moduleRef, allAccepted = false) {
  const dir = mkdtempSync(join(tmpdir(), 'saga-draft-review-'));
  const db = new Database(':memory:');
  const files = [];
  t.after(() => { db.close(); for (const file of files) unlinkSync(file); rmdirSync(dir); resetReviewOutcomeKeyReaders(); });
  resetReviewOutcomeKeyReaders();
  db.exec(SCHEMA_SQL);
  db.exec(`CREATE TABLE IF NOT EXISTS factory_process_runs(id INTEGER PRIMARY KEY,input_snapshot TEXT);
    CREATE TABLE IF NOT EXISTS factory_stage_runs(id INTEGER PRIMARY KEY,lifecycle_run_id INTEGER,
      process_run_id INTEGER,stage_id TEXT,attempt INTEGER DEFAULT 1);`);
  db.exec("INSERT INTO projects(id,name) VALUES(1,'synthetic'); INSERT INTO epics(id,project_id,name) VALUES(1,1,'synthetic'); INSERT INTO repositories(id,name) VALUES(1,'synthetic');");
  db.prepare('INSERT INTO project_repositories(id,project_id,repository_id,local_path) VALUES(1,1,1,?)').run(dir);
  const workplace = { processRunId: 5, moduleRef: module, productionCellId: cell, workKey: 'singleton' };
  new SqliteWorkplaceRepository(db).materialize(workplace);
  const ids = [];
  for (const [i, key] of keys.entries()) {
    const id = 100 + i;
    const content = JSON.stringify(map(key, i ? id - 1 : 2));
    const path = join(dir, `map-${id}.json`);
    writeFileSync(path, content); files.push(path);
    db.prepare(`INSERT INTO artifacts(id,project_id,epic_id,type,title,path,status,content_hash,accepted_hash,drift_state,project_repository_id)
      VALUES(?,1,1,'OUTCOME_MAP','map',?,?,?,?,?,1)`).run(id, `map-${id}.json`,
      allAccepted || i < keys.length - 1 ? 'accepted' : 'draft', digest(content),
      allAccepted || i < keys.length - 1 ? digest(content) : null, allAccepted || i < keys.length - 1 ? 'clean' : 'unknown');
    ids.push(id);
  }
  const artifacts = ids.map(id => {
    const row = db.prepare('SELECT status,content_hash FROM artifacts WHERE id=?').get(id);
    return { artifactId: id, artifactType: 'OUTCOME_MAP', artifactStatus: row.status, contentHash: row.content_hash };
  });
  if (reverse) artifacts.reverse();
  const snapshot = { schemaVersion: 'factory.workplace-production-snapshot.v3',
    workplaceRef: serializeWorkplaceRef(workplace), expectedSchemaRef: schema, artifacts, traces: [] };
  const ref = { schemaId: schema, ref: 'process-product:1', digest: sha256Hex(snapshot) };
  const sealed = new SqliteSealedProductMaterialRepository(db);
  sealed.seal({ productRef: ref, payload: snapshot });
  const contribution = buildContribution({ workplaceRef: snapshot.workplaceRef, contributorExecutionRef: 'author',
    sourceAdapter: 'typed-submission', parentContributionRef: null, operations: [{
      op: 'create', memberKey: `product/${encodeURIComponent(schema)}/0`, productRef: ref.ref,
      contentDigest: ref.digest, sourceAdapter: 'typed-submission',
    }] });
  const revision = assembleRevision({ workplaceRef: snapshot.workplaceRef, parent: null, contributions: [contribution], presenterRef: 'author' });
  new SqliteWorkplaceProductionRevisionRepository(db).appendRevision(revision);
  const candidates = new SqliteCandidateSetRepository(db);
  const { set } = candidates.seal({ workplaceRef: workplace, productionRevisionRef: revision.revisionRef,
    role: 'author', subjectCandidateSetRef: null,
    members: [{ productRef: ref, origin: 'produced', sourceCandidateSetRef: null }],
    candidateSetDigest: sha256Hex(ref), sealReceiptRef: 'execution-complete:author', sealedAt: '2026-01-01T00:00:00Z' });
  const deps = { db, candidateSets: candidates, readArtifactContent: id => readExactArtifactContent(db, id) };
  return { db, dir, workplace, ids, ref, sealed, candidates, set, deps };
}

// Reader fixture: bind the exact sealed material to a final accepted desk.
// Gate persistence is real; the pass provider stands for prior acceptance.
function bindFinalAcceptedDesk(f, workplace, artifactIds = f.ids) {
  const ref = serializeWorkplaceRef(workplace);
  new SqliteWorkplaceRepository(f.db).materialize(workplace);
  let candidate = f.set;
  if (ref !== serializeWorkplaceRef(f.workplace)) {
  const material = f.sealed.readExact(f.ref);
  const snapshot = { ...material, workplaceRef: ref,
    artifacts: material.artifacts.filter(member => artifactIds.includes(member.artifactId)) };
  const productRef = { schemaId: f.ref.schemaId, ref: `accepted:${ref}`, digest: sha256Hex(snapshot) };
  f.sealed.seal({ productRef, payload: snapshot });
  const contribution = buildContribution({ workplaceRef: ref, contributorExecutionRef: 'accepted-fixture',
    sourceAdapter: 'typed-submission', parentContributionRef: null, operations: [{
      op: 'create', memberKey: `product/${encodeURIComponent(productRef.schemaId)}/0`,
      productRef: productRef.ref, contentDigest: productRef.digest, sourceAdapter: 'typed-submission',
    }] });
  const revision = assembleRevision({ workplaceRef: ref, parent: null, contributions: [contribution], presenterRef: 'accepted-fixture' });
  new SqliteWorkplaceProductionRevisionRepository(f.db).appendRevision(revision);
  candidate = f.candidates.seal({ workplaceRef: workplace, productionRevisionRef: revision.revisionRef,
    role: 'author', subjectCandidateSetRef: null, members: [{ productRef, origin: 'produced', sourceCandidateSetRef: null }],
    candidateSetDigest: sha256Hex(productRef), sealReceiptRef: 'accepted-fixture', sealedAt: '2026-01-01T00:00:00Z' }).set;
  }
  const provider = { providerId: 'test.prior-acceptance', version: '1.0.0', providerDigest: sha256Hex('prior-acceptance') };
  const registry = new FactoryCheckProviderRegistry();
  registry.register({ ...provider, run: () => 'passed' });
  const { decision } = driveGateRun(new SqliteGateRepository(f.db), registry, {
    workplaceRef: workplace, subjectCandidateSetRef: candidate.candidateSetRef,
    assessmentCandidateSetRefs: [], checkPlan: buildCheckPlan('prior-acceptance', [provider]), gatePhase: 'final',
    expectedWorkplaceRevision: 1, gateLeaseRef: 'prior-fixture', installationDigest: 'synthetic',
    checkParameters: {}, environmentRef: null, presentationRef: 'prior-fixture',
  });
  f.db.prepare(`INSERT INTO factory_cell_final_acceptances
    (final_acceptance_ref,workplace_ref,candidate_set_ref,gate_decision_key,acceptance_digest,accepted_at)
    VALUES(?,?,?,?,?,?)`).run(`final:${ref}`, ref, candidate.candidateSetRef, decision.decisionKey,
      sha256Hex(ref), '2026-01-01T00:00:00Z');
  return candidate;
}

test('accepted author material remains reviewable; an inherited accepted tip cannot mask a missing proposal', t => {
  const f = fixture(t, 'formalization-acceptance-contract', 'factory.formalization-acceptance-bundle.v1',
    ['ancestor', 'previous'], true, moduleRef, true);
  const input = { candidateSetRef: f.set.candidateSetRef, workplace: f.workplace };
  assert.equal(readReviewOutcomeMap(f.deps, input).artifactId, f.ids.at(-1),
    'already accepted author submissions are legitimate before their final receipt');
  bindFinalAcceptedDesk(f, { ...f.workplace, processRunId: 4 });
  assert.equal(readReviewOutcomeMap(f.deps, input).artifactId, f.ids.at(-1),
    'an unrelated earlier factory start does not prevent replay of exact semantic material');
  bindFinalAcceptedDesk(f, { ...f.workplace, moduleRef: 'solution-formalization-revision@1.0.0' });
  f.db.prepare(`INSERT INTO factory_accepted_authority_head
    (workplace_ref,accepted_author_candidate_set_ref,accepted_author_gate_decision_key,revision,recorded_at)
    VALUES(?,?,?,?,?)`).run(serializeWorkplaceRef(f.workplace), f.set.candidateSetRef, 'author-gate:current', 1, '2026-01-01');
  assert.throws(() => readReviewOutcomeMap(f.deps, input), /REVIEW_OUTCOME_PROPOSAL_MISSING/,
    'current author-gate head does not turn an inherited accepted map into a proposal');
  const hook = createFormalizationOutcomeDecisionsHook({
    readReviewMap: (candidateSetRef, workplace) => readReviewOutcomeMap(f.deps, { candidateSetRef, workplace }),
    readAcceptedArchitectureMap: () => null,
  });
  const review = reviewer(f, [{ outcome_key: 'previous', decision: 'reconstructable', grounds: 'old map' }]);
  const result = createOutcomeAvailabilityCheckProvider({ candidateSets: f.candidates, outcomeDecisions: hook }).run({
    subjectCandidateSetRef: f.set.candidateSetRef, parameters: { assessmentCandidateSetRefs: [review.candidateSetRef] },
  });
  assert.equal(result.outcome, 'error');
  assert.match(decodeCheckDiagnostic(result.evidenceRefs[0]).message, /REVIEW_OUTCOME_PROPOSAL_MISSING/);
  bindFinalAcceptedDesk(f, f.workplace);
  assert.equal(readReviewOutcomeMap(f.deps, input).artifactId, f.ids.at(-1),
    'unchanged exact material accepted by this same desk remains available for re-review');
});
test('an already accepted new successor remains a proposal when only its parent is inherited', t => {
  const f = fixture(t, 'formalization-acceptance-contract', 'factory.formalization-acceptance-bundle.v1',
    ['inherited', 'proposed'], false, moduleRef, true);
  bindFinalAcceptedDesk(f, { ...f.workplace, moduleRef: 'solution-formalization-revision@1.0.0' }, [f.ids[0]]);
  assert.equal(readReviewOutcomeMap(f.deps, {
    candidateSetRef: f.set.candidateSetRef, workplace: f.workplace,
  }).artifactId, f.ids[1]);
});
test('a revision rejects the unchanged accepted tip of its authorized parent prefix', t => {
  const f = fixture(t, 'formalization-acceptance-contract', 'factory.formalization-acceptance-bundle.v1',
    ['ancestor', 'inherited'], false, 'solution-formalization-revision@1.0.0', true);
  bindFinalAcceptedDesk(f, { ...f.workplace, processRunId: 4, moduleRef });
  f.db.prepare('INSERT INTO factory_process_runs(id,input_snapshot) VALUES(5,?)').run(JSON.stringify({
    revisionRequest: { parentLifecycleRunId: 40, findings: [{ findingRef: 'finding:synthetic' }],
      correctionChain: { chainId: 'chain:synthetic', passNumber: 1, passLimit: 2 } },
  }));
  f.db.prepare(`INSERT INTO factory_stage_runs(id,lifecycle_run_id,process_run_id,stage_id)
    VALUES(1,40,4,'solution-formalization')`).run();
  assert.throws(() => readReviewOutcomeMap(f.deps, {
    candidateSetRef: f.set.candidateSetRef, workplace: f.workplace,
  }), /REVIEW_OUTCOME_PROPOSAL_MISSING/);
});
for (const [label, cell, schema, keys, reverse] of [
  ['software first draft', 'formalization-use-cases', 'factory.formalization-use-case-bundle.v1', ['checkout'], false],
  ['market research successor', 'formalization-acceptance-contract', 'factory.formalization-acceptance-bundle.v1', ['market', 'segment'], true],
]) {
  test(label + ' is reviewable before acceptance and strictly readable only afterward', t => {
    const f = fixture(t, cell, schema, keys, reverse);
    const input = { candidateSetRef: f.set.candidateSetRef, workplace: f.workplace };
    const strict = { candidateSetRef: f.set.candidateSetRef, processRunId: 5, moduleRef, productionCellId: cell };
    assert.throws(() => readAcceptedOutcomeMapArtifact(f.deps, strict), /no accepted outcome map/);
    assert.equal(readReviewOutcomeMap(f.deps, input).artifactId, f.ids.at(-1));
    assert.throws(() => readReviewOutcomeMap(f.deps, { ...input, workplace: { ...f.workplace, processRunId: 6 } }), /FOREIGN/);
    assert.throws(() => readReviewOutcomeMap(f.deps, { ...input, workplace: { ...f.workplace, productionCellId: 'formalization-use-cases', workKey: 'foreign' } }), /FOREIGN/);
    const hook = createFormalizationOutcomeDecisionsHook({
      readReviewMap: (candidateSetRef, workplace) => readReviewOutcomeMap(f.deps, { candidateSetRef, workplace }),
      readAcceptedArchitectureMap: () => null,
    });
    assert.deepEqual(hook.expectedOutcomeKeys({ workplaceRef: serializeWorkplaceRef(f.workplace),
      subjectCandidateSetRef: f.set.candidateSetRef }), [keys.at(-1)]);
    assert.equal(f.db.prepare('SELECT status FROM artifacts WHERE id=?').get(f.ids.at(-1)).status, 'draft');
    const provider = createReviewVerdictCheckProvider({ db: f.db, candidateSets: f.candidates, outcomeDecisions: hook });
    const registry = new FactoryCheckProviderRegistry();
    registry.register(provider);
    registry.register(createOutcomeAvailabilityCheckProvider({ candidateSets: f.candidates, outcomeDecisions: hook }));
    const nodeId = cell === 'formalization-use-cases' ? 'model-use-cases' : 'define-acceptance-contract';
    const planFor = module => module.flow.nodes.find(n => n.id === nodeId).cellDefinition.review.finalGate.checkPlan;
    const plan = planFor(formalizationProcessModule);
    assert.ok(planFor(formalizationRevisionProcessModule).entries.some(e => e.check.providerId === OUTCOME_AVAILABILITY_CHECK_REF.providerId));
    const repo = new SqliteGateRepository(f.db);
    let revision = 1;
    const gate = review => driveGateRun(repo, registry, {
      workplaceRef: f.workplace, subjectCandidateSetRef: f.set.candidateSetRef,
      assessmentCandidateSetRefs: [review.candidateSetRef], checkPlan: plan, gatePhase: 'final',
      expectedWorkplaceRevision: revision, gateLeaseRef: 'lease:synthetic', installationDigest: 'synthetic',
      checkParameters: {}, environmentRef: null, presentationRef: 'synthetic',
    });
    const incomplete = reviewer(f, []);
    assert.equal(gate(incomplete).decision.repairTargetRole, 'reviewer');
    const duplicate = reviewer(f, [
      { outcome_key: keys.at(-1), decision: 'reconstructable', grounds: 'Trace verified' },
      { outcome_key: keys.at(-1), decision: 'reconstructable', grounds: 'Trace verified again' },
    ]);
    assert.notEqual(gate(duplicate).decision.verdict, 'accepted');
    const complete = reviewer(f, [{ outcome_key: keys.at(-1), decision: 'reconstructable', grounds: 'Trace verified' }]);
    const path = join(f.dir, `map-${f.ids.at(-1)}.json`);
    const original = readExactArtifactContent(f.db, f.ids.at(-1));
    writeFileSync(path, 'altered');
    const stopped = gate(complete);
    assert.equal(stopped.decision.verdict, 'human_required');
    assert.equal(stopped.decision.repairTargetRole, null);
    assert.equal(gate(complete).decision.gateRunRef, stopped.decision.gateRunRef);
    writeFileSync(path, original);
    revision++;
    assert.equal(gate(complete).decision.verdict, 'accepted');
    assert.equal(f.db.prepare('SELECT status FROM artifacts WHERE id=?').get(f.ids.at(-1)).status, 'draft');
    const effect = createFormalizationAcceptProductsEffect(f.db, {
      assertPersisted: () => {}, readSealedProduct: ref => f.sealed.readExact(ref),
    });
    effect.run({ authority: { acceptedProductRefs: [f.ref] } });
    assert.equal(readAcceptedOutcomeMapArtifact(f.deps, strict).artifactId, f.ids.at(-1));
  });
}

test('lineage rejects ambiguous, disconnected and cyclic map tips', () => {
  const entry = (id, parent) => ({ artifactId: id, map: map('result', parent) });
  assert.throws(() => uniqueOutcomeMapTip([entry(1, 9), entry(2, 9)]), /AMBIGUOUS/);
  assert.throws(() => uniqueOutcomeMapTip([entry(1, 2), entry(2, 1)]), /AMBIGUOUS/);
  assert.throws(() => uniqueOutcomeMapTip([entry(1, 2), entry(2, 1), entry(3, 9)]), /DISCONNECTED/);
});

test('revision cells retain their production IDs and review their own draft', t => {
  const node = formalizationRevisionProcessModule.flow.nodes.find(n => n.id === 'define-acceptance-contract');
  const cell = node.cellDefinition.id;
  assert.equal(cell, 'formalization-acceptance-contract');
  const f = fixture(t, cell, 'factory.formalization-acceptance-bundle.v1',
    ['previous', 'new'], true, 'solution-formalization-revision@1.0.0');
  const hook = createFormalizationOutcomeDecisionsHook({
    readReviewMap: (candidateSetRef, workplace) => readReviewOutcomeMap(f.deps, { candidateSetRef, workplace }),
    readAcceptedArchitectureMap: () => null,
  });
  const provider = createReviewVerdictCheckProvider({ db: f.db, candidateSets: f.candidates, outcomeDecisions: hook });
  const review = reviewer(f, [{ outcome_key: 'new', decision: 'reconstructable', grounds: 'Trace verified' }]);
  const entry = node.cellDefinition.review.finalGate.checkPlan.entries.find(e => e.parameters.requireOutcomeDecisions);
  const result = provider.run({ subjectCandidateSetRef: f.set.candidateSetRef,
    parameters: { ...entry.parameters, assessmentCandidateSetRefs: [review.candidateSetRef] } });
  assert.equal(result.outcome, 'passed');
  assert.equal(f.db.prepare('SELECT status FROM artifacts WHERE id=?').get(f.ids.at(-1)).status, 'draft');
});
