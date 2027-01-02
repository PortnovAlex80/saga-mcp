#!/usr/bin/env node
// cleanup-old-runs-v2.mjs — operator-ordered deletion of dead factory projects.
//
// VERIFICATION PROVENANCE (agent G, 2027-01-02). Verified on a scratch copy of
// C:/Users/User/.zcode/saga-backup-before-cleanup-2027-01-02.db:
//   run 1 (delete):  COMMITTED, 8432 rows across 58 tables, projects 6,7,8,10,11
//                    gone; PRAGMA foreign_key_check=0; 67 populated tables
//                    KEEP-OK with byte-identical SHA-256 digests for all
//                    non-doomed rows; triggers 100 total / 48 delete-firing
//                    before == after; projects [2,3,4,5,9,12].
//   run 2 (re-run):  NOTHING TO DELETE, exit 0, same verification green.
//   independent:     22 kept-lineage selectors (projects 9/12, incl. BLOB
//                    order payloads) byte-identical vs the original backup;
//                    zero stray doomed refs (workplace/6..13, candidate-set/6..13,
//                    process-run:6..13, doomed order/launch refs, doomed gate
//                    decision keys) in any text column of the cleaned DB.
//
// Deletes the old «Elite» runs (projects 6, 7, 8, 10, 11 — dead attempts of
// idea-eb1f82902834 and idea-d4266bde9f6b) with EVERY dependent row, while the
// live orders (projects 9 and 12) remain byte-identical. v1 failed because it
// deleted only the top-level RESTRICT children; this version walks the full
// dependency graph, including the string-ref (non-FK) factory tables.
//
// APPROACH — strict child-first deletion with foreign_keys=ON (option a):
//   * PRAGMA foreign_keys is ON for the whole run, so any missed RESTRICT edge
//     aborts the transaction instead of silently orphaning rows.
//   * The lead's feared stage_runs <-> process_runs FK cycle does NOT exist in
//     this schema: factory_process_runs has only project_id -> projects
//     (CASCADE); the only stage edge is factory_stage_runs.process_run_id ->
//     factory_process_runs ON DELETE RESTRICT. Plain topological order works.
//   * Tables with NO foreign keys but real lineage (factory_check_receipts,
//     factory_transition_obligations, command_receipts, lifecycle_events,
//     activity_log, factory_sealed_product_aliases) are deleted by EXPLICIT
//     scoped predicates computed from lineage sets gathered before any delete
//     (workplaces by process_run_id, candidate sets / gate runs / gate
//     decisions / production revisions / graphs by workplace_ref, obligations
//     by subject_ref/source_ref, aliases by product_ref). No LIKE guessing:
//     every pattern was verified against actual ref formats (workplace/<runId>/...,
//     candidate-set/<runId>/..., gate-run:<hash>, decision:gate-run:<hash>,
//     process-run:<id>, managed-node-submission:<id>).
//   * Global content stores with no project linkage are intentionally kept:
//     factory_module_installations, factory_sealed_product_materials,
//     factory_workshop_binding_receipts (process-scoped runtime receipts),
//     templates/notes/supervision_locks, factory_database_identity.
//   * ALL 48 delete-firing triggers are captured, dropped inside the
//     transaction, and recreated from the captured SQL before COMMIT (also on
//     the failure path): 8 named *immutable_delete* plus 40 *no_delete*
//     triggers (check receipts, gate decisions, workplaces chain, ...) that
//     equally RAISE(ABORT) on DELETE. Name filtering on immutable_delete alone
//     is NOT enough — v1/v2 early runs died on
//     'v4 check receipts are immutable (REG-17)'.
//
// PROOF built into the run (verified before COMMIT; ROLLBACK on any failure):
//   1. PRAGMA foreign_key_check returns zero rows.
//   2. Targets gone, keep-projects present.
//   3. Sweep: zero rows in ANY table still matching a doomed-lineage predicate.
//   4. Byte-identity: for every table, all rows NOT matching the doomed
//      predicate have identical row count and SHA-256 digest before vs after
//      (covers projects 9/12 and untouched old projects 2..5).
//   5. Trigger count and names identical before/after.
//   6. Per-table deleted-row summary printed.
//
// Idempotent: re-running on an already-clean DB reports NOTHING TO DELETE,
// re-verifies, and exits 0.
//
// Usage:
//   node --experimental-sqlite cleanup-old-runs-v2.mjs --db <path> [--dry-run] [--targets 6,7,8,10,11]
//   Requires Node >= 22.5 (--experimental-sqlite flag) or >= 23.4 (no flag).
//   No npm dependencies. Default --targets are the operator-approved ids.
//   ALWAYS run --dry-run first and against a snapshot copy; the lead runs it
//   on the live DB after review.

import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

// ---------- CLI ----------
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const DB_PATH = arg('--db', 'C:/Users/User/.zcode/saga.db');
const DRY_RUN = argv.includes('--dry-run');
const TARGETS = (arg('--targets', '6,7,8,10,11'))
  .split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);

const KEEP = [9, 12];

// ---------- helpers ----------
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON');
if (db.prepare('PRAGMA foreign_keys').get().foreign_keys !== 1) {
  throw new Error('could not enable foreign keys');
}

const q = (sql, params = []) => {
  try { return db.prepare(sql).all(...params); } catch (e) {
    console.error(`SQL FAIL [${e.message}] params=${params.length}:`, sql.slice(0, 400));
    throw e;
  }
};
const ids = (sql, params = []) => q(sql, params).map((r) => Object.values(r)[0]);
const ph = (n) => (n > 0 ? Array(n).fill('?').join(',') : null);
const inList = (set) => (set.length ? `IN (${ph(set.length)})` : 'IN (SELECT NULL WHERE 0)');

let failures = 0;
const fail = (msg) => { failures += 1; console.log(`FAIL ${msg}`); };
const ok = (msg) => console.log(`OK   ${msg}`);

// ---------- preflight lineage sets (captured BEFORE any delete) ----------
const existing = ids(`SELECT id FROM projects WHERE id IN (${ph(TARGETS.length)})`, TARGETS);
const missing = TARGETS.filter((t) => !existing.includes(t));
if (missing.length) console.log(`NOTE target projects absent (already deleted?): ${missing.join(', ')}`);
const dP = existing;                        // doomed project ids

const S = {};                               // named value sets
S.dP = dP;                                  // registry lookup uses S.dP
const set = (name, sql, params = []) => { S[name] = ids(sql, params); return S[name]; };
set('dE', `SELECT id FROM epics WHERE project_id ${inList(dP)}`, dP);
set('dT', `SELECT id FROM tasks WHERE epic_id ${inList(S.dE)}`, S.dE);
set('dA', `SELECT id FROM artifacts WHERE project_id ${inList(dP)}`, dP);
set('dI', `SELECT id FROM factory_work_intents WHERE epic_id ${inList(S.dE)}`, S.dE);
set('dLC', `SELECT id FROM factory_lifecycle_runs WHERE project_id ${inList(dP)}`, dP);
set('dSt', `SELECT id FROM factory_stage_runs WHERE lifecycle_run_id ${inList(S.dLC)}`, S.dLC);
set('dPR', `SELECT id FROM factory_process_runs WHERE project_id ${inList(dP)}`, dP);
set('dO', `SELECT order_ref FROM factory_orders WHERE project_id ${inList(dP)}`, dP);
set('dL', `SELECT launch_ref FROM factory_launch_requests WHERE project_id ${inList(dP)}`, dP);
set('dWX', `SELECT execution_id FROM worker_executions WHERE project_id ${inList(dP)}`, dP);
set('dW', `SELECT workplace_ref FROM factory_workplaces WHERE process_run_id ${inList(S.dPR)}`, S.dPR);
set('dG', `SELECT graph_ref FROM factory_workplace_graphs WHERE process_run_id ${inList(S.dPR)}`, S.dPR);
set('dRev', `SELECT revision_ref FROM factory_workplace_production_revisions WHERE workplace_ref ${inList(S.dW)}`, S.dW);
set('dCS', `SELECT candidate_set_ref FROM factory_candidate_sets WHERE workplace_ref ${inList(S.dW)}`, S.dW);
set('dGR', `SELECT gate_run_ref FROM factory_gate_runs WHERE workplace_ref ${inList(S.dW)}`, S.dW);
set('dGD', `SELECT decision_key FROM factory_gate_decisions WHERE workplace_ref ${inList(S.dW)}`, S.dW);
set('dCP', `SELECT checkpoint_ref FROM factory_checkpoints WHERE project_id ${inList(dP)}`, dP);
set('dDeliv', `SELECT request_id FROM factory_delivery_approval_requests WHERE project_id ${inList(dP)}`, dP);
set('dF', `SELECT finding_ref FROM factory_correction_findings WHERE workplace_ref ${inList(S.dW)} OR process_run_id ${inList(S.dPR)} OR lifecycle_run_id ${inList(S.dLC)}`, [...S.dW, ...S.dPR, ...S.dLC]);
set('dCC', `SELECT chain_id FROM factory_correction_chains WHERE root_lifecycle_run_id ${inList(S.dLC)}`, S.dLC);
set('dCont', `SELECT authorization_ref FROM factory_continuation_authorizations WHERE child_lifecycle_run_id ${inList(S.dLC)} OR parent_lifecycle_run_id ${inList(S.dLC)} OR order_ref ${inList(S.dO)}`, [...S.dLC, ...S.dLC, ...S.dO]);
set('dAd', `SELECT adoption_ref FROM factory_adoptions WHERE target_project_id ${inList(dP)} OR target_epic_id ${inList(S.dE)}`, [...dP, ...S.dE]);
set('dProt', `SELECT id FROM factory_protocol_runs WHERE process_run_id ${inList(S.dPR)}`, S.dPR);
set('dRC', `SELECT id FROM factory_recovery_cases WHERE process_run_id ${inList(S.dPR)}`, S.dPR);
set('dEA', `SELECT id FROM factory_external_effect_actions WHERE process_run_id ${inList(S.dPR)}`, S.dPR);
set('dRaw', `SELECT id FROM factory_raw_submissions WHERE task_id ${inList(S.dT)} OR intent_id ${inList(S.dI)}`, [...S.dT, ...S.dI]);
set('dNormProp', `SELECT id FROM factory_normalization_proposals WHERE task_id ${inList(S.dT)} OR source_submission_id ${inList(S.dRaw)} OR control_intent_id IN (SELECT id FROM factory_control_intents WHERE epic_id ${inList(S.dE)})`, [...S.dT, ...S.dRaw, ...S.dE]);
set('dCtrlCI', `SELECT id FROM factory_control_intents WHERE epic_id ${inList(S.dE)} OR authority_intent_id ${inList(S.dI)} OR source_submission_id ${inList(S.dRaw)}`, [...S.dE, ...S.dI, ...S.dRaw]);
set('dDiscCI', `SELECT id FROM factory_discovery_diagnosis_control_intents WHERE epic_id ${inList(S.dE)} OR authority_intent_id ${inList(S.dI)}`, [...S.dE, ...S.dI]);
set('dReadCI', `SELECT id FROM factory_readiness_control_intents WHERE epic_id ${inList(S.dE)} OR authority_intent_id ${inList(S.dI)} OR source_intent_id ${inList(S.dI)} OR proposal_id IN (SELECT id FROM factory_proposals WHERE task_id ${inList(S.dT)} OR intent_id ${inList(S.dI)})`, [...S.dE, ...S.dI, ...S.dI, ...S.dT, ...S.dI]);
set('dProp', `SELECT id FROM factory_proposals WHERE task_id ${inList(S.dT)} OR intent_id ${inList(S.dI)} OR normalization_proposal_id ${inList(S.dNormProp)} OR source_submission_id ${inList(S.dRaw)}`, [...S.dT, ...S.dI, ...S.dNormProp, ...S.dRaw]);
set('dDS', `SELECT id FROM factory_discovery_settlements WHERE proposal_id ${inList(S.dProp)} OR epic_id ${inList(S.dE)}`, [...S.dProp, ...S.dE]);
set('dCarry', `SELECT authorization_ref FROM factory_author_candidate_carry_forward_authorizations WHERE source_candidate_set_ref ${inList(S.dCS)} OR source_gate_decision_key ${inList(S.dGD)} OR source_workplace_ref ${inList(S.dW)} OR source_process_run_id ${inList(S.dPR)} OR source_lifecycle_run_id ${inList(S.dLC)} OR project_repository_id IN (SELECT id FROM project_repositories WHERE project_id ${inList(dP)}) OR continuation_ref ${inList(S.dCont)}`,
  [...S.dCS, ...S.dGD, ...S.dW, ...S.dPR, ...S.dLC, ...dP, ...S.dCont]);
set('dFailed', `SELECT authorization_ref FROM factory_failed_gate_recovery_authorizations WHERE task_id ${inList(S.dT)}`, S.dT);
set('dOprec', `SELECT authorization_ref FROM factory_operator_recovery_authorizations WHERE task_id ${inList(S.dT)} OR rejection_ref IN (SELECT rejection_ref FROM factory_submission_validation_rejections WHERE task_id ${inList(S.dT)} OR process_run_id ${inList(S.dPR)})`, [...S.dT, ...S.dT, ...S.dPR]);
set('dWloss', `SELECT authorization_ref FROM factory_worker_loss_resume_authorizations WHERE task_id ${inList(S.dT)}`, S.dT);
set('dRej', `SELECT rejection_ref FROM factory_submission_validation_rejections WHERE task_id ${inList(S.dT)} OR process_run_id ${inList(S.dPR)}`, [...S.dT, ...S.dPR]);
set('dPRs', `SELECT id FROM project_repositories WHERE project_id ${inList(dP)}`, dP);
set('dRepo', `SELECT repository_id FROM project_repositories WHERE project_id ${inList(dP)}`, dP);
set('dCmd', `SELECT command_id FROM command_receipts WHERE task_id ${inList(S.dT)} OR execution_id ${inList(S.dWX)}`, [...S.dT, ...S.dWX]);
set('dCER', `SELECT effect_receipt_ref FROM factory_cell_effect_receipts WHERE workplace_ref ${inList(S.dW)} OR candidate_set_ref ${inList(S.dCS)} OR gate_decision_key ${inList(S.dGD)}`, [...S.dW, ...S.dCS, ...S.dGD]);
set('dCommit', `SELECT commitment_ref FROM factory_final_presentation_commitments WHERE workplace_ref ${inList(S.dW)} OR execution_id ${inList(S.dWX)} OR work_intent_id ${inList(S.dI)}`, [...S.dW, ...S.dWX, ...S.dI]);
S.dProcRefs = S.dPR.map((id) => `process-run:${id}`);
set('dMNS', `SELECT 'managed-node-submission:' || id FROM factory_managed_node_submissions WHERE process_run_id ${inList(S.dPR)} OR execution_id ${inList(S.dWX)} OR task_id ${inList(S.dT)}`, [...S.dPR, ...S.dWX, ...S.dT]);
S.dProd = [...new Set([
  ...ids(`SELECT artifact_ref FROM factory_process_products WHERE process_run_id ${inList(S.dPR)}`, S.dPR),
  ...ids(`SELECT product_ref FROM factory_candidate_set_members WHERE candidate_set_ref ${inList(S.dCS)}`, S.dCS),
  ...ids(`SELECT product_ref FROM factory_execution_completion_products WHERE workplace_ref ${inList(S.dW)}`, S.dW),
  ...ids(`SELECT product_ref FROM factory_final_presentation_commitments WHERE workplace_ref ${inList(S.dW)}`, S.dW),
  ...S.dMNS,
].filter((v) => v != null))];
S.dSubj = [...S.dW, ...S.dProcRefs];
S.dTransSrc = [...new Set([...S.dCS, ...S.dGD, ...S.dCER, ...S.dCommit, ...S.dProcRefs])];
S.dAnyAuth = [...new Set([...S.dCarry, ...S.dFailed, ...S.dOprec, ...S.dWloss])];

// ---------- safety assertions (cross-lineage entanglement) ----------
const crossCheck = (label, n) => { if (n !== 0) fail(`safety ${label}: ${n} cross-project rows`); else ok(`safety ${label}: clean`); };
crossCheck('doomed stages -> kept process runs',
  q(`SELECT COUNT(*) n FROM factory_stage_runs WHERE lifecycle_run_id ${inList(S.dLC)} AND process_run_id IS NOT NULL AND process_run_id NOT ${inList(S.dPR.length ? S.dPR : [0])}`, [...S.dLC, ...(S.dPR.length ? S.dPR : [0])])[0].n);
crossCheck('doomed checkpoints -> kept parents',
  q(`SELECT COUNT(*) n FROM factory_checkpoints WHERE project_id ${inList(dP)} AND parent_checkpoint_ref IS NOT NULL AND parent_checkpoint_ref IN (SELECT checkpoint_ref FROM factory_checkpoints WHERE project_id NOT ${inList(dP)})`, [...dP, ...dP])[0].n);
crossCheck('doomed launch terms -> kept predecessors',
  q(`SELECT COUNT(*) n FROM factory_launch_controller_terms WHERE launch_ref ${inList(S.dL)} AND predecessor_term_ref IS NOT NULL AND predecessor_term_ref IN (SELECT term_ref FROM factory_launch_controller_terms WHERE launch_ref NOT ${inList(S.dL.length ? S.dL : ['none'])})`, [...S.dL, ...(S.dL.length ? S.dL : ['none'])])[0].n);
crossCheck('kept candidate sets referencing doomed subject sets',
  q(`SELECT COUNT(*) n FROM factory_candidate_sets WHERE workplace_ref NOT ${inList(S.dW.length ? S.dW : ['none'])} AND subject_candidate_set_ref ${inList(S.dCS)}`, [...(S.dW.length ? S.dW : ['none']), ...S.dCS])[0].n);

// ---------- doomed-row classifier (used for byte-identity + sweep) ----------
const tables = q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
const colsOf = {};
for (const t of tables) colsOf[t] = q(`PRAGMA table_info("${t}")`).map((c) => c.name);

// column registry: [column, setName, numeric?]
const REG = [
  ['project_id', 'dP', 1], ['epic_id', 'dE', 1], ['formalization_epic_id', 'dE', 1],
  ['task_id', 'dT', 1], ['source_task_id', 'dT', 1], ['projected_task_id', 'dT', 1],
  ['accepted_author_task_id', 'dT', 1],
  ['process_run_id', 'dPR', 1], ['source_process_run_id', 'dPR', 1], ['target_process_run_id', 'dPR', 1],
  ['lifecycle_run_id', 'dLC', 1], ['child_lifecycle_run_id', 'dLC', 1], ['parent_lifecycle_run_id', 'dLC', 1],
  ['root_lifecycle_run_id', 'dLC', 1], ['source_lifecycle_run_id', 'dLC', 1], ['source_stage_run_id', 'dSt', 1],
  ['intent_id', 'dI', 1], ['work_intent_id', 'dI', 1], ['authority_intent_id', 'dI', 1], ['source_intent_id', 'dI', 1],
  ['artifact_id', 'dA', 1], ['parent_artifact_id', 'dA', 1], ['baseline_artifact_id', 'dA', 1],
  ['verification_target_artifact_id', 'dA', 1],
  ['protocol_run_id', 'dProt', 1], ['recovery_case_id', 'dRC', 1], ['action_id', 'dEA', 1],
  ['proposal_id', 'dProp', 1], ['settlement_id', 'dDS', 1], ['normalization_proposal_id', 'dNormProp', 1],
  ['control_intent_id', null, 1], // per-table sets, resolved below
  ['project_repository_id', 'dPRs', 1], ['repository_id', 'dRepo', 1], ['command_id', 'dCmd', 1],
  ['source_submission_id', 'dRaw', 1],
  ['order_ref', 'dO', 0], ['launch_ref', 'dL', 0],
  ['execution_id', 'dWX', 0], ['execution_ref', 'dWX', 0], ['worker_execution_ref', 'dWX', 0],
  ['source_execution_ref', 'dWX', 0],
  ['workplace_ref', 'dW', 0], ['depends_on_workplace_ref', 'dW', 0], ['source_workplace_ref', 'dW', 0],
  ['target_workplace_ref', 'dW', 0],
  ['candidate_set_ref', 'dCS', 0], ['subject_candidate_set_ref', 'dCS', 0], ['source_candidate_set_ref', 'dCS', 0],
  ['target_candidate_set_ref', 'dCS', 0], ['author_candidate_set_ref', 'dCS', 0],
  ['reviewer_candidate_set_ref', 'dCS', 0], ['accepted_author_candidate_set_ref', 'dCS', 0],
  ['production_revision_ref', 'dRev', 0], ['revision_ref', 'dRev', 0], ['parent_revision_ref', 'dRev', 0],
  ['decision_key', 'dGD', 0], ['gate_decision_key', 'dGD', 0], ['source_gate_decision_key', 'dGD', 0],
  ['accepted_author_gate_decision_key', 'dGD', 0],
  ['gate_run_ref', 'dGR', 0], ['final_gate_run_ref', 'dGR', 0], ['check_run_ref', 'dGR', 0],
  ['graph_ref', 'dG', 0], ['checkpoint_ref', 'dCP', 0], ['parent_checkpoint_ref', 'dCP', 0],
  ['source_checkpoint_ref', 'dCP', 0],
  ['request_id', 'dDeliv', 0], ['finding_ref', 'dF', 0], ['trigger_finding_ref', 'dF', 0],
  ['chain_id', 'dCC', 0], ['adoption_ref', 'dAd', 0], ['continuation_ref', 'dCont', 0],
  ['authorization_ref', 'dAnyAuth', 0], ['rejection_ref', 'dRej', 0],
  ['product_ref', 'dProd', 0], ['artifact_ref', 'dProd', 0],
];

const tableRegistry = new Map(); // table -> [{col, set, numeric}]
for (const t of tables) {
  const entries = [];
  for (const [col, setName, numeric] of REG) {
    if (!colsOf[t].includes(col)) continue;
    let name = setName;
    if (col === 'control_intent_id') {
      if (t === 'factory_discovery_diagnosis_reports') name = 'dDiscCI';
      else if (t === 'factory_readiness_assessments') name = 'dReadCI';
      else if (t === 'factory_normalization_proposals') name = 'dCtrlCI';
      else continue; // discovery/readiness CI tables own the intents (CASCADE parents)
    }
    entries.push({ col, values: S[name], numeric });
  }
  if (t === 'factory_transition_obligations') {
    entries.push({ col: 'subject_ref', values: S.dSubj, numeric: 0 });
    entries.push({ col: 'source_ref', values: S.dTransSrc, numeric: 0 });
  }
  // tables whose lineage column is their bare primary key
  if (t === 'projects' && colsOf[t].includes('id')) entries.push({ col: 'id', values: S.dP, numeric: 1 });
  if (t === 'repositories' && colsOf[t].includes('id')) entries.push({ col: 'id', values: S.dRepo, numeric: 1 });
  if (t === 'artifact_traces' && colsOf[t].includes('source_id')) entries.push({ col: 'source_id', values: S.dA, numeric: 1 });
  if (entries.length) tableRegistry.set(t, entries);
}

const numSet = (arr) => new Set(arr.map(Number));
const compiled = new Map();
for (const [t, entries] of tableRegistry) {
  for (const e of entries) {
    if (!e.values) throw new Error(`registry entry with undefined set: table=${t} col=${e.col}`);
  }
  compiled.set(t, entries.map((e) => ({ col: e.col, numeric: !!e.numeric, set: e.numeric ? numSet(e.values) : new Set(e.values.map(String)) })));
}

function rowDoomed(table, row) {
  if (table === 'activity_log') {
    const n = Number(row.entity_id);
    if (row.entity_type === 'project') return dP.includes(n);
    if (row.entity_type === 'epic') return S.dE.includes(n);
    if (row.entity_type === 'task') return S.dT.includes(n);
    if (row.entity_type === 'artifact') return S.dA.includes(n);
    return false;
  }
  const ent = compiled.get(table);
  if (!ent) return false;
  for (const { col, numeric, set } of ent) {
    const v = row[col];
    if (v == null) continue;
    if (numeric) { const n = v instanceof Uint8Array ? NaN : Number(v); if (!Number.isNaN(n) && set.has(n)) return true; }
    else if (set.has(v instanceof Uint8Array ? Buffer.from(v).toString('hex') : String(v))) return true;
  }
  return false;
}

function serializeRow(cols, row) {
  let out = '';
  for (const c of cols) {
    const v = row[c];
    if (v == null) out += '~';
    else if (typeof v === 'number') out += '#' + String(v);
    else if (typeof v === 'bigint') out += '&' + String(v);
    else if (v instanceof Uint8Array) out += '^' + Buffer.from(v).toString('hex');
    else out += '$' + v;
    out += '\x1f';
  }
  return out;
}

function snapshot() {
  const snap = {};
  for (const t of tables) {
    const cols = colsOf[t];
    const rows = q(`SELECT * FROM "${t}"`);
    let doomed = 0;
    const h = createHash('sha256');
    for (const row of rows) {
      if (rowDoomed(t, row)) { doomed += 1; continue; }
      h.update(t); h.update('\x00'); h.update(serializeRow(cols, row));
    }
    snap[t] = { total: rows.length, doomed, digest: h.digest('hex').slice(0, 16) };
  }
  return snap;
}

const before = snapshot();

// ---------- preflight report ----------
console.log(`\nDB: ${DB_PATH}  targets: [${dP.join(', ')}]  keep: [${KEEP.join(', ')}]`);
console.log(`lineage: epics=${S.dE.length} tasks=${S.dT.length} artifacts=${S.dA.length} intents=${S.dI.length} lifecycles=${S.dLC.length} stages=${S.dSt.length} processRuns=${S.dPR.length} orders=${S.dO.length} launches=${S.dL.length} executions=${S.dWX.length} workplaces=${S.dW.length} candidateSets=${S.dCS.length} gateRuns=${S.dGR.length} decisions=${S.dGD.length} revisions=${S.dRev.length} checkpoints=${S.dCP.length} commands=${S.dCmd.length}`);
if (DRY_RUN) {
  console.log('\n--dry-run: no changes made. Run without --dry-run to apply.');
  db.close();
  process.exit(0);
}

// ---------- deletion plan (child-first, foreign_keys=ON) ----------
const del = (table, where, params) => ({ table, where, params });
const plan = [
  // A. workplace subtree (string-ref chain: workplaces -> revisions -> candidate
  //    sets -> gate runs/decisions, plus their dependents and the FK-less
  //    check receipts / transition obligations)
  del('factory_check_receipts', `check_run_ref ${inList(S.dGR)} OR subject_candidate_set_ref ${inList(S.dCS)}`, [...S.dGR, ...S.dCS]),
  del('factory_cell_effect_repair_issues', `gate_decision_key ${inList(S.dGD)} OR candidate_set_ref ${inList(S.dCS)} OR workplace_ref ${inList(S.dW)}`, [...S.dGD, ...S.dCS, ...S.dW]),
  del('factory_cell_effect_receipts', `gate_decision_key ${inList(S.dGD)} OR candidate_set_ref ${inList(S.dCS)} OR workplace_ref ${inList(S.dW)}`, [...S.dGD, ...S.dCS, ...S.dW]),
  del('factory_cell_final_acceptances', `gate_decision_key ${inList(S.dGD)} OR candidate_set_ref ${inList(S.dCS)} OR workplace_ref ${inList(S.dW)}`, [...S.dGD, ...S.dCS, ...S.dW]),
  del('factory_gate_presentation_attempts', `gate_run_ref ${inList(S.dGR)}`, S.dGR),
  del('factory_candidate_set_members', `candidate_set_ref ${inList(S.dCS)}`, S.dCS),
  del('factory_author_candidate_carry_forward_consumptions', `target_candidate_set_ref ${inList(S.dCS)} OR target_workplace_ref ${inList(S.dW)} OR target_process_run_id ${inList(S.dPR)} OR authorization_ref ${inList(S.dCarry)}`, [...S.dCS, ...S.dW, ...S.dPR, ...S.dCarry]),
  del('factory_author_candidate_carry_forward_authorizations', `source_candidate_set_ref ${inList(S.dCS)} OR source_gate_decision_key ${inList(S.dGD)} OR source_workplace_ref ${inList(S.dW)} OR source_process_run_id ${inList(S.dPR)} OR source_lifecycle_run_id ${inList(S.dLC)} OR project_repository_id ${inList(S.dPRs)} OR continuation_ref ${inList(S.dCont)}`, [...S.dCS, ...S.dGD, ...S.dW, ...S.dPR, ...S.dLC, ...S.dPRs, ...S.dCont]),
  del('factory_production_adoption_decisions', `final_gate_run_ref ${inList(S.dGR)} OR author_candidate_set_ref ${inList(S.dCS)} OR reviewer_candidate_set_ref ${inList(S.dCS)} OR source_workplace_ref ${inList(S.dW)} OR source_task_id ${inList(S.dT)} OR project_repository_id ${inList(S.dPRs)} OR continuation_ref ${inList(S.dCont)}`, [...S.dGR, ...S.dCS, ...S.dCS, ...S.dW, ...S.dT, ...S.dPRs, ...S.dCont]),
  del('factory_workplace_gate_decision_heads', `decision_key ${inList(S.dGD)} OR workplace_ref ${inList(S.dW)}`, [...S.dGD, ...S.dW]),
  del('factory_accepted_authority_head', `workplace_ref ${inList(S.dW)}`, S.dW),
  del('factory_transition_obligations', `subject_ref ${inList(S.dSubj)} OR source_ref ${inList(S.dTransSrc)}`, [...S.dSubj, ...S.dTransSrc]),
  del('factory_workplace_dependencies', `workplace_ref ${inList(S.dW)} OR depends_on_workplace_ref ${inList(S.dW)} OR graph_ref ${inList(S.dG)}`, [...S.dW, ...S.dW, ...S.dG]),
  del('factory_workplace_graph_items', `workplace_ref ${inList(S.dW)} OR graph_ref ${inList(S.dG)} OR task_id ${inList(S.dT)}`, [...S.dW, ...S.dG, ...S.dT]),
  del('factory_execution_completion_products', `workplace_ref ${inList(S.dW)} OR execution_id ${inList(S.dWX)} OR work_intent_id ${inList(S.dI)}`, [...S.dW, ...S.dWX, ...S.dI]),
  del('factory_final_presentation_commitments', `workplace_ref ${inList(S.dW)} OR execution_id ${inList(S.dWX)} OR task_id ${inList(S.dT)} OR work_intent_id ${inList(S.dI)}`, [...S.dW, ...S.dWX, ...S.dT, ...S.dI]),
  del('factory_effective_desk_base_receipts', `workplace_ref ${inList(S.dW)} OR execution_ref ${inList(S.dWX)} OR task_id ${inList(S.dT)} OR process_run_id ${inList(S.dPR)} OR project_repository_id ${inList(S.dPRs)}`, [...S.dW, ...S.dWX, ...S.dT, ...S.dPR, ...S.dPRs]),
  del('factory_execution_reservations', `workplace_ref ${inList(S.dW)}`, S.dW),
  del('factory_workplace_park_reasons', `workplace_ref ${inList(S.dW)}`, S.dW),
  del('factory_workplace_recovery_epochs', `workplace_ref ${inList(S.dW)}`, S.dW),
  del('factory_workplace_contributions', `workplace_ref ${inList(S.dW)}`, S.dW),
  del('factory_correction_finding_resolutions', `finding_ref ${inList(S.dF)}`, S.dF),
  del('factory_correction_passes', `trigger_finding_ref ${inList(S.dF)} OR lifecycle_run_id ${inList(S.dLC)} OR chain_id ${inList(S.dCC)}`, [...S.dF, ...S.dLC, ...S.dCC]),
  del('factory_correction_questions', `lifecycle_run_id ${inList(S.dLC)} OR finding_ref ${inList(S.dF)}`, [...S.dLC, ...S.dF]),
  del('factory_correction_chains', `root_lifecycle_run_id ${inList(S.dLC)}`, S.dLC),
  del('factory_correction_findings', `workplace_ref ${inList(S.dW)} OR process_run_id ${inList(S.dPR)} OR lifecycle_run_id ${inList(S.dLC)}`, [...S.dW, ...S.dPR, ...S.dLC]),
  del('factory_candidate_sets', `workplace_ref ${inList(S.dW)} OR production_revision_ref ${inList(S.dRev)} OR subject_candidate_set_ref ${inList(S.dCS)}`, [...S.dW, ...S.dRev, ...S.dCS]),
  del('factory_gate_decisions', `workplace_ref ${inList(S.dW)}`, S.dW),
  del('factory_gate_runs', `workplace_ref ${inList(S.dW)}`, S.dW),
  del('factory_workplace_production_revisions', `workplace_ref ${inList(S.dW)}`, S.dW),
  del('factory_workplace_graphs', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_workplaces', `process_run_id ${inList(S.dPR)}`, S.dPR),
  // B. process subtree -> process runs
  del('factory_protocol_step_runs', `protocol_run_id ${inList(S.dProt)}`, S.dProt),
  del('factory_protocol_runs', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_call_instances', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_recovery_attempts', `recovery_case_id ${inList(S.dRC)}`, S.dRC),
  del('factory_recovery_cases', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_managed_artifact_productions', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_managed_trace_productions', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_node_runs', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_managed_node_submissions', `process_run_id ${inList(S.dPR)} OR execution_id ${inList(S.dWX)} OR task_id ${inList(S.dT)}`, [...S.dPR, ...S.dWX, ...S.dT]),
  del('factory_process_products', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_formalization_acceptance_baselines', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_formalization_solution_contracts', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_development_task_projections', `process_run_id ${inList(S.dPR)} OR task_id ${inList(S.dT)}`, [...S.dPR, ...S.dT]),
  del('factory_development_outputs', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_delivery_outputs', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_delivery_approval_decisions', `request_id ${inList(S.dDeliv)}`, S.dDeliv),
  del('factory_delivery_approval_requests', `process_run_id ${inList(S.dPR)} OR project_id ${inList(dP)} OR epic_id ${inList(S.dE)}`, [...S.dPR, ...dP, ...S.dE]),
  del('factory_development_verification_adoptions', `source_process_run_id ${inList(S.dPR)} OR source_stage_run_id ${inList(S.dSt)} OR source_lifecycle_run_id ${inList(S.dLC)} OR continuation_ref ${inList(S.dCont)}`, [...S.dPR, ...S.dSt, ...S.dLC, ...S.dCont]),
  del('factory_external_effect_events', `action_id ${inList(S.dEA)}`, S.dEA),
  del('factory_external_effect_actions', `process_run_id ${inList(S.dPR)}`, S.dPR),
  del('factory_operator_recovery_consumptions', `authorization_ref ${inList(S.dOprec)}`, S.dOprec),
  del('factory_operator_recovery_authorizations', `task_id ${inList(S.dT)} OR rejection_ref ${inList(S.dRej)}`, [...S.dT, ...S.dRej]),
  del('factory_submission_validation_rejections', `task_id ${inList(S.dT)} OR process_run_id ${inList(S.dPR)}`, [...S.dT, ...S.dPR]),
  del('factory_submission_validation_receipts', `task_id ${inList(S.dT)} OR process_run_id ${inList(S.dPR)}`, [...S.dT, ...S.dPR]),
  del('factory_orphaned_launch_recovery_receipts', `execution_id ${inList(S.dWX)} OR task_id ${inList(S.dT)} OR launch_ref ${inList(S.dL)}`, [...S.dWX, ...S.dT, ...S.dL]),
  del('factory_automatic_spawn_recovery_receipts', `execution_id ${inList(S.dWX)} OR task_id ${inList(S.dT)}`, [...S.dWX, ...S.dT]),
  del('factory_worker_stops', `worker_execution_ref ${inList(S.dWX)}`, S.dWX),
  del('factory_process_transitions', `lifecycle_run_id ${inList(S.dLC)} OR from_stage_run_id ${inList(S.dSt)} OR to_stage_run_id ${inList(S.dSt)}`, [...S.dLC, ...S.dSt, ...S.dSt]),
  del('factory_stage_runs', `lifecycle_run_id ${inList(S.dLC)}`, S.dLC),
  del('factory_process_runs', `project_id ${inList(dP)}`, dP),
  // C. checkpoints, task-level children, intents/proposals/discovery
  del('factory_checkpoints', `project_id ${inList(dP)}`, dP), // self-ref NO ACTION checked at statement end
  del('comments', `task_id ${inList(S.dT)}`, S.dT),
  del('subtasks', `task_id ${inList(S.dT)}`, S.dT),
  del('task_dependencies', `task_id ${inList(S.dT)} OR depends_on_task_id ${inList(S.dT)}`, [...S.dT, ...S.dT]),
  del('task_conflict_keys', `task_id ${inList(S.dT)}`, S.dT),
  del('human_requests', `task_id ${inList(S.dT)}`, S.dT),
  del('integration_intents', `task_id ${inList(S.dT)}`, S.dT),
  del('verification_evidence', `task_id ${inList(S.dT)} OR artifact_id ${inList(S.dA)}`, [...S.dT, ...S.dA]),
  del('artifact_traces', `source_id ${inList(S.dA)}`, S.dA),
  del('runtime_observations', `artifact_id ${inList(S.dA)} OR task_id ${inList(S.dT)} OR epic_id ${inList(S.dE)}`, [...S.dA, ...S.dT, ...S.dE]),
  del('episode_workflows', `epic_id ${inList(S.dE)} OR baseline_artifact_id ${inList(S.dA)}`, [...S.dE, ...S.dA]),
  del('lifecycle_execution_controls', `epic_id ${inList(S.dE)}`, S.dE),
  del('factory_control_intents', `epic_id ${inList(S.dE)} OR authority_intent_id ${inList(S.dI)} OR source_submission_id ${inList(S.dRaw)}`, [...S.dE, ...S.dI, ...S.dRaw]),
  del('factory_discovery_diagnosis_reports', `task_id ${inList(S.dT)} OR control_intent_id ${inList(S.dDiscCI)}`, [...S.dT, ...S.dDiscCI]),
  del('factory_discovery_diagnosis_control_intents', `epic_id ${inList(S.dE)} OR authority_intent_id ${inList(S.dI)}`, [...S.dE, ...S.dI]),
  del('factory_discovery_outcome_certificates', `proposal_id ${inList(S.dProp)} OR epic_id ${inList(S.dE)} OR settlement_id ${inList(S.dDS)}`, [...S.dProp, ...S.dE, ...S.dDS]),
  del('factory_discovery_settlements', `proposal_id ${inList(S.dProp)} OR epic_id ${inList(S.dE)}`, [...S.dProp, ...S.dE]),
  del('factory_readiness_assessments', `task_id ${inList(S.dT)} OR proposal_id ${inList(S.dProp)} OR control_intent_id ${inList(S.dReadCI)}`, [...S.dT, ...S.dProp, ...S.dReadCI]),
  del('factory_readiness_control_intents', `epic_id ${inList(S.dE)} OR authority_intent_id ${inList(S.dI)} OR source_intent_id ${inList(S.dI)} OR proposal_id ${inList(S.dProp)}`, [...S.dE, ...S.dI, ...S.dI, ...S.dProp]),
  del('factory_normalization_proposals', `task_id ${inList(S.dT)} OR source_submission_id ${inList(S.dRaw)} OR control_intent_id ${inList(S.dCtrlCI)}`, [...S.dT, ...S.dRaw, ...S.dCtrlCI]),
  del('factory_raw_submissions', `task_id ${inList(S.dT)} OR intent_id ${inList(S.dI)}`, [...S.dT, ...S.dI]),
  del('factory_proposals', `task_id ${inList(S.dT)} OR intent_id ${inList(S.dI)} OR normalization_proposal_id ${inList(S.dNormProp)} OR source_submission_id ${inList(S.dRaw)}`, [...S.dT, ...S.dI, ...S.dNormProp, ...S.dRaw]),
  del('factory_work_intents', `epic_id ${inList(S.dE)} OR projected_task_id ${inList(S.dT)}`, [...S.dE, ...S.dT]),
  del('factory_failed_gate_recovery_consumptions', `authorization_ref ${inList(S.dFailed)}`, S.dFailed),
  del('factory_failed_gate_recovery_authorizations', `task_id ${inList(S.dT)}`, S.dT),
  del('factory_worker_loss_resume_consumptions', `authorization_ref ${inList(S.dWloss)}`, S.dWloss),
  del('factory_worker_loss_resume_authorizations', `task_id ${inList(S.dT)}`, S.dT),
  // D. orders / launches / lifecycles (RESTRICT children of epics+projects)
  del('factory_launch_controller_leases', `launch_ref ${inList(S.dL)}`, S.dL),
  del('factory_launch_controller_terms', `launch_ref ${inList(S.dL)}`, S.dL), // self-ref NO ACTION at stmt end
  del('factory_launch_requests', `project_id ${inList(dP)}`, dP),
  del('factory_order_runs', `order_ref ${inList(S.dO)} OR lifecycle_run_id ${inList(S.dLC)} OR parent_lifecycle_run_id ${inList(S.dLC)}`, [...S.dO, ...S.dLC, ...S.dLC]),
  del('factory_continuation_prefix_stages', `authorization_ref ${inList(S.dCont)}`, S.dCont),
  del('factory_continuation_authorizations', `child_lifecycle_run_id ${inList(S.dLC)} OR parent_lifecycle_run_id ${inList(S.dLC)} OR order_ref ${inList(S.dO)}`, [...S.dLC, ...S.dLC, ...S.dO]),
  del('factory_orders', `project_id ${inList(dP)}`, dP),
  del('factory_definition_compatibility_receipts', `lifecycle_run_id ${inList(S.dLC)}`, S.dLC),
  del('factory_adoptions', `target_project_id ${inList(dP)} OR target_epic_id ${inList(S.dE)}`, [...dP, ...S.dE]),
  del('factory_resume_directives', `adoption_ref ${inList(S.dAd)}`, S.dAd),
  del('factory_lifecycle_runs', `project_id ${inList(dP)}`, dP),
  // C'. artifacts -> tasks -> epics
  del('artifacts', `project_id ${inList(dP)}`, dP), // parent_artifact_id self-ref at stmt end
  del('tasks', `epic_id ${inList(S.dE)}`, S.dE),   // generated_from_task_id self-ref at stmt end
  del('epics', `project_id ${inList(dP)}`, dP),
  // E. workers, receipts, project-adjacent stores, FK-less logs
  del('worker_executions', `project_id ${inList(dP)}`, dP),
  del('factory_process_outcome_certificates', `project_id ${inList(dP)}`, dP),
  del('factory_replay_capsules', `project_id ${inList(dP)}`, dP),
  del('repository_checkouts', `project_repository_id ${inList(S.dPRs)}`, S.dPRs),
  del('project_repositories', `project_id ${inList(dP)}`, dP),
  del('repositories', `id NOT IN (SELECT repository_id FROM project_repositories)`, []), // orphaned only; keeps shared repos
  del('trusted_providers', `project_id ${inList(dP)}`, dP),
  del('command_receipts', `command_id ${inList(S.dCmd)}`, S.dCmd), // lifecycle_events CASCADE
  del('lifecycle_events', `command_id ${inList(S.dCmd)} OR task_id ${inList(S.dT)}`, [...S.dCmd, ...S.dT]),
  del('activity_log',
    `(entity_type='project' AND CAST(entity_id AS INTEGER) ${inList(dP)}) OR (entity_type='epic' AND CAST(entity_id AS INTEGER) ${inList(S.dE)}) OR (entity_type='task' AND CAST(entity_id AS INTEGER) ${inList(S.dT)}) OR (entity_type='artifact' AND CAST(entity_id AS INTEGER) ${inList(S.dA)})`,
    [...dP, ...S.dE, ...S.dT, ...S.dA]),
  del('factory_sealed_product_aliases', `product_ref ${inList(S.dProd)}`, S.dProd),
  // F. the projects themselves
  del('projects', `id ${inList(dP)}`, dP),
];

// ---------- execute inside one transaction ----------
// Capture EVERY delete-firing trigger — not just the 8 named *immutable_delete*:
// there are 40 more *no_delete* triggers (check receipts, gate decisions,
// workplaces chain, recoveries, ...) that RAISE(ABORT) on DELETE and must be
// dropped inside the transaction and recreated from the captured SQL after.
const triggers = q("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name")
  .filter((t) => /\bDELETE\b/i.test(t.sql));
const totalTriggersBefore = ids("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger'")[0];
if (triggers.length === 0) throw new Error('no delete-firing triggers found — refusing to run');

console.log('\n--- DELETING ---');
const deleted = {};
let inTx = false;
try {
  db.exec('BEGIN IMMEDIATE');
  inTx = true;
  for (const t of triggers) db.exec(`DROP TRIGGER "${t.name}"`);

  for (const step of plan) {
    if (!step.params.length && !step.where.includes('NOT IN')) continue; // idempotent skip: empty value set
    const info = db.prepare(`DELETE FROM "${step.table}" WHERE ${step.where}`).run(...step.params);
    if (info.changes > 0) deleted[step.table] = (deleted[step.table] || 0) + info.changes;
  }

  // recreate the captured triggers BEFORE verification so COMMIT restores the
  // exact trigger surface; the finally-block below is only a safety net
  for (const t of triggers) {
    const present = q("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?", [t.name]).length;
    if (!present) db.exec(t.sql);
  }

  // ---------- verify inside the transaction ----------
  const fkViolations = q('PRAGMA foreign_key_check');
  if (fkViolations.length !== 0) fail(`foreign_key_check: ${fkViolations.length} violations — ROLLING BACK`);

  const still = ids(`SELECT id FROM projects WHERE id ${inList(dP)}`, dP);
  if (dP.length && still.length) fail(`projects still present: ${still.join(', ')}`);
  const keepRows = q(`SELECT id, name FROM projects WHERE id IN (${ph(KEEP.length)}) ORDER BY id`, KEEP);
  if (dP.length && keepRows.length !== KEEP.length) fail(`keep projects missing: expected [${KEEP}] got [${keepRows.map((r) => r.id).join(', ')}]`);

  const delTriggersAfter = q("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").filter((t) => /\bDELETE\b/i.test(t.sql));
  if (delTriggersAfter.length !== triggers.length) fail(`delete-firing trigger count after recreate: ${delTriggersAfter.length} != ${triggers.length}`);
  const totalTriggersInTx = ids("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger'")[0];
  if (totalTriggersInTx !== totalTriggersBefore) fail(`total trigger count in tx: ${totalTriggersInTx} != ${totalTriggersBefore}`);

  const after = snapshot();
  for (const t of tables) {
    const b = before[t];
    const a = after[t];
    if (a.doomed !== 0) fail(`sweep ${t}: ${a.doomed} rows still match deleted lineage`);
    if (b.total - b.doomed !== a.total - a.doomed || b.digest !== a.digest) {
      fail(`byte-identity ${t}: rows ${b.total - b.doomed} -> ${a.total - a.doomed}, digest ${b.digest} -> ${a.digest}`);
    }
  }

  if (failures === 0) {
    db.exec('COMMIT');
    inTx = false;
    console.log('\n--- COMMITTED ---');
  } else {
    db.exec('ROLLBACK');
    inTx = false;
    console.log('\n--- ROLLED BACK (verification failed) ---');
  }
} catch (error) {
  if (inTx) { try { db.exec('ROLLBACK'); } catch { /* not in tx */ } }
  console.error('ERROR:', error.message);
  process.exitCode = 1;
} finally {
  // triggers must exist regardless of outcome
  for (const t of triggers) {
    const present = q("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?", [t.name]).length;
    if (!present) {
      try { db.exec(t.sql); console.log(`restored trigger ${t.name}`); } catch (e) { console.error(`TRIGGER RESTORE FAILED ${t.name}: ${e.message}`); process.exitCode = 1; }
    }
  }
}

// ---------- report ----------
const totalDeleted = Object.values(deleted).reduce((a, b) => a + b, 0);
if (totalDeleted === 0) console.log('\nNOTHING TO DELETE (already clean — idempotent no-op)');
for (const [t, n] of Object.entries(deleted).sort(([a], [b]) => a.localeCompare(b))) console.log(`DELETED ${t}: ${n}`);
console.log(`DELETED TOTAL: ${totalDeleted}`);

const afterSnap = snapshot();
let keptTables = 0;
for (const t of tables) {
  const b = before[t];
  const a = afterSnap[t];
  const keepCount = b.total - b.doomed;
  if (keepCount > 0 || b.doomed > 0) {
    keptTables += 1;
    const good = keepCount === a.total - a.doomed && b.digest === a.digest && a.doomed === 0;
    console.log(`${good ? 'KEEP-OK' : 'KEEP-BAD'} ${t}: before=${keepCount} after=${a.total - a.doomed} doomed_before=${b.doomed} doomed_after=${a.doomed} digest=${b.digest === a.digest ? 'match' : 'MISMATCH'}`);
  }
}
console.log(`tables checked for kept-byte-identity: ${keptTables}`);

const fkFinal = q('PRAGMA foreign_key_check').length;
const trigFinal = ids("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger'")[0];
const delTrigFinal = q("SELECT sql FROM sqlite_master WHERE type='trigger'").filter((t) => /\bDELETE\b/i.test(t.sql)).length;
const projectsFinal = q('SELECT id FROM projects ORDER BY id').map((r) => r.id);
console.log(`final: foreign_key_check=${fkFinal} triggers_total=${trigFinal} delete_firing_triggers=${delTrigFinal} projects=[${projectsFinal.join(',')}]`);
console.log(failures === 0 && fkFinal === 0 ? 'RESULT: SUCCESS' : `RESULT: ${failures} FAILURE(S)`);
db.close();
if (failures !== 0 || fkFinal !== 0) process.exitCode = 1;
