// tests/factory-e2e/revision-return-drive.mjs
//
// T06/T07 — the cross-workshop return over the REAL lifecycle:
//
//   late failure → durable finding against an EARLIER owner → hand-off →
//   child run at the owner desk (warm start from the exact accepted revision)
//   → suffix re-run → new baseline (previous kept) → Development replay →
//   verified.
//
//   node revision-return-drive.mjs [order|research]
//
// The parent run is the whole-result composition drive in mode
// `baseline-defect`: Formalization's structural gates accept a criterion
// (AC-2) weaker than the outcome's falsifier, and the Development planning
// reviewer's reconstruction is the first desk that can see it. The hand-off
// is the SAME function and declaration the engine uses (orchestrate-cli hook
// + tracker composition), with the engine spawn deferred to the harness.

import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bootstrapFreshHarness, driveFreshHarness } from '../../dist/factory-e2e/fresh-harness.js';
import { getDb } from '../../dist/db.js';
import { handOffRevisionContinuation } from '../../dist/app/factory-revision-continuation.js';
import { createScriptedObserver } from './scripted-inference.mjs';
import { buildHarnessComposition } from './harness-composition.mjs';
import { FIXTURES, buildCompositionHandlers } from './composition-handlers.mjs';

const fixtureName = process.argv[2] ?? 'order';
const fixture = FIXTURES[fixtureName];
assert.ok(fixture, 'unknown fixture ' + fixtureName);
const compositionPath = fileURLToPath(new URL('../../tracker-view/product-delivery-composition.mjs', import.meta.url));
const { createProductLifecycleComposition } = await import(pathToFileURL(compositionPath).href);
const stageOverrides = createProductLifecycleComposition({
  env: {}, cwd: process.cwd(), projectId: 1, epicId: 1,
}).correction.revisionStageOverrides;

const observer = createScriptedObserver();
const observed = { passes: [], reviews: [], resumed: [] };
const bootstrap = await bootstrapFreshHarness({ repoRoot: process.cwd(), concurrencyCap: 2,
  idea: fixture.idea + ' — revision return' });
const drive = { bootstrap, scenarioConcurrencyCap: 2, maxCycles: 240, pollMs: 5, maxEmptyDispatchStreak: 10, scriptedObserver: observer };
let summary;
try {
  bootstrap.assertNoAuthorityWritesYet();
  const composition = {
    ...buildHarnessComposition({ observer, repoPath: bootstrap.repoPath, sagaRepoRoot: bootstrap.sagaRepoRoot,
      handlers: buildCompositionHandlers('baseline-defect', fixture, observed) }),
    correction: { revisionStageOverrides: stageOverrides },
  };
  const db = getDb();
  const parent = await driveFreshHarness({ ...drive, composition });
  if (process.env.REVISION_DRIVE_DIAGNOSTICS) console.error('[revision-return: parent]\n' + stateOf(db, parent));

  // ---- the parent stopped on a baseline defect with a durable finding ----
  const parentRun = db.prepare('SELECT id,status,current_stage_id,terminal_status,error FROM factory_lifecycle_runs ORDER BY id LIMIT 1').get();
  assert.equal(parentRun.id, parent.lifecycleRunId);
  assert.equal(parentRun.current_stage_id, null, 'the parent run is a completed terminal');
  const findings = db.prepare('SELECT finding_ref,origin,owner_stage_id,owner_node_id,outcome_key,first_unsupported_link,requested_change,requires_human FROM factory_correction_findings WHERE lifecycle_run_id=?').all(parentRun.id);
  assert.equal(findings.length, 1, 'the stop sealed exactly one correction finding\n' + JSON.stringify({ parentRun, findings }));
  const [finding] = findings;
  assert.equal(finding.owner_stage_id, 'solution-formalization');
  assert.equal(finding.owner_node_id, 'define-acceptance-contract');
  assert.equal(finding.requires_human, 0);
  assert.equal(finding.outcome_key, fixture.outcome.key);
  // The link is the reviewer's exact first unsupported transition, prefixed
  // by its routing class (`acceptance:AC-2 → …`) — TZ §7.2 keeps the source's
  // own naming, and the class prefix is what routes the finding to its owner.
  assert.ok(String(finding.first_unsupported_link).startsWith('acceptance:AC-2'), 'the finding names the first unsupported link');
  assert.deepEqual(observed.passes, [1], 'the parent planned once; the review stopped at the baseline');
  // The parent's accepted material is preserved exactly as accepted.
  const acceptedBefore = acceptedRevisionOf(db, parentRun.id);
  assert.ok(acceptedBefore.contractHash, 'the parent sealed a solution contract');

  // ---- hand-off: the same call the engine makes after a terminal run ----
  const handOff = handOffRevisionContinuation(db, {
    orderRef: orderRefOf(db, parentRun.id), parentLifecycleRunId: parentRun.id,
    actorId: 'factory-correction-router',
    reason: 'authorized repair: return to the owner of the first unsupported link',
    stageOverrides,
  }, { spawnEngine: () => null });
  assert.equal(handOff.outcome.kind, 'continued', JSON.stringify(handOff.outcome));
  assert.equal(handOff.outcome.resumeStageId, 'solution-formalization');
  assert.equal(handOff.outcome.ownerNodeId, 'define-acceptance-contract');
  // TZ §7.3 — the chain's five-pass budget includes the original: the parent's
  // planning was substantive pass 1, so the authorized repair enters at pass 2.
  assert.equal(handOff.outcome.passNumber, 2);
  assert.ok(handOff.launchRef, 'the child got its own launch');

  // ---- the child run: revision at the owner desk, then the suffix ----
  const child = await driveFreshHarness({ ...drive, composition, launchRef: handOff.launchRef });
  if (process.env.REVISION_DRIVE_DIAGNOSTICS) console.error('[revision-return: child]\n' + stateOf(db, child));
  const runs = db.prepare('SELECT id,module_name,status,local_outcome FROM factory_process_runs ORDER BY id').all();
  const revision = runs.filter(run => run.module_name === 'solution-formalization-revision');
  assert.equal(revision.length, 1, 'one revision ProcessRun');
  assert.equal(revision[0].local_outcome, 'formalized', JSON.stringify(runs));
  const developments = runs.filter(run => run.module_name === 'solution-development');
  assert.equal(developments.length, 2, 'the parent and the child Development runs');
  assert.equal(developments[1].local_outcome, 'verified', JSON.stringify(developments));
  assert.notEqual(child.lifecycleRunId, parent.lifecycleRunId, 'the child is a linked run of its own');

  // The return went to the owner desk and nowhere earlier.
  const authors = observed.revisionAuthors ?? [];
  assert.deepEqual(authors.map(entry => entry.nodeId), [
    'define-acceptance-contract', 'reconcile-what', 'define-architecture-contract',
  ], 'the suffix restarts at the owner desk; earlier desks are not re-run');
  const owner = authors[0];
  assert.equal(owner.ownerNodeId, 'define-acceptance-contract');
  assert.equal(owner.repairing, true);
  assert.deepEqual(owner.artifacts.sort(), ['AC-1', 'AC-2', 'OUTCOME_MAP:OUTCOME-MAP-2'],
    'the owner desk warm-starts from the EXACT accepted artifacts of its previous revision');
  assert.ok(authors.slice(1).every(entry => entry.repairing === false && entry.ownerNodeId === 'define-acceptance-contract'));

  // Previous materials are preserved: the parent's sealed revision and
  // contract are untouched, the finding is resolved against the new accepted
  // candidate, and the chain counted one pass.
  const acceptedAfter = acceptedRevisionOf(db, child.lifecycleRunId);
  assert.ok(acceptedAfter.contractHash && acceptedAfter.contractHash !== acceptedBefore.contractHash,
    'a NEW solution contract was sealed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_formalization_solution_contracts WHERE content_hash=?').get(acceptedBefore.contractHash).n, 1,
    'the previous accepted contract is still there');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_accepted_authority_head WHERE workplace_ref=?').get(acceptedBefore.acceptanceWorkplaceRef).n, 1,
    'the previous accepted authority head is still there');
  const resolution = db.prepare('SELECT status FROM factory_correction_finding_resolutions WHERE finding_ref=?').get(finding.finding_ref);
  assert.equal(resolution?.status, 'resolved', 'the finding is resolved by the owner desk');
  const passes = db.prepare('SELECT pass_number,kind,lifecycle_run_id FROM factory_correction_passes ORDER BY pass_number').all();
  assert.deepEqual(passes.map(pass => `${pass.pass_number}:${pass.kind}`), ['1:revision'], JSON.stringify(passes));
  const repaired = db.prepare("SELECT path FROM artifacts WHERE type='AC' AND code='AC-2'").get();
  assert.match(repaired.path ?? '', /AC-2/);

  summary = {
    fixture: fixtureName, parent: { terminal: parent.terminalReason, status: parentRun.status, terminalStatus: parentRun.terminal_status, finding },
    handOff: { resumeStageId: handOff.outcome.resumeStageId, ownerNodeId: handOff.outcome.ownerNodeId, passNumber: handOff.outcome.passNumber },
    child: { terminal: child.terminalReason, runs, authors: authors.map(entry => ({ nodeId: entry.nodeId, repairing: entry.repairing })) },
    resolution: resolution?.status, passes,
  };
  console.log(JSON.stringify(summary));
} finally {
  bootstrap.cleanup();
}

function orderRefOf(db, lifecycleRunId) {
  const row = db.prepare(
    `SELECT COALESCE(
              (SELECT chain.order_ref FROM factory_order_runs chain WHERE chain.lifecycle_run_id=?),
              (SELECT root.order_ref FROM factory_orders root WHERE root.lifecycle_run_id=?)
            ) AS order_ref`,
  ).get(lifecycleRunId, lifecycleRunId);
  assert.ok(row?.order_ref, 'the run belongs to an order');
  return row.order_ref;
}

/** The accepted Formalization authority of one lifecycle run (exact, never latest-by-time). */
function acceptedRevisionOf(db, lifecycleRunId) {
  const stage = db.prepare("SELECT process_run_id FROM factory_stage_runs WHERE lifecycle_run_id=? AND stage_id LIKE 'solution-formalization%' ORDER BY ordinal DESC LIMIT 1").get(lifecycleRunId);
  assert.ok(stage?.process_run_id, 'the run has a Formalization stage');
  const contract = db.prepare('SELECT content_hash FROM factory_formalization_solution_contracts WHERE process_run_id=?').get(stage.process_run_id);
  // The acceptance desk's Workplace is keyed by the base cell's production id
  // (`formalization-acceptance-contract`), not the flow node id.
  const workplaceRef = `workplace/${stage.process_run_id}/solution-formalization@1.1.0/formalization-acceptance-contract/singleton`;
  const head = db.prepare('SELECT accepted_author_candidate_set_ref FROM factory_accepted_authority_head WHERE workplace_ref=?').get(workplaceRef);
  assert.ok(head?.accepted_author_candidate_set_ref, 'the acceptance desk sealed an accepted authority head');
  return { contractHash: contract?.content_hash ?? null, acceptanceWorkplaceRef: workplaceRef, acceptanceHead: head.accepted_author_candidate_set_ref };
}

/** Human-readable state for diagnosing a red drive. */
function stateOf(db, result) {
  const lines = [`terminal=${result.terminalReason} finalStage=${result.finalStage} cycles=${result.cycles} lifecycleRun=${result.lifecycleRunId}`];
  for (const row of db.prepare('SELECT id,status,current_stage_id,terminal_status FROM factory_lifecycle_runs ORDER BY id').all()) {
    lines.push(`lifecycle ${row.id} status=${row.status} stage=${row.current_stage_id} terminal=${row.terminal_status}`);
  }
  for (const row of db.prepare('SELECT lifecycle_run_id,stage_id,status,error FROM factory_stage_runs ORDER BY id').all()) {
    lines.push(`stage ${row.lifecycle_run_id}/${row.stage_id} ${row.status}${row.error ? ' error=' + String(row.error).slice(0, 600) : ''}`);
  }
  for (const row of db.prepare("SELECT process_run_id,node_id,status,error_message,output_bindings FROM factory_node_runs WHERE process_run_id>3 ORDER BY id").all()) {
    lines.push(`node run=${row.process_run_id} ${row.node_id} ${row.status} ${String(row.error_message ?? '').slice(0, 300)} ${String(row.output_bindings ?? '').slice(0, 400)}`);
  }
  for (const row of db.prepare('SELECT workplace_ref,accepted_author_candidate_set_ref FROM factory_accepted_authority_head ORDER BY workplace_ref').all()) {
    lines.push(`head ${row.workplace_ref} -> ${row.accepted_author_candidate_set_ref}`);
  }
  for (const row of db.prepare('SELECT id,input_snapshot FROM factory_process_runs WHERE id>3 ORDER BY id').all()) {
    const keys = Object.keys(JSON.parse(row.input_snapshot));
    const revision = JSON.parse(row.input_snapshot).revisionRequest;
    lines.push(`run input ${row.id} keys=${keys.join(',')} revisionRequest=${JSON.stringify(revision)?.slice(0, 500)}`);
  }
  for (const row of db.prepare('SELECT id,module_name,status,local_outcome FROM factory_process_runs ORDER BY id').all()) {
    lines.push(`run ${row.id} ${row.module_name} status=${row.status} outcome=${row.local_outcome}`);
  }
  for (const row of db.prepare('SELECT process_run_id,decision,reason_codes,rationale FROM factory_process_outcome_certificates ORDER BY id').all()) {
    lines.push(`certificate run=${row.process_run_id} ${row.decision} ${row.reason_codes} ${String(row.rationale).slice(0, 300)}`);
  }
  for (const row of db.prepare("SELECT workplace_ref, gate_phase, verdict, repair_target_role FROM factory_gate_decisions WHERE verdict <> 'accepted' ORDER BY decided_at").all()) {
    lines.push(`gate ${row.workplace_ref} ${row.gate_phase} ${row.verdict} repair=${row.repair_target_role}`);
  }
  for (const row of db.prepare("SELECT state, exit_code, last_error FROM worker_executions WHERE last_error IS NOT NULL").all()) {
    lines.push(`worker ${row.state} exit=${row.exit_code} ${String(row.last_error).slice(0, 500)}`);
  }
  for (const row of db.prepare('SELECT finding_ref,owner_stage_id,owner_node_id,origin FROM factory_correction_findings').all()) {
    lines.push(`finding ${row.finding_ref} ${row.origin} ${row.owner_stage_id}/${row.owner_node_id}`);
  }
  return lines.join('\n');
}
