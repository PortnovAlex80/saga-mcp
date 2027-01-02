import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import Database from 'better-sqlite3';

import {
  createReviewVerdictCheckProvider,
  resetReviewOutcomeKeyReaders,
  reviewVerdictDefinitionWithOutcomeDecisions,
  validateReviewOutcomeDecisions,
} from '../../dist/process-modules/application/review-verdict-check-provider.js';
import { serializeWorkplaceRef } from '../../dist/process-modules/domain/workplace/workplace-ref.js';
import { decodeCheckDiagnostic } from '../../dist/process-modules/domain/workplace/check-diagnostic.js';
import { sha256Hex } from '../../dist/shared/canonical-json.js';

// Composition review: the reviewer states, per accepted outcome, whether the
// result can be reconstructed from the reviewed material alone. The gate
// demands one decision per outcome and routes an unsupported link to its
// owner. Abstract outcomes only — no workshop names.

const WORKPLACE = {
  processRunId: 1,
  moduleRef: 'unit@1.0.0',
  productionCellId: 'cell-x',
  workKey: 'item-1',
};
const WORKPLACE_REF = serializeWorkplaceRef(WORKPLACE);
const SUBJECT = 'candidate-set/subject';
const EXPECTED = ['result-a', 'result-b'];

const decision = (outcome_key, rest) => ({ outcome_key, grounds: 'traced start to finish', ...rest });

beforeEach(() => resetReviewOutcomeKeyReaders());

function fixture(payload, { expected = EXPECTED, workplace = WORKPLACE, reader } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, workplace_ref TEXT, metadata TEXT);
    CREATE TABLE factory_accepted_authority_head (
      workplace_ref TEXT PRIMARY KEY,
      accepted_author_candidate_set_ref TEXT NOT NULL,
      accepted_author_task_id TEXT
    );
    CREATE TABLE factory_managed_node_submissions (
      id INTEGER PRIMARY KEY, schema_version TEXT,
      payload_snapshot TEXT, content_hash TEXT
    );
  `);
  const digest = sha256Hex(payload);
  db.prepare('INSERT INTO factory_managed_node_submissions VALUES (1, ?, ?, ?)')
    .run('factory.review-verdict.v1', JSON.stringify(payload), digest);
  const candidateSets = {
    read(ref) {
      if (ref !== 'candidate-set/review') return null;
      return {
        candidateSetRef: ref, role: 'reviewer', subjectCandidateSetRef: SUBJECT, workplaceRef: workplace,
        members: [{ productRef: { schemaId: 'factory.review-verdict.v1', ref: 'managed-node-submission:1', digest } }],
      };
    },
  };
  const outcomeDecisions = reader
    ? { expectedOutcomeKeys: reader }
    : expected === null ? undefined : { expectedOutcomeKeys: () => expected };
  return { db, candidateSets, outcomeDecisions };
}

function run(payload, parameters = {}, options = {}) {
  const { db, candidateSets, outcomeDecisions } = fixture(payload, options);
  const provider = createReviewVerdictCheckProvider({ db, candidateSets, ...(outcomeDecisions ? { outcomeDecisions } : {}) });
  return provider.run({
    subjectCandidateSetRef: SUBJECT,
    parameters: { assessmentCandidateSetRefs: ['candidate-set/review'], ...parameters },
  });
}

const decoded = result => (result.evidenceRefs ?? []).map(ref => decodeCheckDiagnostic(ref));

test('approved with a reconstructable decision per outcome passes and records the grounds', () => {
  const result = run({
    subject_candidate_set_ref: SUBJECT,
    verdict: 'approved',
    findings: [],
    outcome_decisions: [
      decision('result-a', { decision: 'reconstructable' }),
      decision('result-b', { decision: 'reconstructable', grounds: 'one branch only' }),
    ],
  }, { requireOutcomeDecisions: true });
  assert.equal(result.outcome, 'passed');
  assert.deepEqual(decoded(result).map(d => [d.code, d.message]), [
    ['outcome-decision:result-a', 'traced start to finish'],
    ['outcome-decision:result-b', 'one branch only'],
  ]);
});

test('approved with an unsupported outcome is a change request addressed to the owner', () => {
  const payload = {
    subject_candidate_set_ref: SUBJECT,
    verdict: 'approved',
    findings: [],
    outcome_decisions: [
      decision('result-a', { decision: 'reconstructable' }),
      decision('result-b', { decision: 'missing-link', owner: 'scenario-map', first_unsupported_link: 'result-b/b-open-report', grounds: 'nothing produces the transactions it reads' }),
    ],
  };
  const failed = run(payload, { requireOutcomeDecisions: true });
  assert.equal(failed.outcome, 'failed');
  const [finding] = decoded(failed);
  assert.equal(finding.code, 'review-finding-1');
  assert.equal(finding.subjectRef, 'scenario-map');
  assert.match(finding.message, /result-b: nothing produces the transactions it reads \(first unsupported link: result-b\/b-open-report\)/);

  // A routing gate seals the same verdict for the kernel router, which reads
  // the verdict product itself (as it already does for plain findings).
  assert.equal(run(payload, { requireOutcomeDecisions: true, routePlanningDefects: true }), 'passed');
});

test('a missing decision is indeterminate evidence about the review itself, not about the product', () => {
  const result = run({
    subject_candidate_set_ref: SUBJECT,
    verdict: 'approved',
    findings: [],
    outcome_decisions: [decision('result-a', { decision: 'reconstructable' })],
  }, { requireOutcomeDecisions: true });
  assert.equal(result.outcome, 'error');
  assert.equal(decoded(result)[0].code, 'review-outcome-decision-missing');
  assert.match(decoded(result)[0].message, /missing: result-b/);
});

test('decisions cannot be demanded when the accepted outcome map is unavailable', () => {
  const result = run({
    subject_candidate_set_ref: SUBJECT,
    verdict: 'approved',
    findings: [],
    outcome_decisions: EXPECTED.map(key => decision(key, { decision: 'reconstructable' })),
  }, { requireOutcomeDecisions: true }, { expected: null });
  assert.equal(result.outcome, 'error');
  assert.equal(decoded(result)[0].code, 'review-outcome-decisions-unavailable');
});

test('without the requirement the verdict behaves exactly as before', () => {
  assert.equal(run({ subject_candidate_set_ref: SUBJECT, verdict: 'approved', findings: [] }), 'passed');
  const malformed = run({ subject_candidate_set_ref: SUBJECT, verdict: 'approved', findings: [], outcome_decisions: [{ outcome_key: 'result-a' }] });
  assert.equal(malformed, 'unknown');
});

test('baseline routing seals use-case/product-owned findings for the kernel router', () => {
  // The amendment review's kernel consumer (bind-architecture-amendment)
  // routes the verdict through routePlanningVerdict, whose baseline class
  // list already includes use-case/product; the gate must seal the same
  // classes instead of dying as a planner-repair loop.
  const withSubjectRef = subjectRef => ({
    subject_candidate_set_ref: SUBJECT,
    verdict: 'changes_requested',
    findings: [{ message: 'the obligation is lost', subjectRef }],
  });
  assert.equal(run(withSubjectRef('use-case:UC-3'), { routeBaselineDefects: true }), 'passed');
  assert.equal(run(withSubjectRef('product:PRD'), { routeBaselineDefects: true }), 'passed');
  // A non-routable class is still a local gate failure.
  const nonRoutable = run(withSubjectRef('plan:task-1'), { routeBaselineDefects: true });
  assert.equal(nonRoutable.outcome, 'failed');
  assert.equal(decoded(nonRoutable)[0].subjectRef, 'plan:task-1');
});

test('planning routing seals baseline-owned (use-case/product) findings for the kernel router', () => {
  // The gate's routable class list must mirror the kernel's
  // routePlanningVerdict: use-case/product findings are accepted baseline
  // material (a baseline stop), never a planning-local failure.
  const withSubjectRef = subjectRef => ({
    subject_candidate_set_ref: SUBJECT,
    verdict: 'changes_requested',
    findings: [{ message: 'the obligation is lost', subjectRef }],
  });
  assert.equal(run(withSubjectRef('use-case:UC-3'), { routePlanningDefects: true }), 'passed');
  assert.equal(run(withSubjectRef('product:PRD'), { routePlanningDefects: true }), 'passed');
  assert.equal(run(withSubjectRef('use-case'), { routePlanningDefects: true }), 'passed');
  assert.equal(run(withSubjectRef('product'), { routePlanningDefects: true }), 'passed');
  // A non-routable class is still a local gate failure.
  const nonRoutable = run(withSubjectRef('plan:task-1'), { routePlanningDefects: true });
  assert.equal(nonRoutable.outcome, 'failed');
  assert.equal(decoded(nonRoutable)[0].subjectRef, 'plan:task-1');
});

test('changes_requested keeps both the findings and the decision findings', () => {
  const result = run({
    subject_candidate_set_ref: SUBJECT,
    verdict: 'changes_requested',
    findings: ['the plan has no owner for the entry point'],
    outcome_decisions: [
      decision('result-a', { decision: 'missing-link', grounds: 'no entry owner' }),
      decision('result-b', { decision: 'reconstructable' }),
    ],
  }, { requireOutcomeDecisions: true });
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(decoded(result).map(d => d.code), ['review-finding-1', 'review-finding-2']);
  assert.match(decoded(result)[1].message, /^result-a: no entry owner$/);
});

test('payload-contract helper rejects malformed or repeated decisions and accepts absence', () => {
  assert.deepEqual(validateReviewOutcomeDecisions({}), []);
  assert.deepEqual(validateReviewOutcomeDecisions({ verdict: 'approved' }), []);
  assert.equal(validateReviewOutcomeDecisions({ outcome_decisions: 'yes' }).length, 1);
  assert.equal(validateReviewOutcomeDecisions({ outcome_decisions: [{ outcome_key: 'a' }] }).length, 1);
  assert.equal(validateReviewOutcomeDecisions({
    outcome_decisions: [decision('a', { decision: 'reconstructable' }), decision('a', { decision: 'reconstructable' })],
  }).length, 1);
  const definition = reviewVerdictDefinitionWithOutcomeDecisions({ required: ['verdict'] });
  assert.equal(definition.outcome_decisions, 'optional-array-of-outcome-decision-objects');
  assert.deepEqual(definition.required, ['verdict']);
});

test('a module that registers later still contributes its reader: the one registered instance consults every module', () => {
  const devWorkplace = { ...WORKPLACE, productionCellId: 'dev-cell' };
  const devWorkplaceRef = serializeWorkplaceRef(devWorkplace);
  const approved = { subject_candidate_set_ref: SUBJECT, verdict: 'approved', findings: [], outcome_decisions: [] };
  // The first module's reader knows nothing about the second module's workplace.
  const registered = createReviewVerdictCheckProvider(
    fixture(approved, { workplace: devWorkplace, reader: () => null }),
  );
  // The second module creates the same provider later with its own reader; the
  // factory keeps the first instance.
  createReviewVerdictCheckProvider(
    fixture(approved, { workplace: devWorkplace, reader: ({ workplaceRef }) => (workplaceRef === devWorkplaceRef ? EXPECTED : null) }),
  );
  const result = registered.run({
    subjectCandidateSetRef: SUBJECT,
    parameters: { assessmentCandidateSetRefs: ['candidate-set/review'], requireOutcomeDecisions: true },
  });
  // The second module's reader named the outcomes, so the absent decisions are
  // indeterminate evidence about the review — not an unavailable map.
  assert.equal(result.outcome, 'error');
  assert.equal(decoded(result)[0].code, 'review-outcome-decision-missing');
});

test('a contract written before the map existed demands nothing; an unreadable map still does', () => {
  const approved = { subject_candidate_set_ref: SUBJECT, verdict: 'approved', findings: [], outcome_decisions: [] };
  // "No accepted outcome map for this contract" is a definitive answer: the
  // verdict stands on its findings even though the plan demands decisions.
  const legacy = createReviewVerdictCheckProvider(fixture(approved, { reader: () => undefined }));
  assert.equal(legacy.run({
    subjectCandidateSetRef: SUBJECT,
    parameters: { assessmentCandidateSetRefs: ['candidate-set/review'], requireOutcomeDecisions: true },
  }), 'passed');
  // A reader that throws knows nothing: the next one is asked, then "unavailable".
  resetReviewOutcomeKeyReaders();
  const broken = createReviewVerdictCheckProvider(fixture(approved, { reader: () => { throw new Error('boom'); } }));
  assert.equal(broken.run({
    subjectCandidateSetRef: SUBJECT,
    parameters: { assessmentCandidateSetRefs: ['candidate-set/review'], requireOutcomeDecisions: true },
  }).outcome, 'error');
});
