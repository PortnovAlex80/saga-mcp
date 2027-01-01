// Isolated production-cell drive. Only worker inference is scripted.
import assert from 'node:assert/strict';
import { bootstrapFreshHarness, driveFreshHarness } from '../../dist/factory-e2e/fresh-harness.js';
import { getDb } from '../../dist/db.js';
import { readFileSync } from 'node:fs';
import { prepareDevelopmentWorkspaceTemplate } from '../../dist/modules/development/application/development-workspace-preparation.js';
import { createScriptedObserver } from './scripted-inference.mjs';
import { buildHarnessComposition } from './harness-composition.mjs';
import { W9_HAPPY_HANDLERS } from './w9-happy-handlers.mjs';
import { readAcceptedCoverage } from '../../dist/modules/development/application/development-accepted-coverage.js';

const mode = process.argv[2] ?? 'approved';
const moduleRef = 'solution-development@1.8.0';
const observer = createScriptedObserver();
const observed = { passes: [], reviews: [], amendments: 0, resumed: 0, planLinkInjected: false };
const record = value => value && typeof value === 'object' && !Array.isArray(value);
function findCase(value) {
  if (!value || typeof value !== 'object') return null;
  if (value.schemaVersion === 'factory.development-case.v1') return value;
  for (const child of Object.values(value)) { const found = findCase(child); if (found) return found; }
  return null;
}
function bindings(meta) {
  const input = meta.process_node_input;
  return record(input?.bindings) ? input.bindings : {};
}
function done(handlers, assignment) {
  handlers.worker_done({ task_id: Number(assignment.taskId), worker_id: assignment.workerId,
    execution_id: assignment.workerExecutionId, result: 'scripted planning conformance' });
  return { kind: 'worker-done-accepted' };
}
function review({ handlers, assignment, meta, db }) {
  const author = handlers.candidate_read({ workplace_ref: meta.workplaceRef, role: 'author' });
  const pass = Number(String(meta.workKey).replace('pass-', ''));
  assert.ok(Number.isInteger(pass) && pass >= 1 && pass <= 5);
  observed.passes.push(pass);
  const input = bindings(meta);
  if (pass > 1) {
    assert.ok(input.previousPlan && input.previousScenarioMap && input.reviewFeedback?.length);
    assert.ok(input.reviewProductRef && input.acceptedCoverage?.sources.length);
    const receiptId = Number(input.reviewProductRef.ref.split(':').at(-1));
    const receipt = db.prepare('SELECT content_hash FROM factory_managed_node_submissions WHERE id=?').get(receiptId);
    assert.equal(receipt.content_hash, input.reviewProductRef.digest);
    for (const [profile, name, expected] of [
      ['development-task-graph-planner', 'task-graph-submit-call-template.json', input.previousPlan],
      ['development-scenario-analyst', 'scenario-map-submit-call-template.json', input.previousScenarioMap],
    ]) {
      const sourceContent = readFileSync(new URL('../../src/process-modules/modules/development/package/resources/' + name, import.meta.url), 'utf8');
      const draft = prepareDevelopmentWorkspaceTemplate({ profile: { id: profile },
        task: { metadata: { process_node_input: { bindings: input } } },
        materializedName: name.replace('-template', ''), sourceContent, currentContent: sourceContent, isFresh: true });
      assert.deepEqual(JSON.parse(draft).content, expected);
    }
    if (mode === 'architecture') assert.ok(input.architectureAmendments?.length);
    observed.resumed++;
  }
  const changes = mode === 'exhaust-scenario' || mode === 'exhaust-architecture'
    || ((mode === 'scenario' || mode === 'architecture') && pass === 1);
  const target = mode.includes('architecture') ? 'architecture:component' : 'scenario-map:UC-1';
  // Composition review: one decision per accepted outcome of the accepted
  // OUTCOME MAP (bound in the planning input's acceptedCoverage). The
  // plan-link mode injects a missing-link decision on the FIRST review: an
  // approved verdict naming an unsupported outcome is an ordinary change
  // request addressed to the owner of the link — the gate converts it into a
  // blocking finding owned by 'plan', the plan is NOT materialized, and the
  // planner repairs its own proposal before the clean approval.
  const outcomes = Array.isArray(input.acceptedCoverage?.outcomeMap?.outcomes)
    ? input.acceptedCoverage.outcomeMap.outcomes : [];
  const decisions = outcomes.map(outcome => ({
    outcome_key: outcome.key, decision: 'reconstructable',
    grounds: 'scripted reconstruction traced the accepted start through the plan to the observable end',
  }));
  if (mode === 'plan-link' && observed.reviews.length === 0) {
    observed.planLinkInjected = true;
    decisions.push({ outcome_key: outcomes[0]?.key ?? 'whole-result', decision: 'missing-link', owner: 'plan',
      grounds: 'no implementation item assembles the promised entry point',
      first_unsupported_link: 'plan/assemble' });
  }
  const verdict = { verdict: changes ? 'changes_requested' : 'approved',
    findings: changes ? [{ message: 'Missing transition and observable outcome', subjectRef: target }] : [],
    outcome_decisions: decisions,
    subject_candidate_set_ref: author.candidate_set_ref };
  observed.reviews.push(author.candidate_set_ref);
  handlers.product_submit({ schema: 'factory.review-verdict.v1', content: verdict });
  return done(handlers, assignment);
}
function architecture({ handlers, assignment, meta }) {
  const input = bindings(meta);
  assert.ok(input.baseSrsContent && input.srs?.hash && input.reviewFeedback?.length);
  const history = input.architectureAmendments ?? [];
  handlers.product_submit({ schema: 'factory.architecture-amendment.v1', content: {
    schemaVersion: 'factory.architecture-amendment.v1', baseSrsHash: input.srs.hash,
    previousAmendmentHash: history.at(-1)?.reference.hash ?? null,
    addressedFindings: input.reviewFeedback.filter(f => f.subjectRef?.startsWith('architecture')).map(f => f.subjectRef),
    decisions: [{ key: 'transition', detail: 'Connect the supplier to the consumer at the required transition',
      affectedRefs: ['component'] }],
  } });
  observed.amendments++;
  return done(handlers, assignment);
}
const handlers = { ...W9_HAPPY_HANDLERS,
  ...(mode.startsWith('uncovered') ? { [`${moduleRef}/analyse-scenarios/author/*`]: ({ handlers, assignment, meta, db }) => {
    const c = findCase(meta);
    const coverage = readAcceptedCoverage(db, c);
    const steps = c.acceptanceCriteria.map(ac => ({ key: 'step-' + ac.artifactId,
      scenario: 'workflow', action: 'perform action', expected: 'observe result',
      participants: ['user', 'system'], acceptanceCriterionIds: [ac.artifactId],
      sourceRefs: coverage.sources.filter(s => s.kind !== (mode === 'uncovered-uc' ? 'use-case' : 'goal')
        && s.acceptanceCriterionIds.includes(ac.artifactId)).map(s => s.key) }));
    handlers.product_submit({ schema: 'factory.scenario-map.v1', content: { schemaVersion: 'factory.scenario-map.v1', steps } });
    return done(handlers, assignment);
  } } : {}),
  [`${moduleRef}/plan-task-graph/reviewer/*`]: review,
  ...Object.fromEntries(['implement-work-items', 'verify-acceptance'].map(node => [
    `${moduleRef}/${node}/author/*`, args => {
      const item = args.meta.cell_input_item;
      assert.ok(item?.scenarioSteps?.length, node + ' receives scenario steps');
      if (node === 'verify-acceptance') assert.ok(item.checkPlan);
      if (mode === 'architecture') assert.ok(item.architectureAmendments?.length);
      return W9_HAPPY_HANDLERS[`${moduleRef}/${node}/author/*`](args);
    },
  ])),
  [`${moduleRef}/revise-architecture/author/*`]: architecture,
  [`${moduleRef}/revise-architecture/reviewer/*`]: ({ handlers, assignment, meta }) => {
    const author = handlers.candidate_read({ workplace_ref: meta.workplaceRef, role: 'author' });
    handlers.product_submit({ schema: 'factory.review-verdict.v1', content: {
      verdict: 'approved', findings: [], subject_candidate_set_ref: author.candidate_set_ref,
    } });
    return done(handlers, assignment);
  },
};
const bootstrap = await bootstrapFreshHarness({ repoRoot: process.cwd(), concurrencyCap: 2,
  idea: 'Isolated planning conformance ' + mode });
try {
  bootstrap.assertNoAuthorityWritesYet();
  const composition = buildHarnessComposition({ observer, repoPath: bootstrap.repoPath,
    sagaRepoRoot: bootstrap.sagaRepoRoot, handlers });
  const result = await driveFreshHarness({ bootstrap, composition, scenarioConcurrencyCap: 2,
    maxCycles: 240, pollMs: 5, maxEmptyDispatchStreak: 10, scriptedObserver: observer });
  const db = getDb();
  const runs = db.prepare("SELECT id,status,local_outcome FROM factory_process_runs WHERE module_name='solution-development'").all();
  assert.equal(runs.length, 1);
  const graph = db.prepare("SELECT payload_snapshot FROM factory_process_products WHERE process_run_id=? AND product_kind='development.task-graph'").get(runs[0].id);
  const stops = db.prepare('SELECT rationale FROM factory_process_outcome_certificates WHERE process_run_id=?').all(runs[0].id);

  const decisions = db.prepare("SELECT subject_candidate_set_ref,assessment_candidate_set_refs FROM factory_gate_decisions WHERE workplace_ref LIKE '%solution-development@1.8.0/development-plan-task-graph/%' AND gate_phase='final'").all();
  if (process.env.DRIVE_DEBUG) console.log(JSON.stringify({ decisionCount: decisions.length, observed, sample: decisions.slice(0, 2) }, null, 1));
  // plan-link: the planner resubmits byte-identical work, so both review
  // passes seal the SAME content-addressed author set and the final gate
  // dedupes to one decision row. The load-bearing assertions are below.
  assert.ok(mode === 'plan-link'
    ? decisions.length >= 1
    : decisions.length >= observed.passes.length);
  if (mode !== 'plan-link') {
    // plan-link intentionally reviews a repaired candidate whose scripted
    // content is unchanged, so the author candidate set (and its review
    // subject) legitimately repeats.
    assert.equal(new Set(observed.reviews).size, observed.reviews.length);
  }
  for (const decision of decisions) {
    const refs = JSON.parse(decision.assessment_candidate_set_refs);
    assert.ok(refs.length);
    for (const ref of refs) {
      const reviewer = db.prepare('SELECT subject_candidate_set_ref FROM factory_candidate_sets WHERE candidate_set_ref=?').get(ref);
      assert.equal(reviewer.subject_candidate_set_ref, decision.subject_candidate_set_ref);
    }
  }
  if (mode.startsWith('uncovered')) {
    assert.equal(graph, undefined);
    assert.equal(observed.passes.length, 0);
    const checks = db.prepare("SELECT evidence_refs FROM factory_check_receipts WHERE provider_id='development.scenario-map-baseline.v1' AND outcome='failed'").all();
    const diagnostics = checks.flatMap(row => JSON.parse(row.evidence_refs).map(ref =>
      JSON.parse(Buffer.from(ref.split('/').at(-1), 'base64url').toString('utf8'))));
    assert.ok(diagnostics.some(d => d.message.includes(mode === 'uncovered-uc' ? 'use-case' : 'goal')));
  } else if (mode.startsWith('exhaust-')) {
    assert.deepEqual(observed.passes, [1, 2, 3, 4, 5]);
    assert.equal(graph, undefined);
    const text = JSON.stringify(stops);
    assert.ok(text.includes('Five planning passes exhausted'), text);
    assert.ok(text.includes(mode === 'exhaust-architecture' ? 'architecture' : 'scenario-map'), text);
  } else {
    assert.equal(runs[0].local_outcome, 'verified', JSON.stringify({ runs, observed, terminal: result.terminalReason }));
    assert.ok(graph);
    const snapshot = JSON.parse(graph.payload_snapshot);
    assert.ok(snapshot.scenarioMap?.steps.length);
    if (mode === 'architecture') assert.ok(snapshot.architectureAmendments?.length);
    if (mode === 'plan-link') {
      // The plan-linked change request went to the planner, the repaired
      // candidate was approved, and the plan materialized.
      assert.equal(observed.planLinkInjected, true);
      assert.ok(observed.reviews.length >= 2, JSON.stringify(observed));
      assert.deepEqual([...new Set(observed.passes)], [1]);
    } else {
      assert.deepEqual(observed.passes, mode === 'approved' ? [1] : [1, 2]);
    }
  }
  console.log(JSON.stringify({ mode, observed, outcome: runs[0].local_outcome, graph: Boolean(graph) }));
} finally { bootstrap.cleanup(); }
