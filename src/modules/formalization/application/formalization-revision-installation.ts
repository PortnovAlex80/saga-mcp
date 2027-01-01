import type { KernelHandler, KernelHandlerContext } from '../../../process-modules/application/kernel-handler-registry.js';
import type { CheckProvider } from '../../../process-modules/domain/workplace/gate.js';
import { encodeCheckDiagnostic } from '../../../process-modules/domain/workplace/check-diagnostic.js';
import {
  deserializeWorkplaceRef,
  serializeWorkplaceRef,
} from '../../../process-modules/domain/workplace/workplace-ref.js';
import { isWorkplaceProductionSnapshot } from '../../../process-modules/shared/workplace-production-snapshot.js';
import { sha256Hex } from '../../../shared/canonical-json.js';
import type { CandidateSetReaderPort } from '../../../application/ports/candidate-set-reader.js';
import type {
  AcceptedCandidateAuthority,
  PostAcceptanceEffect,
  PostAcceptanceEffectResult,
} from '../../../process-modules/application/post-acceptance-effects.js';
import type { ProductRef } from '../../../process-modules/domain/spi/production-envelope.js';
import {
  createFormalizationAcceptProductsEffect,
} from './formalization-accept-products-effect.js';
import {
  FORMALIZATION_PROCESS_MODULE_REF,
} from '../../../process-modules/lifecycles/product-delivery-module-contracts.js';
/** The ledger surface the revision desks use — injected, never imported. */
export interface CorrectionLedgerPort {
  recordFinding(db: DatabaseHandle, input: {
    orderRef: string;
    lifecycleRunId: number;
    processRunId?: number | null;
    workplaceRef?: string | null;
    origin: string;
    sourceRef: string;
    subject: { subjectRef: string; candidateSetRef?: string };
    outcomeKey?: string | null;
    expected: string;
    observed: string;
    firstUnsupportedLink?: string | null;
    owner: { stageId: string; nodeId: string };
    requestedChange: string;
    requiresHuman?: boolean;
    question?: string;
  }): { findingRef: string };
  resolveFinding(db: DatabaseHandle, input: {
    findingRef: string;
    status: 'resolved' | 'superseded' | 'reopened';
    resolutionRef: string;
    passNumber: number;
    resolvedBy: { readonly lifecycleRunId: number };
  }): void;
  openFindingRefs(db: DatabaseHandle, chainId: string): ReadonlySet<string>;
}

// Shared revision constants. They live HERE (not in the module definition)
// because the definition's IIFE imports this module — a definition-side
// declaration would be a circular-initialization hazard.
export const FORMALIZATION_REVISION_PROCESS_MODULE_REF = {
  name: 'solution-formalization-revision',
  version: '1.0.0',
} as const;

/** Kernel handler that selects the earliest owner node and routes there. */
export const FORMALIZATION_REVISION_DISPATCH_HANDLER_ID =
  'formalization-revision-dispatch';

/**
 * The revision module's own node order for "earliest owner wins" dispatch
 * (technical cards §7 — route by the earliest wrong decision).
 */
export const FORMALIZATION_REVISION_OWNER_NODE_ORDER = [
  'define-product-contract',
  'model-use-cases',
  'define-acceptance-contract',
  'define-architecture-contract',
  'reconcile-what',
] as const;

export type FormalizationRevisionOwnerNode =
  typeof FORMALIZATION_REVISION_OWNER_NODE_ORDER[number];

/**
 * Driver-neutral database handle. The no-sqlite gate forbids the driver import
 * inside a module application layer; the composition root injects the
 * better-sqlite3 handle, typed here structurally.
 */
export interface DatabaseHandle {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number | bigint };
  };
  // better-sqlite3's transaction returns a Transaction callable; the handle
  // only needs to expose it opaquely for the base effect's SqlDatabasePort.
  transaction(fn: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown;
  exec(sql: string): void;
}

/**
 * Installation pieces for the Formalization REVISION module (technical cards
 * §7 — the cross-workshop return). Everything here is deterministic module
 * code: the ledger (`src/app/correction-ledger.ts`) stores, validates and
 * orders; this module decides WHICH desk owns a defect and WHEN a finding is
 * resolved.
 */

// ---------------------------------------------------------------------------
// Identity constants.
// ---------------------------------------------------------------------------

export const FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_ID =
  'formalization-revision.accept-exact-products.v1';
export const FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_VERSION = '1.0.0';
export const FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_DIGEST = sha256Hex({
  effectId: FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_ID,
  version: FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_VERSION,
  invariant: 'accept-exact-products-then-resolve-owned-correction-findings',
});

export const FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_ID =
  'factory.formalization-revision.finding-recorder.v1';
export const FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_VERSION = '1.0.0';
export const FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_DIGEST = sha256Hex({
  providerId: FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_ID,
  version: FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_VERSION,
  invariant: 'record-earlier-owner-missing-link-decisions-as-durable-findings',
});

const REVISION_MODULE_REF =
  `${FORMALIZATION_REVISION_PROCESS_MODULE_REF.name}@${FORMALIZATION_REVISION_PROCESS_MODULE_REF.version}`;
const BASE_MODULE_REF =
  `${FORMALIZATION_PROCESS_MODULE_REF.name}@${FORMALIZATION_PROCESS_MODULE_REF.version}`;

/** Reviewer decision owner prefix → the owning node inside Formalization. */
const DECISION_OWNER_NODE: Record<string, string> = {
  product: 'define-product-contract',
  'use-case': 'model-use-cases',
  acceptance: 'define-acceptance-contract',
  architecture: 'define-architecture-contract',
};

// ---------------------------------------------------------------------------
// Durable revision-request access.
// ---------------------------------------------------------------------------

export interface RevisionRequestFinding {
  readonly findingRef: string;
  readonly ownerStageId: string;
  readonly ownerNodeId: string;
  readonly outcomeKey: string | null;
  readonly expected: string;
  readonly observed: string;
  readonly firstUnsupportedLink: string | null;
  readonly requestedChange: string;
  readonly subjectRef: string;
}

export interface RevisionRequest {
  readonly parentLifecycleRunId: number;
  readonly sourceStageId: string | null;
  readonly reason: string;
  readonly findings: readonly RevisionRequestFinding[];
  readonly answers: readonly { readonly finding_ref: string; readonly answer: string }[];
  readonly correctionChain: {
    readonly chainId: string;
    readonly passNumber: number;
    readonly passLimit: number;
  };
}

/** Read the additive `revisionRequest` of a revision process run (immutable input snapshot). */
export function readRunRevisionRequest(db: DatabaseHandle, processRunId: number): RevisionRequest | null {
  const row = db.prepare(
    'SELECT input_snapshot FROM factory_process_runs WHERE id=?',
  ).get(processRunId) as { input_snapshot: string | null } | undefined;
  if (!row?.input_snapshot) return null;
  let input: unknown;
  try {
    input = JSON.parse(row.input_snapshot);
  } catch {
    return null;
  }
  return readRevisionRequest(input);
}

/** Shape-check the additive input (`$.continuation.externalBaseline.revision`). */
export function readRevisionRequest(input: unknown): RevisionRequest | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = (input as Record<string, unknown>).revisionRequest;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const request = raw as Record<string, unknown>;
  const parentLifecycleRunId = request.parentLifecycleRunId;
  const findings = request.findings;
  const chain = request.correctionChain as Record<string, unknown> | undefined;
  if (!Number.isSafeInteger(parentLifecycleRunId) || (parentLifecycleRunId as number) < 1) {
    throw new Error('FORMALIZATION_REVISION_REQUEST_INVALID: parentLifecycleRunId');
  }
  if (!Array.isArray(findings) || findings.length === 0) {
    throw new Error('FORMALIZATION_REVISION_REQUEST_INVALID: findings');
  }
  if (!chain || !Number.isSafeInteger(chain.passNumber) || (chain.passNumber as number) < 1
    || typeof chain.chainId !== 'string' || !chain.chainId) {
    throw new Error('FORMALIZATION_REVISION_REQUEST_INVALID: correctionChain');
  }
  return {
    parentLifecycleRunId: parentLifecycleRunId as number,
    sourceStageId: typeof request.sourceStageId === 'string' ? request.sourceStageId : null,
    reason: typeof request.reason === 'string' ? request.reason : '',
    findings: (findings as Record<string, unknown>[]).map(finding => ({
      findingRef: String(finding.findingRef ?? ''),
      ownerStageId: String(finding.ownerStageId ?? ''),
      ownerNodeId: String(finding.ownerNodeId ?? ''),
      outcomeKey: typeof finding.outcomeKey === 'string' ? finding.outcomeKey : null,
      expected: String(finding.expected ?? ''),
      observed: String(finding.observed ?? ''),
      firstUnsupportedLink: typeof finding.firstUnsupportedLink === 'string' ? finding.firstUnsupportedLink : null,
      requestedChange: String(finding.requestedChange ?? ''),
      subjectRef: String(finding.subjectRef ?? ''),
    })),
    answers: Array.isArray(request.answers)
      ? (request.answers as Record<string, unknown>[]).map(answer => ({
        finding_ref: String(answer.finding_ref ?? ''),
        answer: String(answer.answer ?? ''),
      }))
      : [],
    correctionChain: {
      chainId: String(chain.chainId),
      passNumber: chain.passNumber as number,
      passLimit: Number.isSafeInteger(chain.passLimit) ? (chain.passLimit as number) : 0,
    },
  };
}

/** The lifecycle run owning a process run (factory_stage_runs is the ownership chain). */
function lifecycleRunIdOf(db: DatabaseHandle, processRunId: number): number | null {
  const row = db.prepare(
    'SELECT lifecycle_run_id FROM factory_stage_runs WHERE process_run_id=? LIMIT 1',
  ).get(processRunId) as { lifecycle_run_id: number } | undefined;
  return row?.lifecycle_run_id ?? null;
}

/** The order a lifecycle run belongs to (factory_order_runs is the lineage). */
function orderRefOf(db: DatabaseHandle, lifecycleRunId: number): string | null {
  const row = db.prepare(
    'SELECT order_ref FROM factory_order_runs WHERE lifecycle_run_id=? ORDER BY ordinal LIMIT 1',
  ).get(lifecycleRunId) as { order_ref: string } | undefined;
  return row?.order_ref ?? null;
}

// ---------------------------------------------------------------------------
// Dispatch — entry at the OWNING node.
// ---------------------------------------------------------------------------

interface DeskArtifactDescriptor {
  readonly artifactId: number;
  readonly artifactType: string;
  readonly code: string | null;
  readonly path: string | null;
  readonly contentHash: string;
  /** Outcome-map files are frozen; the author registers a NEW chained artifact. */
  readonly frozen: boolean;
}

interface DeskSubject {
  readonly nodeId: string;
  readonly candidateSetRef: string;
  readonly productionRevisionRef: string;
  readonly artifacts: readonly DeskArtifactDescriptor[];
}

/**
 * Read the EXACT accepted desk material of one producing cell in a parent
 * process run: accepted authority head → accepted author CandidateSet → sealed
 * Workplace production revision → snapshot artifact ids. Never "latest".
 *
 * `nodeId` is the flow node id (`define-acceptance-contract`), the id space of
 * the module's owner order; `productionCellId` is the base cell's production
 * id (`formalization-acceptance-contract`) — the id the Workplace is keyed by.
 * They are resolved from the installed base module definition, never guessed.
 */
export function readAcceptedDeskSubject(
  db: DatabaseHandle,
  candidateSets: CandidateSetReaderPort,
  input: { parentProcessRunId: number; nodeId: string; productionCellId: string },
): DeskSubject {
  const workplaceRef = serializeWorkplaceRef({
    processRunId: input.parentProcessRunId,
    moduleRef: BASE_MODULE_REF,
    productionCellId: input.productionCellId,
    workKey: 'singleton',
  });
  const head = db.prepare(
    'SELECT accepted_author_candidate_set_ref FROM factory_accepted_authority_head WHERE workplace_ref=?',
  ).get(workplaceRef) as { accepted_author_candidate_set_ref: string } | undefined;
  if (!head) {
    throw new Error(`FORMALIZATION_REVISION_SUBJECT_MISSING: ${input.nodeId}`);
  }
  const candidate = candidateSets.read(head.accepted_author_candidate_set_ref);
  if (!candidate
    || candidate.role !== 'author'
    || candidate.workplaceRef.processRunId !== input.parentProcessRunId
    || candidate.workplaceRef.moduleRef !== BASE_MODULE_REF
    || candidate.workplaceRef.productionCellId !== input.productionCellId
    || !candidate.productionRevisionRef) {
    throw new Error(`FORMALIZATION_REVISION_SUBJECT_FOREIGN: ${input.nodeId}`);
  }
  const revision = db.prepare(
    'SELECT members FROM factory_workplace_production_revisions WHERE revision_ref=?',
  ).get(candidate.productionRevisionRef) as { members: string } | undefined;
  if (!revision) {
    throw new Error(`FORMALIZATION_REVISION_REVISION_MISSING: ${input.nodeId}`);
  }
  const members = JSON.parse(revision.members) as Array<{
    memberKey: string;
    productRef: string;
    contentDigest: string;
  }>;
  const artifacts: DeskArtifactDescriptor[] = [];
  for (const member of members) {
    const productMember = /^product\/([^/]+)\/\d+$/.exec(member.memberKey);
    if (!productMember) continue;
    const schemaId = decodeURIComponent(productMember[1]!);
    const sealed = db.prepare(
      `SELECT material.payload_snapshot
         FROM factory_sealed_product_aliases alias
         JOIN factory_sealed_product_materials material
           ON material.schema_id=alias.schema_id
          AND material.content_digest=alias.content_digest
        WHERE alias.product_ref=? AND alias.schema_id=? AND alias.content_digest=?`,
    ).get(member.productRef, schemaId, member.contentDigest) as
      | { payload_snapshot: string }
      | undefined;
    if (!sealed) continue;
    let snapshot: unknown;
    try {
      snapshot = JSON.parse(sealed.payload_snapshot);
    } catch {
      continue;
    }
    if (!isWorkplaceProductionSnapshot(snapshot)) continue;
    for (const entry of snapshot.artifacts) {
      const row = db.prepare(
        'SELECT id, type, code, path, status, content_hash FROM artifacts WHERE id=?',
      ).get(entry.artifactId) as {
        id: number;
        type: string;
        code: string | null;
        path: string | null;
        status: string;
        content_hash: string | null;
      } | undefined;
      if (!row || !row.content_hash || row.content_hash !== entry.contentHash) continue;
      artifacts.push({
        artifactId: row.id,
        artifactType: row.type,
        code: row.code,
        path: row.path,
        contentHash: row.content_hash,
        // The outcome-map files are frozen at create; the revision chain is a
        // NEW artifact with parentArtifactId (the author's card owns that step).
        frozen: row.type === 'OUTCOME_MAP',
      });
    }
  }
  return {
    nodeId: input.nodeId,
    candidateSetRef: head.accepted_author_candidate_set_ref,
    productionRevisionRef: candidate.productionRevisionRef,
    artifacts,
  };
}

/** The kernel dispatch node: earliest owner wins, exact subjects bound, fail closed. */
export function createRevisionDispatchHandler(deps: {
  db: DatabaseHandle;
  candidateSets: CandidateSetReaderPort;
  /** Flow node id → the base cell's production id (resolved from the installed
   *  base module definition; the Workplace is keyed by the production id). */
  productionCellIdOf(nodeId: string): string;
}): KernelHandler {
  return ctx => {
    let request: RevisionRequest;
    try {
      const parsed = readRevisionRequest(ctx.frame.runInput);
      if (!parsed) throw new Error('FORMALIZATION_REVISION_REQUEST_MISSING');
      request = parsed;
    } catch (error) {
      return failureProduction(ctx, error);
    }
    if (request.findings.length === 0) {
      return failureProduction(ctx, new Error('FORMALIZATION_REVISION_FINDINGS_EMPTY'));
    }
    const orderIndex = new Map<string, number>(
      FORMALIZATION_REVISION_OWNER_NODE_ORDER.map((nodeId, index) => [nodeId as string, index]),
    );
    for (const finding of request.findings) {
      if (!orderIndex.has(finding.ownerNodeId)) {
        return failureProduction(ctx, new Error(
          `FORMALIZATION_REVISION_OWNER_NODE_UNKNOWN: ${finding.ownerNodeId}`,
        ));
      }
    }
    const earliest = [...request.findings].sort((a, b) =>
      (orderIndex.get(a.ownerNodeId) ?? Number.MAX_SAFE_INTEGER)
        - (orderIndex.get(b.ownerNodeId) ?? Number.MAX_SAFE_INTEGER)
      || a.findingRef.localeCompare(b.findingRef))[0]!;
    const ownerIndex = orderIndex.get(earliest.ownerNodeId)!;

    // Warm-start subjects for the owner AND every later suffix desk: the exact
    // accepted material each desk revises. A missing subject fails closed.
    const parentProcessRunId = parentFormalizationProcessRunId(
      deps.db, request.parentLifecycleRunId,
    );
    if (!parentProcessRunId) {
      return failureProduction(ctx, new Error(
        `FORMALIZATION_REVISION_PARENT_STAGE_RUN_MISSING: ${request.parentLifecycleRunId}`,
      ));
    }
    const desks: Record<string, DeskSubject> = {};
    try {
      for (const nodeId of FORMALIZATION_REVISION_OWNER_NODE_ORDER.slice(ownerIndex)) {
        desks[nodeId] = readAcceptedDeskSubject(deps.db, deps.candidateSets, {
          parentProcessRunId, nodeId, productionCellId: deps.productionCellIdOf(nodeId),
        });
      }
    } catch (error) {
      return failureProduction(ctx, error);
    }

    const bindings = {
      revision: {
        ownerNodeId: earliest.ownerNodeId,
        reason: request.reason,
        sourceStageId: request.sourceStageId,
        passNumber: request.correctionChain.passNumber,
        passLimit: request.correctionChain.passLimit,
        chainId: request.correctionChain.chainId,
        findings: request.findings,
        answers: request.answers,
        desks,
      },
    };
    return {
      event: `owner-${earliest.ownerNodeId}`,
      production: {
        schema: 'factory.formalization-revision-dispatch.v1',
        artifactRef: `formalization-revision-dispatch:${ctx.processRunId}:${request.correctionChain.passNumber}`,
        contentHash: sha256Hex(bindings),
        bindings,
      },
    };
  };
}

function parentFormalizationProcessRunId(db: DatabaseHandle, parentLifecycleRunId: number): number | null {
  const row = db.prepare(
    `SELECT process_run_id FROM factory_stage_runs
      WHERE lifecycle_run_id=? AND stage_id='solution-formalization'
      ORDER BY attempt DESC, id DESC LIMIT 1`,
  ).get(parentLifecycleRunId) as { process_run_id: number | null } | undefined;
  return row?.process_run_id ?? null;
}

function failureProduction(ctx: KernelHandlerContext, error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);
  return {
    event: 'failed',
    production: {
      schema: 'factory.formalization-revision-dispatch.v1',
      artifactRef: `formalization-revision-dispatch-failed:${ctx.processRunId}:${sha256Hex(reason)}`,
      contentHash: sha256Hex({ processRunId: ctx.processRunId, error: reason }),
      bindings: { error: reason },
    },
  };
}

// ---------------------------------------------------------------------------
// Review finding recorder — durable cross-desk defects at the review boundary.
// ---------------------------------------------------------------------------

/**
 * Runs inside the FINAL GateRun of every revision cell (the driver executes
 * every plan entry, after the verdict check). It reads the exact verdict
 * product, and for every `missing-link` outcome decision whose owner desk is
 * EARLIER than the reviewed node, records ONE durable correction finding
 * naming that owner node. It never alters the gate decision: the verdict entry
 * alone decides; the recorder only makes the cross-desk defect durable and
 * idempotent (deterministic sourceRef per sealed review set).
 */
export function createRevisionFindingRecorderProvider(deps: {
  db: DatabaseHandle;
  candidateSets: CandidateSetReaderPort;
  ledger: CorrectionLedgerPort;
}): CheckProvider {
  return {
    providerId: FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_ID,
    version: FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_VERSION,
    providerDigest: FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_DIGEST,
    run({ subjectCandidateSetRef, parameters }) {
      const reviewedNode = String(parameters.reviewedNode ?? '');
      if (!reviewedNode) return 'error';
      try {
        const processRunId = Number(parameters.processRunId);
        if (!Number.isSafeInteger(processRunId) || processRunId < 1) return 'error';
        const refs = parameters.assessmentCandidateSetRefs;
        if (!Array.isArray(refs) || refs.length !== 1 || typeof refs[0] !== 'string') return 'error';
        const reviewSet = deps.candidateSets.read(refs[0]) as {
          role: string;
          subjectCandidateSetRef: string | null;
          workplaceRef: { processRunId: number; moduleRef: string; productionCellId: string; workKey: string };
          members: readonly { productRef: { schemaId: string; ref: string; digest: string } }[];
        } | null;
        if (!reviewSet
          || reviewSet.role !== 'reviewer'
          || reviewSet.subjectCandidateSetRef !== subjectCandidateSetRef) return 'error';
        const request = readRunRevisionRequest(deps.db, processRunId);
        if (!request) return 'error';
        const lifecycleRunId = lifecycleRunIdOf(deps.db, processRunId);
        const orderRef = lifecycleRunId === null ? null : orderRefOf(deps.db, lifecycleRunId);
        if (!lifecycleRunId || !orderRef) return 'error';

        const verdictRefs = reviewSet.members
          .map(member => member.productRef)
          .filter(ref => ref.schemaId === 'factory.review-verdict.v1');
        if (verdictRefs.length !== 1 || !verdictRefs[0]!.ref.startsWith('managed-node-submission:')) {
          return 'error';
        }
        const row = deps.db.prepare(
          'SELECT payload_snapshot FROM factory_managed_node_submissions WHERE id=?',
        ).get(Number(verdictRefs[0]!.ref.slice('managed-node-submission:'.length))) as
          | { payload_snapshot: string }
          | undefined;
        if (!row) return 'error';
        const verdict = JSON.parse(row.payload_snapshot) as {
          outcome_decisions?: readonly {
            outcome_key: string;
            decision: string;
            grounds: string;
            owner?: string;
            first_unsupported_link?: string;
          }[];
        };
        const orderIndex = new Map<string, number>(
          FORMALIZATION_REVISION_OWNER_NODE_ORDER.map((nodeId, index) => [nodeId as string, index]),
        );
        const reviewedIndex = orderIndex.get(reviewedNode);
        if (reviewedIndex === undefined) return 'error';

        const workplaceRef = serializeWorkplaceRef(reviewSet.workplaceRef);
        const sourceRef = `formalization-revision-review:${subjectCandidateSetRef}:${refs[0]}`;
        const recorded: string[] = [];
        const open = deps.ledger.openFindingRefs(deps.db, request.correctionChain.chainId);
        for (const decision of verdict.outcome_decisions ?? []) {
          if (decision.decision !== 'missing-link') continue;
          const ownerNode = DECISION_OWNER_NODE[(decision.owner ?? '').split(':')[0]!];
          if (!ownerNode) continue;
          const ownerIndex = orderIndex.get(ownerNode);
          // Stay inside formalization: only an owner EARLIER than the reviewed
          // node leaves this cell. The reviewed node's own defects stay in the
          // normal author repair loop.
          if (ownerIndex === undefined || ownerIndex >= reviewedIndex) continue;
          const finding = deps.ledger.recordFinding(deps.db, {
            orderRef,
            lifecycleRunId,
            processRunId,
            workplaceRef,
            origin: 'reviewer',
            sourceRef,
            subject: { subjectRef: decision.owner ?? ownerNode, candidateSetRef: subjectCandidateSetRef },
            outcomeKey: decision.outcome_key,
            expected: `outcome ${decision.outcome_key} is reconstructable from the reviewed material alone`,
            observed: decision.grounds,
            firstUnsupportedLink: decision.first_unsupported_link ?? null,
            owner: { stageId: 'solution-formalization', nodeId: ownerNode },
            requestedChange: decision.first_unsupported_link
              ? `Supply the first unsupported link: ${decision.first_unsupported_link}`
              : decision.grounds,
          });
          recorded.push(finding.findingRef);
          // A NEW finding replaces the request finding it re-states: the old
          // one is closed as superseded with the new finding ref.
          supersedeReplacedRequestFinding(deps.db, {
            request,
            open,
            ownerNodeId: ownerNode,
            outcomeKey: decision.outcome_key,
            newFindingRef: finding.findingRef,
            childLifecycleRunId: lifecycleRunId,
          }, deps.ledger);
        }
        return recorded.length === 0 ? 'passed' : {
          outcome: 'passed' as const,
          evidenceRefs: recorded.map(ref => encodeCheckDiagnostic({
            code: `revision-finding:${ref}`,
            message: 'recorded for the owning desk',
            subjectRef: reviewedNode,
          })),
        };
      } catch (error) {
        // Fail closed: a decision that could not be made durable must not
        // silently pass the review boundary.
        return {
          outcome: 'failed' as const,
          evidenceRefs: [encodeCheckDiagnostic({
            code: 'revision-finding-recorder',
            message: `could not record the cross-desk finding: ${
              error instanceof Error ? error.message : String(error)
            }`,
            subjectRef: String(parameters.reviewedNode ?? reviewedNode),
          })],
        };
      }
    },
  };
}

function supersedeReplacedRequestFinding(db: DatabaseHandle, input: {
  request: RevisionRequest;
  open: ReadonlySet<string>;
  ownerNodeId: string;
  outcomeKey: string;
  newFindingRef: string;
  childLifecycleRunId: number;
}, ledger: CorrectionLedgerPort): void {
  for (const finding of input.request.findings) {
    if (!input.open.has(finding.findingRef)) continue;
    if (finding.ownerNodeId !== input.ownerNodeId) continue;
    if (finding.outcomeKey !== input.outcomeKey) continue;
    ledger.resolveFinding(db, {
      findingRef: finding.findingRef,
      status: 'superseded',
      resolutionRef: input.newFindingRef,
      passNumber: input.request.correctionChain.passNumber,
      resolvedBy: { lifecycleRunId: input.childLifecycleRunId },
    });
  }
}

/** Request findings whose CURRENT ledger status is still open. */
function openRequestFindings(
  db: DatabaseHandle,
  request: RevisionRequest,
  ledger: CorrectionLedgerPort,
): RevisionRequestFinding[] {
  const open = ledger.openFindingRefs(db, request.correctionChain.chainId);
  return request.findings.filter(finding => open.has(finding.findingRef));
}

// ---------------------------------------------------------------------------
// Accept effect — resolve-on-acceptance.
// ---------------------------------------------------------------------------

/**
 * The revision cells' authoritative effect: the exact base projection
 * (artifact hash transition) PLUS resolve-on-acceptance. When the revised
 * material of a node passes its final gate and this effect commits, every
 * request finding owned by THAT node is resolved against the exact accepted
 * candidate set. Findings owned by later nodes stay open and are re-evaluated
 * when their node runs in the child.
 */
export function createRevisionAcceptProductsEffect(
  db: DatabaseHandle,
  authority: {
    assertPersisted(value: AcceptedCandidateAuthority): void;
    readSealedProduct(ref: ProductRef): unknown;
  },
  ledger: CorrectionLedgerPort,
  resolvers: {
    /** The base cell's production id → its flow node id (the finding owner id
     *  space), resolved from the installed base module definition. */
    ownerNodeIdOf(productionCellId: string): string | null;
  },
): PostAcceptanceEffect {
  // The injected handle in production is the better-sqlite3 database and
  // satisfies the base effect's SqlDatabasePort surface.
  const inner = createFormalizationAcceptProductsEffect(
    db as Parameters<typeof createFormalizationAcceptProductsEffect>[0],
    authority,
  );
  return {
    effectId: FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_ID,
    version: FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_VERSION,
    effectDigest: FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_DIGEST,
    run(input): PostAcceptanceEffectResult | undefined {
      const result = inner.run(input);
      if (result) return result;
      resolveOwnedRequestFindings(db, input.authority, ledger, resolvers);
      return undefined;
    },
  };
}

function resolveOwnedRequestFindings(
  db: DatabaseHandle,
  authority: AcceptedCandidateAuthority,
  ledger: CorrectionLedgerPort,
  resolvers: {
    ownerNodeIdOf(productionCellId: string): string | null;
  },
): void {
  const workplace = deserializeWorkplaceRef(serializeWorkplaceRef(authority.workplaceRef));
  if (workplace.moduleRef !== REVISION_MODULE_REF) return;
  const request = readRunRevisionRequest(db, workplace.processRunId);
  if (!request) return;
  const lifecycleRunId = lifecycleRunIdOf(db, workplace.processRunId);
  if (!lifecycleRunId) return;
  // The Workplace is keyed by the base cell's production id; a finding's
  // owner is the flow node id. Resolve through the installed definition.
  const ownerNodeId = resolvers.ownerNodeIdOf(workplace.productionCellId);
  if (ownerNodeId === null) return;
  for (const finding of openRequestFindings(db, request, ledger)) {
    if (finding.ownerNodeId !== ownerNodeId) continue;
    ledger.resolveFinding(db, {
      findingRef: finding.findingRef,
      status: 'resolved',
      resolutionRef: authority.candidateSetRef,
      passNumber: request.correctionChain.passNumber,
      resolvedBy: { lifecycleRunId },
    });
  }
}


