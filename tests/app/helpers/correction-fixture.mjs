import Database from 'better-sqlite3';
import { SCHEMA_SQL } from '../../../dist/schema.js';
import { canonicalJson, sha256Hex } from '../../../dist/shared/canonical-json.js';
import { SqliteLifecycleRunRepository } from '../../../dist/process-modules/persistence/sqlite-lifecycle-run-repository.js';

// Shared fixture of the correction tests: a three-stage order that stopped
// with `clarification-required` at its last stage, a reviewed subject the
// findings point at, and an open ledger. Generic names only.

export const MODULE = { name: 'test-module', version: '1.0.0' };
export const REVISION_MODULE = { name: 'test-module-revision', version: '1.0.0' };
export const WORKPLACE = 'workplace/2/test-module@1.0.0/cell-x/pass-1';
export const ORDER = 'order:1';

export function definition() {
  const stage = (id, outcomeRoutes) => ({
    id, displayName: id, moduleRef: MODULE,
    inputMapping: { inherited: '$.stages.stage-one.value' },
    outputMapping: { value: '$.processOutcome.value' },
    outcomeRoutes, entryConditions: [], exitConditions: [],
  });
  return {
    identity: { name: 'three-stage', version: '1.0.0', displayName: 'Three Stage', description: 'Revision fixture.' },
    entryStageId: 'stage-one',
    stages: [
      stage('stage-one', { done: { type: 'stage', stageId: 'stage-two' } }),
      stage('stage-two', { done: { type: 'stage', stageId: 'stage-three' } }),
      stage('stage-three', { done: { type: 'terminal', status: 'done' }, 'clarification-required': { type: 'terminal', status: 'clarification-required' } }),
    ],
  };
}

/** Populates an open database (memory or file). Returns the parent lifecycle run id. */
export function setup(db) {
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  db.prepare("INSERT INTO projects (id,name,status) VALUES (1,'p','active')").run();
  db.prepare("INSERT INTO epics (id,project_id,name,status) VALUES (1,1,'e','planned')").run();
  const lifecycleRuns = new SqliteLifecycleRunRepository(db);
  const value = definition();
  const input = { source: 'exact' };
  const parent = lifecycleRuns.start({
    lifecycle: value.identity,
    definitionSnapshot: canonicalJson(value),
    definitionHash: sha256Hex(value),
    entryStageId: value.entryStageId,
    input: { schema: 'test.input.v1', payload: input, contentHash: sha256Hex(input) },
    invocationContext: { projectId: 1, epicId: 1, initiatedBy: 'operator', idempotencyKey: 'parent' },
  }).record;
  const processInsert = db.prepare(
    `INSERT INTO factory_process_runs
      (id,project_id,epic_id,module_name,module_version,module_ref_key,
       idempotency_key,executor_kind,input_schema,input_snapshot,input_hash,
       status,local_outcome,authority,completed_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`,
  );
  const outcomes = ['done', 'done', 'clarification-required'];
  outcomes.forEach((outcome, index) => processInsert.run(
    index + 1, 1, 1, 'test-module', '1.0.0', 'test-module@1.0.0',
    `stage-${index + 1}`, 'generic-flow', 'test.stage.v1', '{}', sha256Hex({}),
    'completed', outcome, 'test',
  ));
  const stageInsert = db.prepare(
    `INSERT INTO factory_stage_runs
      (id,lifecycle_run_id,ordinal,stage_id,attempt,module_name,module_version,
       module_ref_key,binding_snapshot,binding_hash,input_schema,input_snapshot,
       input_hash,status,process_run_id,local_outcome,authority,
       mapped_output_snapshot,result_snapshot,error,completed_at)
     VALUES (?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const stageIds = ['stage-one', 'stage-two', 'stage-three'];
  outcomes.forEach((outcome, index) => stageInsert.run(
    index + 1, parent.id, index, stageIds[index], 'test-module', '1.0.0',
    'test-module@1.0.0', '{}', sha256Hex({ binding: index + 1 }),
    'test.stage.v1', '{}', sha256Hex({}), 'completed', index + 1, outcome, 'test',
    canonicalJson({ value: `stage-${index + 1}` }), canonicalJson({ code: outcome }), null, `2026-01-01T00:00:0${index}Z`,
  ));
  db.prepare(
    `INSERT INTO factory_process_transitions
      (lifecycle_run_id,from_stage_run_id,transition_key,outcome,target_type,
       target_stage_id,to_stage_run_id,handoff_snapshot,handoff_hash,decision_hash)
     VALUES (?,1,'one-to-two','done','stage','stage-two',2,?,?,?)`,
  ).run(parent.id, canonicalJson({}), sha256Hex({ handoff: 1 }), sha256Hex({ decision: 1 }));
  db.prepare(
    `INSERT INTO factory_process_transitions
      (lifecycle_run_id,from_stage_run_id,transition_key,outcome,target_type,
       target_stage_id,to_stage_run_id,handoff_snapshot,handoff_hash,decision_hash)
     VALUES (?,2,'two-to-three','clarification-required','stage','stage-three',3,?,?,?)`,
  ).run(parent.id, canonicalJson({}), sha256Hex({ handoff: 2 }), sha256Hex({ decision: 2 }));
  db.prepare(
    `UPDATE factory_lifecycle_runs
        SET status='completed',current_stage_id=NULL,current_stage_run_id=NULL,
            terminal_status='clarification-required',version=7,error=NULL,completed_at=datetime('now')
      WHERE id=?`,
  ).run(parent.id);
  db.prepare(
    `INSERT INTO factory_orders (order_ref,project_id,epic_id,lifecycle_run_id,source_kind,state)
     VALUES (?,1,1,?,'existing_project','completed')`,
  ).run(ORDER, parent.id);
  db.prepare(
    `INSERT INTO factory_order_runs (order_ref,ordinal,lifecycle_run_id,kind) VALUES (?,0,?,'root')`,
  ).run(ORDER, parent.id);
  // A reviewed subject the finding can point at.
  db.prepare(
    `INSERT INTO factory_workplaces
      (workplace_ref,process_run_id,module_ref,production_cell_id,work_key,kanban_phase,loop_state,next_role,revision)
     VALUES (?,3,'test-module@1.0.0','cell-x','pass-1','done','terminal','author',5)`,
  ).run(WORKPLACE);
  db.prepare(
    `INSERT INTO factory_workplace_production_revisions
      (revision_ref,workplace_ref,members,contributing_execution_refs,presenter_ref,material_digest,semantic_digest,sealed_at)
     VALUES ('revision-r1',?,'[]','[]','exec-1','md-1','sd-1','2027-01-01 00:00:00')`,
  ).run(WORKPLACE);
  db.prepare(
    `INSERT INTO factory_candidate_sets (candidate_set_ref,workplace_ref,production_revision_ref,role,candidate_set_digest,seal_receipt_ref,sealed_at)
     VALUES ('candidate-set/a1',?,'revision-r1','author','d-1','receipt-1','2027-01-01 00:00:00')`,
  ).run(WORKPLACE);
  db.prepare(
    `INSERT INTO factory_accepted_authority_head (workplace_ref,accepted_author_candidate_set_ref,accepted_author_gate_decision_key,revision,recorded_at)
     VALUES (?,'candidate-set/a1','decision:1',5,'2027-01-01 00:00:00')`,
  ).run(WORKPLACE);
  return { parentId: parent.id, lifecycleRuns };
}

/** Everything the correction path must never rewrite in place. */
export function releasedRows(db) {
  const tables = ['factory_lifecycle_runs', 'factory_stage_runs', 'factory_process_runs', 'factory_process_transitions',
    'factory_workplaces', 'factory_workplace_production_revisions', 'factory_candidate_sets', 'factory_accepted_authority_head'];
  return Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
}
