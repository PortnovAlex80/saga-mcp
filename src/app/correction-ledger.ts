import type Database from 'better-sqlite3';
import { sha256Hex } from '../shared/canonical-json.js';

/**
 * Correction ledger — durable findings and the pass budget of one correction
 * chain (technical cards and self-correction, §7).
 *
 * Any step can surface a problem; only the authorized owner can revise the
 * affected work. A finding records the exact reviewed subject and revision,
 * the affected outcome and its source, expected versus observed result, the
 * first unsupported link, the responsible target, the requested change, the
 * pass it belongs to and whether it needs an authorized human decision.
 *
 * The engine stays generic: it stores, validates and orders findings. WHICH
 * desk owns a class of defect is decided by the process definition that
 * raises the finding; the ledger only proves that the named target exists in
 * the order's own lifecycle definition and that the subject is real and
 * current — never an arbitrary node name, task id or path.
 *
 * Budget: five substantive passes INCLUDING the original. A local technical
 * retry, a process restart or a duplicate event records no pass. Pass five may
 * finish on a valid approval; an unresolved defect stops there with its real
 * target and grounds. There is no sixth pass.
 */
export const CORRECTION_PASS_LIMIT = 5;

export const CORRECTION_FINDING_ORIGINS = Object.freeze([
  'reviewer', 'verifier', 'automatic-check', 'worker', 'readiness', 'architecture-review',
] as const);
export type CorrectionFindingOrigin = typeof CORRECTION_FINDING_ORIGINS[number];

export interface CorrectionSubject {
  /** Routing class chosen by the raising process (e.g. a verdict subjectRef). */
  readonly subjectRef: string;
  readonly candidateSetRef?: string;
  readonly gateDecisionKey?: string;
}

export interface CorrectionOwner {
  readonly stageId: string;
  readonly nodeId: string;
}

export interface CorrectionFindingInput {
  readonly orderRef: string;
  readonly lifecycleRunId: number;
  readonly processRunId?: number | null;
  readonly workplaceRef?: string | null;
  readonly origin: CorrectionFindingOrigin;
  /** Exact evidence: candidate set, gate decision, check receipt or product ref. */
  readonly sourceRef: string;
  readonly subject: CorrectionSubject;
  readonly outcomeKey?: string | null;
  readonly expected: string;
  readonly observed: string;
  readonly firstUnsupportedLink?: string | null;
  readonly owner: CorrectionOwner;
  readonly requestedChange: string;
  readonly requiresHuman?: boolean;
  readonly question?: string;
}

export interface CorrectionFinding {
  readonly finding_ref: string;
  readonly order_ref: string;
  readonly lifecycle_run_id: number;
  readonly process_run_id: number | null;
  readonly workplace_ref: string | null;
  readonly chain_id: string;
  readonly pass_number: number;
  readonly origin: CorrectionFindingOrigin;
  readonly source_ref: string;
  readonly subject: string;
  readonly outcome_key: string | null;
  readonly expected: string;
  readonly observed: string;
  readonly first_unsupported_link: string | null;
  readonly owner_stage_id: string;
  readonly owner_node_id: string;
  readonly requested_change: string;
  readonly requires_human: number;
  readonly question: string | null;
  readonly created_at: string;
}

export interface CorrectionFindingView extends CorrectionFinding {
  readonly status: 'open' | 'resolved' | 'superseded';
}

export type SubstantivePassKind = 'original' | 'planning' | 'architecture-amendment' | 'revision';

export interface CorrectionChainView {
  readonly chainId: string;
  readonly orderRef: string;
  readonly passLimit: number;
  readonly passes: readonly { passNumber: number; kind: SubstantivePassKind; lifecycleRunId: number; triggerFindingRef: string | null }[];
  readonly openFindings: readonly CorrectionFindingView[];
  readonly closedFindings: readonly CorrectionFindingView[];
}

const text = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`CORRECTION_${label}_REQUIRED`);
  return value;
};

export function ensureCorrectionChain(db: Database.Database, input: {
  orderRef: string;
  rootLifecycleRunId: number;
  passLimit?: number;
}): string {
  const orderRef = text(input.orderRef, 'ORDER');
  const existing = (db.prepare('SELECT chain_id FROM factory_correction_chains WHERE order_ref=?').get(orderRef) as { chain_id: string } | undefined);
  if (existing) return existing.chain_id;
  const chainId = `chain:${orderRef}`;
  // Pass 1 is the original: the first planning pass of the order is the first
  // of the five, not a free extra round.
  db.prepare('INSERT INTO factory_correction_chains (chain_id,order_ref,root_lifecycle_run_id,pass_limit) VALUES (?,?,?,?)')
    .run(chainId, orderRef, input.rootLifecycleRunId, input.passLimit ?? CORRECTION_PASS_LIMIT);
  db.prepare(`INSERT INTO factory_correction_passes (chain_id,pass_number,kind,lifecycle_run_id) VALUES (?,1,'original',?)`)
    .run(chainId, input.rootLifecycleRunId);
  return chainId;
}

export function readCorrectionChainId(db: Database.Database, orderRef: string): string | null {
  const row = db.prepare('SELECT chain_id FROM factory_correction_chains WHERE order_ref=?').get(orderRef) as { chain_id: string } | undefined;
  return row?.chain_id ?? null;
}

/** Next substantive pass number for the chain (1 = the original pass). */
export function nextCorrectionPass(db: Database.Database, chainId: string): number {
  const row = db.prepare('SELECT MAX(pass_number) AS n FROM factory_correction_passes WHERE chain_id=?').get(chainId) as { n: number | null };
  return (row?.n ?? 0) + 1;
}

/**
 * Record one substantive pass by its NUMBER. The caller (the routing policy of
 * the process) decides which pass an event belongs to; the ledger proves the
 * numbering is gap-free and bounded. Redelivery of the same pass — a restart,
 * a duplicate transition — returns the recorded number and never adds one.
 * Throws `CORRECTION_CHAIN_EXHAUSTED` when the limit is reached: the chain
 * never gets a sixth pass.
 */
export function recordSubstantivePass(db: Database.Database, input: {
  chainId: string;
  passNumber: number;
  kind: SubstantivePassKind;
  lifecycleRunId: number;
  triggerFindingRef?: string | null;
}): number {
  return db.transaction(() => {
    const chain = db.prepare('SELECT pass_limit FROM factory_correction_chains WHERE chain_id=?').get(input.chainId) as { pass_limit: number } | undefined;
    if (!chain) throw new Error('CORRECTION_CHAIN_UNKNOWN');
    if (!Number.isSafeInteger(input.passNumber) || input.passNumber < 1) throw new Error('CORRECTION_PASS_NUMBER_INVALID');
    const recorded = db.prepare('SELECT pass_number FROM factory_correction_passes WHERE chain_id=? AND pass_number=?')
      .get(input.chainId, input.passNumber) as { pass_number: number } | undefined;
    if (recorded) return recorded.pass_number;
    if (input.passNumber > chain.pass_limit) throw new Error('CORRECTION_CHAIN_EXHAUSTED');
    if (input.passNumber !== nextCorrectionPass(db, input.chainId)) throw new Error('CORRECTION_PASS_OUT_OF_ORDER');
    db.prepare(`INSERT INTO factory_correction_passes
      (chain_id,pass_number,kind,lifecycle_run_id,trigger_finding_ref) VALUES (?,?,?,?,?)`)
      .run(input.chainId, input.passNumber, input.kind, input.lifecycleRunId, input.triggerFindingRef ?? null);
    return input.passNumber;
  })();
}

/** Number of the pass currently in progress (1 before anything is recorded). */
export function currentCorrectionPass(db: Database.Database, chainId: string): number {
  return Math.max(1, nextCorrectionPass(db, chainId) - 1);
}

/**
 * Validate and persist a finding. The target must be a stage of the order's
 * own lifecycle definition and a node the raising process declares; the
 * subject must be real and current. Rejects malformed, stale and cross-project
 * decisions before anything is scheduled.
 */
export function recordCorrectionFinding(
  db: Database.Database,
  input: CorrectionFindingInput,
  options: { knownNodes?: (owner: CorrectionOwner) => boolean } = {},
): CorrectionFinding {
  return db.transaction(() => {
    if (!CORRECTION_FINDING_ORIGINS.includes(input.origin)) throw new Error('CORRECTION_ORIGIN_INVALID');
    const orderRef = text(input.orderRef, 'ORDER');
    const sourceRef = text(input.sourceRef, 'SOURCE');
    const expected = text(input.expected, 'EXPECTED');
    const observed = text(input.observed, 'OBSERVED');
    const requestedChange = text(input.requestedChange, 'REQUESTED_CHANGE');
    const subjectRef = text(input.subject.subjectRef, 'SUBJECT');
    const owner = {
      stageId: text(input.owner.stageId, 'OWNER_STAGE'),
      nodeId: text(input.owner.nodeId, 'OWNER_NODE'),
    };

    const run = db.prepare('SELECT id,project_id,definition_snapshot FROM factory_lifecycle_runs WHERE id=?')
      .get(input.lifecycleRunId) as { id: number; project_id: number; definition_snapshot: string } | undefined;
    if (!run) throw new Error('CORRECTION_RUN_NOT_FOUND');
    const order = db.prepare('SELECT project_id FROM factory_orders WHERE order_ref=?').get(orderRef) as { project_id: number } | undefined;
    if (!order || order.project_id !== run.project_id) throw new Error('CORRECTION_ORDER_MISMATCH');

    const definition = JSON.parse(run.definition_snapshot) as { stages?: { id: string }[] };
    const stageIds = (definition.stages ?? []).map(stage => stage.id);
    if (!stageIds.includes(owner.stageId)) throw new Error(`CORRECTION_OWNER_STAGE_UNKNOWN: ${owner.stageId}`);
    if (options.knownNodes && !options.knownNodes(owner)) throw new Error(`CORRECTION_OWNER_NODE_UNKNOWN: ${owner.nodeId}`);

    let processRunId: number | null = null;
    if (input.processRunId !== undefined && input.processRunId !== null) {
      const stage = db.prepare('SELECT id FROM factory_stage_runs WHERE process_run_id=? AND lifecycle_run_id=? LIMIT 1')
        .get(input.processRunId, run.id);
      if (!stage) throw new Error('CORRECTION_PROCESS_RUN_FOREIGN');
      processRunId = input.processRunId;
    }
    let workplaceRef: string | null = null;
    if (input.workplaceRef) {
      const workplace = db.prepare('SELECT process_run_id FROM factory_workplaces WHERE workplace_ref=?').get(input.workplaceRef) as { process_run_id: number } | undefined;
      if (!workplace) throw new Error('CORRECTION_WORKPLACE_NOT_FOUND');
      if (processRunId !== null && workplace.process_run_id !== processRunId) throw new Error('CORRECTION_WORKPLACE_FOREIGN');
      if (processRunId === null) processRunId = workplace.process_run_id;
      workplaceRef = input.workplaceRef;
    }

    // The subject must be real and CURRENT for its workplace: the accepted
    // authority head names the exact author set (ADR-053 — no "latest", no
    // recency); anything else is stale evidence, never authority.
    if (input.subject.candidateSetRef) {
      const set = db.prepare('SELECT workplace_ref,role,subject_candidate_set_ref FROM factory_candidate_sets WHERE candidate_set_ref=?')
        .get(input.subject.candidateSetRef) as { workplace_ref: string; role: string; subject_candidate_set_ref: string | null } | undefined;
      if (!set) throw new Error('CORRECTION_SUBJECT_NOT_FOUND');
      if (workplaceRef && set.workplace_ref !== workplaceRef) throw new Error('CORRECTION_SUBJECT_FOREIGN');
      const subjectWorkplace = set.role === 'reviewer' && set.subject_candidate_set_ref ? set : null;
      const authorRef = subjectWorkplace ? subjectWorkplace.subject_candidate_set_ref : input.subject.candidateSetRef;
      const head = db.prepare('SELECT accepted_author_candidate_set_ref FROM factory_accepted_authority_head WHERE workplace_ref=?')
        .get(set.workplace_ref) as { accepted_author_candidate_set_ref: string } | undefined;
      if (head && head.accepted_author_candidate_set_ref !== authorRef) throw new Error('CORRECTION_SUBJECT_STALE');
      if (processRunId === null) {
        const setWorkplace = db.prepare('SELECT process_run_id FROM factory_workplaces WHERE workplace_ref=?').get(set.workplace_ref) as { process_run_id: number } | undefined;
        processRunId = setWorkplace?.process_run_id ?? null;
      }
      if (!workplaceRef) workplaceRef = set.workplace_ref;
    } else if (input.subject.gateDecisionKey) {
      const decision = db.prepare('SELECT workplace_ref,subject_candidate_set_ref FROM factory_gate_decisions WHERE decision_key=?')
        .get(input.subject.gateDecisionKey) as { workplace_ref: string; subject_candidate_set_ref: string } | undefined;
      if (!decision) throw new Error('CORRECTION_SUBJECT_NOT_FOUND');
      if (workplaceRef && decision.workplace_ref !== workplaceRef) throw new Error('CORRECTION_SUBJECT_FOREIGN');
      const subject = db.prepare('SELECT subject_candidate_set_ref FROM factory_candidate_sets WHERE candidate_set_ref=?')
        .get(decision.subject_candidate_set_ref) as { subject_candidate_set_ref: string | null } | undefined;
      const head = db.prepare('SELECT accepted_author_candidate_set_ref FROM factory_accepted_authority_head WHERE workplace_ref=?')
        .get(decision.workplace_ref) as { accepted_author_candidate_set_ref: string } | undefined;
      if (head && head.accepted_author_candidate_set_ref !== (subject?.subject_candidate_set_ref ?? decision.subject_candidate_set_ref)) throw new Error('CORRECTION_SUBJECT_STALE');
    } else {
      throw new Error('CORRECTION_SUBJECT_REQUIRED');
    }

    const requiresHuman = input.requiresHuman === true;
    const question = input.question?.trim() || null;
    if (requiresHuman && !question) throw new Error('CORRECTION_QUESTION_REQUIRED');

    const chainId = ensureCorrectionChain(db, { orderRef, rootLifecycleRunId: run.id });
    const passNumber = currentCorrectionPass(db, chainId);
    const subject = JSON.stringify({
      subjectRef,
      ...(input.subject.candidateSetRef ? { candidateSetRef: input.subject.candidateSetRef } : {}),
      ...(input.subject.gateDecisionKey ? { gateDecisionKey: input.subject.gateDecisionKey } : {}),
    });
    const findingRef = `finding:${sha256Hex({ orderRef, sourceRef, subject, owner, requestedChange, passNumber })}`;
    db.prepare(`INSERT OR IGNORE INTO factory_correction_findings
      (finding_ref,order_ref,lifecycle_run_id,process_run_id,workplace_ref,chain_id,pass_number,origin,
       source_ref,subject,outcome_key,expected,observed,first_unsupported_link,owner_stage_id,owner_node_id,
       requested_change,requires_human,question)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(findingRef, orderRef, run.id, processRunId, workplaceRef, chainId, passNumber, input.origin,
        sourceRef, subject, input.outcomeKey ?? null, expected, observed, input.firstUnsupportedLink ?? null,
        owner.stageId, owner.nodeId, requestedChange, requiresHuman ? 1 : 0, question);
    return db.prepare('SELECT * FROM factory_correction_findings WHERE finding_ref=?').get(findingRef) as CorrectionFinding;
  })();
}

/**
 * Close, supersede or reopen a finding — by APPENDING a resolution. Only a run
 * of the finding's own order lineage may write: the owner revising in place,
 * its revision continuation, or a later stage of the same lineage proving the
 * outcome. Another order's run is an unauthorized write and changes nothing.
 */
export function resolveCorrectionFinding(db: Database.Database, input: {
  findingRef: string;
  status: 'resolved' | 'superseded' | 'reopened';
  resolutionRef: string;
  passNumber: number;
  /** The lifecycle run that produced the evidence this resolution cites. */
  resolvedBy: { readonly lifecycleRunId: number };
}): void {
  const resolutionRef = text(input.resolutionRef, 'RESOLUTION');
  db.transaction(() => {
    const finding = db.prepare('SELECT order_ref FROM factory_correction_findings WHERE finding_ref=?').get(input.findingRef) as { order_ref: string } | undefined;
    if (!finding) throw new Error('CORRECTION_FINDING_NOT_FOUND');
    const sameLineage = db.prepare('SELECT 1 AS present FROM factory_order_runs WHERE order_ref=? AND lifecycle_run_id=?')
      .get(finding.order_ref, input.resolvedBy.lifecycleRunId);
    if (!sameLineage) throw new Error('CORRECTION_RESOLUTION_UNAUTHORIZED');
    const prior = db.prepare('SELECT id FROM factory_correction_finding_resolutions WHERE finding_ref=? AND status=? AND resolution_ref=? AND pass_number=?')
      .get(input.findingRef, input.status, resolutionRef, input.passNumber);
    if (prior) return; // idempotent redelivery
    db.prepare('INSERT INTO factory_correction_finding_resolutions (finding_ref,status,resolution_ref,pass_number) VALUES (?,?,?,?)')
      .run(input.findingRef, input.status, resolutionRef, input.passNumber);
  })();
}

function findingStatus(db: Database.Database, findingRef: string): 'open' | 'resolved' | 'superseded' {
  const last = db.prepare('SELECT status FROM factory_correction_finding_resolutions WHERE finding_ref=? ORDER BY id DESC LIMIT 1')
    .get(findingRef) as { status: 'resolved' | 'superseded' | 'reopened' } | undefined;
  if (!last || last.status === 'reopened') return 'open';
  return last.status;
}

export function listCorrectionFindings(db: Database.Database, input: {
  chainId?: string;
  lifecycleRunId?: number;
  status?: 'open' | 'resolved' | 'superseded';
} = {}): CorrectionFindingView[] {
  const clause: string[] = [];
  const args: unknown[] = [];
  if (input.chainId) { clause.push('chain_id=?'); args.push(input.chainId); }
  if (input.lifecycleRunId) { clause.push('lifecycle_run_id=?'); args.push(input.lifecycleRunId); }
  const rows = db.prepare(`SELECT * FROM factory_correction_findings ${clause.length ? 'WHERE ' + clause.join(' AND ') : ''} ORDER BY pass_number, created_at, finding_ref`)
    .all(...args) as CorrectionFinding[];
  return rows
    .map(row => ({ ...row, status: findingStatus(db, row.finding_ref) }))
    .filter(row => !input.status || row.status === input.status);
}

/**
 * Deterministic choice among open findings: the earliest necessary correction
 * in lifecycle order wins; every other finding stays open and is re-evaluated
 * after the owner revises. A human decision is never outranked by a local
 * repair of the same chain: when both exist, the question is answered first.
 */
export function earliestCorrection(
  findings: readonly CorrectionFindingView[],
  stageOrder: readonly string[],
): CorrectionFindingView | null {
  const open = findings.filter(finding => finding.status === 'open');
  const human = open.filter(finding => finding.requires_human === 1)
    .sort((a, b) => a.finding_ref.localeCompare(b.finding_ref));
  if (human.length > 0) return human[0]!;
  const rank = (finding: CorrectionFindingView): number => {
    const index = stageOrder.indexOf(finding.owner_stage_id);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...open].sort((a, b) => rank(a) - rank(b)
    || a.owner_node_id.localeCompare(b.owner_node_id)
    || a.pass_number - b.pass_number
    || a.finding_ref.localeCompare(b.finding_ref))[0] ?? null;
}

export function readCorrectionChain(db: Database.Database, orderRef: string): CorrectionChainView | null {
  const chainId = readCorrectionChainId(db, orderRef);
  if (!chainId) return null;
  const chain = db.prepare('SELECT pass_limit FROM factory_correction_chains WHERE chain_id=?').get(chainId) as { pass_limit: number };
  const passRows = db.prepare('SELECT pass_number,kind,lifecycle_run_id,trigger_finding_ref FROM factory_correction_passes WHERE chain_id=? ORDER BY pass_number')
    .all(chainId) as { pass_number: number; kind: SubstantivePassKind; lifecycle_run_id: number; trigger_finding_ref: string | null }[];
  const findings = listCorrectionFindings(db, { chainId });
  return {
    chainId, orderRef, passLimit: chain.pass_limit,
    passes: passRows.map(row => ({
      passNumber: row.pass_number, kind: row.kind, lifecycleRunId: row.lifecycle_run_id, triggerFindingRef: row.trigger_finding_ref,
    })),
    openFindings: findings.filter(finding => finding.status === 'open'),
    closedFindings: findings.filter(finding => finding.status !== 'open'),
  };
}

/** Pause for an authorized human decision with the precise question and resume point. */
export function askHuman(db: Database.Database, input: {
  findingRef: string;
  lifecycleRunId: number;
  question: string;
  options?: readonly string[];
  resumePoint: string;
}): string {
  const question = text(input.question, 'QUESTION');
  const resumePoint = text(input.resumePoint, 'RESUME_POINT');
  const questionRef = `question:${sha256Hex({ findingRef: input.findingRef, question, resumePoint })}`;
  db.prepare(`INSERT OR IGNORE INTO factory_correction_questions
    (question_ref,finding_ref,lifecycle_run_id,question,options,resume_point) VALUES (?,?,?,?,?,?)`)
    .run(questionRef, input.findingRef, input.lifecycleRunId, question, JSON.stringify(input.options ?? []), resumePoint);
  return questionRef;
}

/** Answer a pending human question once; `orderRef` scopes the read to the operator's own order. */
export function answerQuestion(db: Database.Database, input: {
  questionRef: string;
  orderRef: string;
  answer: string;
  actorId: string;
}): { findingRef: string; resumePoint: string } {
  const answer = text(input.answer, 'ANSWER');
  const actorId = text(input.actorId, 'ACTOR');
  const orderRef = text(input.orderRef, 'ORDER');
  return db.transaction(() => {
    const row = db.prepare(
      `SELECT q.finding_ref,q.resume_point,q.answer,f.order_ref AS order_ref
         FROM factory_correction_questions q JOIN factory_correction_findings f ON f.finding_ref=q.finding_ref
        WHERE q.question_ref=?`,
    ).get(input.questionRef) as { finding_ref: string; resume_point: string; answer: string | null; order_ref: string } | undefined;
    if (!row || row.order_ref !== orderRef) throw new Error('CORRECTION_QUESTION_NOT_FOUND');
    if (row.answer !== null) {
      if (row.answer !== answer) throw new Error('CORRECTION_QUESTION_ALREADY_ANSWERED');
      return { findingRef: row.finding_ref, resumePoint: row.resume_point };
    }
    db.prepare('UPDATE factory_correction_questions SET answer=?,answered_by=?,answered_at=datetime(\'now\') WHERE question_ref=? AND answer IS NULL')
      .run(answer, actorId, input.questionRef);
    return { findingRef: row.finding_ref, resumePoint: row.resume_point };
  })();
}
