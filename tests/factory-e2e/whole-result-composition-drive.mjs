// tests/factory-e2e/whole-result-composition-drive.mjs
//
// One composition proof mode per process (see composition-handlers.mjs):
//
//   node whole-result-composition-drive.mjs <mode> [order|research]
//
// The whole lifecycle runs from the napkin idea through the REAL workshops
// with the REAL persisted Formalization certificate as Development's input;
// only worker inference is scripted. Each mode ends with assertions on the
// DURABLE evidence: process outcome, executed journey receipt, settlement
// reason codes, plan-level refusal texts, and the materials a revised
// planning pass inherited.

import assert from 'node:assert/strict';
import { bootstrapFreshHarness, driveFreshHarness } from '../../dist/factory-e2e/fresh-harness.js';
import { getDb } from '../../dist/db.js';
import { createScriptedObserver } from './scripted-inference.mjs';
import { buildHarnessComposition } from './harness-composition.mjs';
import { FIXTURES, buildCompositionHandlers } from './composition-handlers.mjs';

const mode = process.argv[2] ?? 'connected';
const fixture = FIXTURES[process.argv[3] ?? 'order'];
assert.ok(fixture, 'unknown fixture ' + process.argv[3]);

const outcomeKey = fixture.outcome.key;
const handoff = fixture.outcome.handoffs[0];
const ownerCode = fixture.assembly;
const [supplierCode] = fixture.acs.map(ac => ac.code).filter(code => code !== ownerCode);
const PLAN_MODES = ['no-assembly-owner', 'no-handoff-supplier', 'owner-ignores-supplier'];

const observer = createScriptedObserver();
const observed = { passes: [], reviews: [], resumed: [] };
const bootstrap = await bootstrapFreshHarness({ repoRoot: process.cwd(), concurrencyCap: 2,
  idea: fixture.idea + ' — ' + mode });
try {
  bootstrap.assertNoAuthorityWritesYet();
  const composition = buildHarnessComposition({ observer, repoPath: bootstrap.repoPath,
    sagaRepoRoot: bootstrap.sagaRepoRoot,
    handlers: buildCompositionHandlers(mode, fixture, observed) });
  // A scripted planner that never repairs is re-dispatched with its refusal
  // until the cell's budget is spent and requeued; the refusal is durable
  // from the first gate, so the plan modes need only a bounded drive.
  const result = await driveFreshHarness({ bootstrap, composition, scenarioConcurrencyCap: 2,
    maxCycles: PLAN_MODES.includes(mode) ? 120 : 240, pollMs: 5, maxEmptyDispatchStreak: 10, scriptedObserver: observer });
  const db = getDb();
  const runs = db.prepare("SELECT id,status,local_outcome FROM factory_process_runs WHERE module_name='solution-development'").all();
  if (runs.length !== 1 || process.env.COMPOSITION_DRIVE_DIAGNOSTICS) {
    console.error('[composition-drive diagnostics]\n' + diagnose(db, result));
  }
  assert.equal(runs.length, 1, 'exactly one Development ProcessRun');
  const run = runs[0];
  const acId = code => db.prepare('SELECT id FROM artifacts WHERE code=?').get(code).id;
  const owner = 'impl-' + acId(ownerCode);
  const supplier = 'impl-' + acId(supplierCode);
  const certificates = db.prepare('SELECT decision, reason_codes, rationale FROM factory_process_outcome_certificates WHERE process_run_id=?').all(run.id);
  const certificateText = certificates.map(row => `${row.decision} ${row.reason_codes} ${row.rationale}`).join('\n');
  // Durable evidence of the whole-result authorities.
  const journey = db.prepare(
    `SELECT outcome, evidence_refs FROM factory_check_receipts
      WHERE provider_id='factory.development-journey.v1' ORDER BY check_receipt_ref`,
  ).all();
  const journeyRefs = journey.flatMap(row => JSON.parse(row.evidence_refs));
  const outcomeEvidence = db.prepare(
    "SELECT payload_snapshot FROM factory_managed_node_submissions WHERE schema_version='factory.development-outcome-evidence.v1'",
  ).all().map(row => JSON.parse(row.payload_snapshot));
  const componentEvidence = db.prepare(
    "SELECT payload_snapshot FROM factory_managed_node_submissions WHERE schema_version='factory.candidate-verification-evidence-product.v2'",
  ).all().map(row => JSON.parse(row.payload_snapshot));
  const readiness = db.prepare(
    `SELECT outcome FROM factory_check_receipts
      WHERE provider_id='factory.local-runnability.v1' ORDER BY check_receipt_ref`,
  ).all().map(row => row.outcome);
  const graph = db.prepare("SELECT payload_snapshot FROM factory_process_products WHERE process_run_id=? AND product_kind='development.task-graph'").get(run.id);
  // Everything the run sealed, with check diagnostics decoded to their text.
  const diagnostics = db.prepare('SELECT provider_id, outcome, evidence_refs FROM factory_check_receipts').all()
    .flatMap(row => JSON.parse(row.evidence_refs).flatMap(ref => {
      const token = ref.split('/').at(-1);
      try { return [JSON.parse(Buffer.from(token, 'base64url').toString('utf8'))]; } catch { return []; }
    }));
  const sealed = db.prepare('SELECT payload_snapshot FROM factory_process_products WHERE process_run_id=?').all(run.id)
    .map(row => row.payload_snapshot).join('\n') + '\n' + certificateText + '\n' + JSON.stringify(diagnostics);
  const componentChecksPassed = [`verify-${acId('AC-1')}:passed`, `verify-${acId('AC-2')}:passed`];
  const summary = {
    mode, fixture: process.argv[3] ?? 'order', observed, terminal: result.terminalReason,
    outcome: run.local_outcome, status: run.status, passes: observed.passes,
    journey: journeyRefs.filter(ref => ref.startsWith('journey:')), readiness,
    componentChecks: componentEvidence.map(evidence => `${evidence.verificationItemKey}:${evidence.outcome}`),
    outcomeEvidence: outcomeEvidence.map(evidence => `${evidence.outcomeKey}:${evidence.outcome}`),
    graph: Boolean(graph),
  };
  const refusals = {
    'no-assembly-owner': `outcome ${outcomeKey} requires exactly one required implementation assembly owner (assemblesOutcomeKeys), got 0`,
    'no-handoff-supplier': `critical handoff ${handoff.id} of outcome ${outcomeKey} requires exactly one required implementation supplier (suppliesHandoffKeys), got 0`,
    'owner-ignores-supplier': `assembly owner ${owner} of outcome ${outcomeKey} must depend on ${supplier}, the required supplier of critical handoff ${handoff.id}`,
  };

  if (PLAN_MODES.includes(mode)) {
    // Detected before any work is materialized: the plan is refused by the
    // plan-level composition rule, by name, and nothing is implemented.
    assert.equal(graph, undefined, 'a plan without the integration responsibility is never materialized');
    assert.notEqual(run.local_outcome, 'verified');
    assert.ok(sealed.includes(refusals[mode]), `refusal text must name the missing responsibility: ${refusals[mode]}\n${sealed.slice(0, 2000)}`);
    assert.equal(outcomeEvidence.length, 0);
    assert.equal(journey.length, 0);
    summary.refusal = refusals[mode];
  } else if (mode === 'lost-map') {
    // The engine — not the worker — refuses the lost baseline by name: the
    // scenario-analysis baseline check finds the accepted map unreadable and
    // stops the line for the formalization baseline owner; nothing is planned.
    assert.ok(observed.mapLost >= 1, 'the accepted map was lost between the workshops');
    assert.notEqual(run.local_outcome, 'verified');
    assert.equal(graph, undefined, 'no plan is materialized on a lost map');
    assert.ok(sealed.includes('formalization-baseline: outcome map unreadable'),
      'the refusal names the unreadable accepted map\n' + sealed.slice(0, 2000));
    const scenarioGate = db.prepare(
      "SELECT verdict FROM factory_gate_decisions WHERE workplace_ref LIKE '%development-scenario-analysis%' AND gate_phase='final'").all();
    assert.deepEqual(scenarioGate.map(row => row.verdict), ['human_required'], 'the scenario workplace stops for the baseline owner');
    assert.equal(outcomeEvidence.length, 0, 'no whole-result verification ran');
    assert.equal(journey.length, 0);
  } else if (mode === 'connected' || mode === 'review-catches-missing-handoff') {
    // A correctly integrated result passes: every whole-result authority agrees.
    assert.equal(run.local_outcome, 'verified', JSON.stringify({ summary, certificateText: certificateText.slice(0, 1500) }));
    assert.equal(journey.length, 1, 'exactly one executed journey receipt: ' + JSON.stringify(journey));
    assert.equal(journey[0].outcome, 'passed');
    assert.deepEqual(summary.journey, summary.journey.filter(ref => new RegExp(`^journey:${outcomeKey}:passed:[a-f0-9]{64}$`).test(ref)),
      'the executed journey passed for the outcome');
    assert.deepEqual(readiness, ['passed']);
    assert.deepEqual(summary.componentChecks.sort(), componentChecksPassed);
    assert.deepEqual(summary.outcomeEvidence, [`${outcomeKey}:passed`]);
    assert.ok(outcomeEvidence[0].evidence.transfers.some(transfer => transfer.handoffKey === handoff.id && transfer.observation.includes('observed')),
      'the whole-result evidence records the transfer at the critical handoff');
    assert.ok(certificateText.includes('verified'), certificateText);
    if (mode === 'review-catches-missing-handoff') {
      assert.deepEqual(observed.passes, [1, 2]);
      assert.deepEqual(observed.resumed.sort(), ['analyse-scenarios', 'plan-task-graph']);
      assert.equal(observed.injections, 1);
    } else {
      assert.deepEqual(observed.passes, [1]);
    }
  } else if (mode === 'disconnected' || mode === 'asserted-pass') {
    // A failed whole-result verification is a COMPLETED verification with a
    // negative verdict: the readiness cell escalates (verdict failed, no
    // repair), settlement issues the explicit terminal outcome naming the
    // responsible production desk, and nobody is re-dispatched — neither the
    // manifest author nor the verifier (whose assertion is never consulted).
    assert.notEqual(run.local_outcome, 'verified', JSON.stringify(summary));
    assert.equal(run.status, 'completed', 'the run terminates instead of looping');
    assert.deepEqual(readiness, ['passed'], 'component-level readiness (components correct in isolation) passed exactly once');
    assert.equal(journey.length, 1, 'exactly one executed journey receipt — the failing check is not retried');
    assert.equal(journey[0].outcome, 'failed');
    assert.deepEqual(summary.journey, summary.journey.filter(ref => new RegExp(`^journey:${outcomeKey}:failed:[a-f0-9]{64}$`).test(ref))
      && summary.journey.length === 1 ? summary.journey : [], 'the executed journey failed for the outcome');
    assert.equal(run.local_outcome, 'rework-required');
    assert.ok(certificateText.includes('outcome-journey-failed'), `settlement names the failed whole-result check\n${certificateText.slice(0, 1500)}`);
    assert.ok(certificateText.includes(`owner: ${owner}.`), 'the refusal names the assembly owner by key\n' + certificateText.slice(0, 1500));
    // The per-criterion and whole-result verifiers never ran: the executed
    // journey decides before them, and a negative verdict is not re-checked.
    assert.deepEqual(summary.componentChecks, []);
    assert.deepEqual(summary.outcomeEvidence, []);
    const repairs = db.prepare(
      "SELECT COUNT(*) AS n FROM factory_gate_decisions WHERE workplace_ref LIKE '%development-readiness-certification%' AND verdict='repair_required'",
    ).get().n;
    assert.equal(repairs, 0, 'the readiness author is never asked to repair a defective product');
    summary.verdict = certificateText.split('\n')[0];
  } else {
    throw new Error('unknown mode ' + mode);
  }
  if (process.env.COMPOSITION_DRIVE_TRACE) console.error('[composition-drive trace]\n' + traceOf(db, run.id));
  console.log(JSON.stringify(summary));
} finally {
  bootstrap.cleanup();
}

/** Human-readable state of every workshop run, for diagnosing a red drive. */
function diagnose(db, result) {
  const lines = [`terminal=${result.terminalReason} finalStage=${result.finalStage} cycles=${result.cycles}`];
  for (const row of db.prepare('SELECT id,module_name,module_version,status,local_outcome FROM factory_process_runs ORDER BY id').all()) {
    lines.push(`run ${row.id} ${row.module_name}@${row.module_version} status=${row.status} outcome=${row.local_outcome}`);
  }
  for (const row of db.prepare('SELECT process_run_id,decision,reason_codes,rationale FROM factory_process_outcome_certificates ORDER BY id').all()) {
    lines.push(`certificate run=${row.process_run_id} ${row.decision} ${row.reason_codes} ${row.rationale}`);
  }
  const seen = new Set();
  for (const row of db.prepare("SELECT provider_id, outcome, evidence_refs FROM factory_check_receipts WHERE outcome IN ('failed','error','unknown') ORDER BY check_receipt_ref").all()) {
    const diagnostics = JSON.stringify(JSON.parse(row.evidence_refs).flatMap(ref => {
      const token = ref.split('/').at(-1);
      try { return [JSON.parse(Buffer.from(token, 'base64url').toString('utf8'))]; } catch { return []; }
    })).replace(/[a-f0-9]{64}/g, '<hash>').replace(/candidate-set\/\d+\/[^"]+/g, 'candidate-set/<ref>');
    const line = `check ${row.provider_id} ${row.outcome} ${diagnostics}`;
    if (!seen.has(line)) { seen.add(line); lines.push(line); }
  }
  for (const row of db.prepare("SELECT workplace_ref, gate_phase, verdict, repair_target_role FROM factory_gate_decisions WHERE verdict <> 'accepted' ORDER BY decided_at").all()) {
    lines.push(`gate ${row.workplace_ref} ${row.gate_phase} ${row.verdict} repair=${row.repair_target_role}`);
  }
  for (const row of db.prepare("SELECT state, exit_code, last_error FROM worker_executions WHERE state IN ('exited','lost','spawn_failed','terminated')").all()) {
    if (row.last_error) lines.push(`worker ${row.state} exit=${row.exit_code} ${String(row.last_error).slice(0, 600)}`);
  }
  for (const row of db.prepare("SELECT workplace_ref, loop_state, next_role, terminal_reason, active_recovery_case_ref FROM factory_workplaces WHERE workplace_ref LIKE '%solution-development%'").all()) {
    const repairs = db.prepare("SELECT repair_target_role, COUNT(*) AS n FROM factory_gate_decisions WHERE workplace_ref=? AND verdict='repair_required' GROUP BY repair_target_role").all(row.workplace_ref);
    lines.push(`workplace ${row.workplace_ref} loop=${row.loop_state} next=${row.next_role} terminal=${row.terminal_reason} repairs=${JSON.stringify(repairs)}`);
    if (repairs.length) {
      const authorSets = db.prepare("SELECT candidate_set_ref AS ref FROM factory_candidate_sets WHERE workplace_ref=? AND role='author'").all(row.workplace_ref).map(set => set.ref);
      const subjects = db.prepare("SELECT DISTINCT subject_candidate_set_ref AS ref FROM factory_gate_decisions WHERE workplace_ref=? AND verdict='repair_required'").all(row.workplace_ref).map(set => set.ref);
      lines.push(`budget-probe ${row.workplace_ref} authorSets=${authorSets.length} distinctSubjects=${subjects.length} rejected=${authorSets.filter(ref => subjects.includes(ref)).length}`);
    }
  }
  for (const row of db.prepare('SELECT workplace_ref, role, epoch, exhausted_attempts, max_attempts, total_attempts_cap FROM factory_workplace_recovery_epochs').all()) {
    lines.push(`epoch ${row.workplace_ref} ${row.role} epoch=${row.epoch} exhausted=${row.exhausted_attempts}/${row.max_attempts} cap=${row.total_attempts_cap}`);
  }
  return lines.join('\n');
}

/** Real durable references of one Development run, for the evidence report. */
function traceOf(db, runId) {
  const short = value => (typeof value === 'string' ? value.replace(/([a-f0-9]{12})[a-f0-9]{52}/g, '$1…') : String(value));
  const lines = [];
  for (const row of db.prepare("SELECT id,type,code,status,content_hash FROM artifacts WHERE type IN ('PRD','UC','AC','OUTCOME_MAP','SRS') ORDER BY id").all()) {
    lines.push(`artifact ${row.id} ${row.type}:${row.code} status=${row.status} hash=${short(row.content_hash)}`);
  }
  for (const row of db.prepare('SELECT id,task_kind,status,workplace_ref FROM tasks WHERE workplace_ref LIKE ? ORDER BY id').all('%/' + runId + '/%')) {
    lines.push(`task ${row.id} ${row.task_kind} status=${row.status} ${row.workplace_ref}`);
  }
  for (const row of db.prepare("SELECT candidate_set_ref,role,subject_candidate_set_ref FROM factory_candidate_sets WHERE workplace_ref LIKE '%solution-development%' ORDER BY candidate_set_ref").all()) {
    lines.push(`candidate ${short(row.candidate_set_ref)} role=${row.role}${row.subject_candidate_set_ref ? ' subject=' + short(row.subject_candidate_set_ref) : ''}`);
  }
  for (const row of db.prepare("SELECT workplace_ref,gate_phase,verdict,repair_target_role,check_receipt_refs FROM factory_gate_decisions WHERE workplace_ref LIKE '%solution-development%' ORDER BY decided_at").all()) {
    lines.push(`gate ${row.workplace_ref.replace(/^workplace\/\d+\/solution-development@1\.8\.0\//, '')} ${row.gate_phase} ${row.verdict}${row.repair_target_role ? ' repair=' + row.repair_target_role : ''} receipts=${short(row.check_receipt_refs)}`);
  }
  for (const row of db.prepare("SELECT product_kind,artifact_ref,product_hash FROM factory_process_products WHERE process_run_id=? ORDER BY id").all(runId)) {
    lines.push(`product ${row.product_kind} ${short(row.product_hash)} ${row.artifact_ref.replace(/:[a-f0-9]{64}$/, ':' + row.product_hash.slice(0, 12) + '…')}`);
  }
  for (const row of db.prepare("SELECT id,node_id,task_id,execution_id,schema_version,content_hash FROM factory_managed_node_submissions WHERE schema_version IN ('factory.development-outcome-evidence.v1','factory.development-readiness-manifest.v1','factory.candidate-verification-evidence-product.v2','factory.development-implementation-result.v1') ORDER BY id").all()) {
    lines.push(`submission ${row.id} ${row.schema_version.replace('factory.', '')} node=${row.node_id} task=${row.task_id} exec=${String(row.execution_id).slice(0, 20)}… hash=${short(row.content_hash)}`);
  }
  for (const row of db.prepare("SELECT check_receipt_ref,provider_id,outcome,subject_candidate_set_ref FROM factory_check_receipts WHERE provider_id IN ('factory.development-journey.v1','factory.local-runnability.v1') ORDER BY check_receipt_ref").all()) {
    lines.push(`receipt ${short(row.check_receipt_ref)} ${row.provider_id} ${row.outcome} subject=${short(row.subject_candidate_set_ref)}`);
  }
  const certificate = db.prepare('SELECT certificate_hash,decision,reason_codes FROM factory_process_outcome_certificates WHERE process_run_id=?').get(runId);
  if (certificate) lines.push(`certificate ${short(certificate.certificate_hash)} ${certificate.decision} ${certificate.reason_codes}`);
  return lines.join('\n');
}
