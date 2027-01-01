import type Database from 'better-sqlite3';
import {
  listCorrectionFindings,
  recordCorrectionFinding,
  resolveCorrectionFinding,
} from '../../../app/correction-ledger.js';
import {
  FORMALIZATION_REVISION_OWNER_NODE_ORDER,
} from '../../../process-modules/modules/formalization/formalization-revision-process-module.js';
import type {
  CorrectionLedgerPort,
  DatabaseHandle,
} from '../application/formalization-revision-installation.js';

/**
 * The correction ledger adapter for the Formalization REVISION module.
 *
 * Layering: the application layer (revision desks) depends on the
 * `CorrectionLedgerPort`; THIS infrastructure adapter is the only place that
 * binds it to `src/app/correction-ledger.ts`. The ledger stores, validates and
 * orders; the module decides WHICH desk owns a defect. `knownNodes` pins the
 * routing target to the module's own node set — never an arbitrary node name.
 */

export function correctionLedgerAdapter(): CorrectionLedgerPort {
  return {
    recordFinding(db, input) {
      const finding = recordCorrectionFinding(db as unknown as Database.Database, {
        orderRef: input.orderRef,
        lifecycleRunId: input.lifecycleRunId,
        ...(input.processRunId !== undefined && input.processRunId !== null
          ? { processRunId: input.processRunId }
          : {}),
        ...(input.workplaceRef ? { workplaceRef: input.workplaceRef } : {}),
        origin: input.origin as Parameters<typeof recordCorrectionFinding>[1]['origin'],
        sourceRef: input.sourceRef,
        subject: input.subject,
        ...(input.outcomeKey !== undefined ? { outcomeKey: input.outcomeKey } : {}),
        expected: input.expected,
        observed: input.observed,
        ...(input.firstUnsupportedLink !== undefined && input.firstUnsupportedLink !== null
          ? { firstUnsupportedLink: input.firstUnsupportedLink }
          : {}),
        owner: input.owner,
        requestedChange: input.requestedChange,
        ...(input.requiresHuman !== undefined ? { requiresHuman: input.requiresHuman } : {}),
        ...(input.question !== undefined ? { question: input.question } : {}),
      }, {
        knownNodes: owner =>
          (FORMALIZATION_REVISION_OWNER_NODE_ORDER as readonly string[]).includes(owner.nodeId),
      });
      return { findingRef: finding.finding_ref };
    },
    resolveFinding(db, input) {
      resolveCorrectionFinding(db as unknown as Database.Database, input);
    },
    openFindingRefs(db, chainId) {
      return new Set(
        listCorrectionFindings(db as unknown as Database.Database, { chainId, status: 'open' })
          .map(finding => finding.finding_ref),
      );
    },
  };
}

/** gap owner (outcome-map vocabulary) → the node that can close it. */
const GAP_OWNER_NODE: Record<string, string> = {
  product: 'define-product-contract',
  'use-case': 'model-use-cases',
  acceptance: 'define-acceptance-contract',
  architecture: 'define-architecture-contract',
  // A human question blocks the whole WHAT; after the operator answers, the
  // earliest desk re-examines with the decision in hand.
  human: 'define-product-contract',
};

export interface FreezeCorrectionFindingInput {
  readonly processRunId: number;
  readonly ownerNode: string;
  readonly outcomeKey: string | null;
  readonly missing: string;
  readonly requiresHuman: boolean;
  readonly question?: string;
  /** The accepted subject the freeze evaluated (the acceptance-cell author set). */
  readonly subjectCandidateSetRef: string;
  /** Deterministic per sealed freeze evaluation. */
  readonly sourceRef: string;
}

/**
 * The ledger boundary at freeze: an open outcome-map gap becomes a durable
 * correction finding BEFORE the fail-closed outcome.
 */
export function createFreezeCorrectionFindingRecorder(deps: {
  db: DatabaseHandle;
}): (input: FreezeCorrectionFindingInput) => void {
  const ledger = correctionLedgerAdapter();
  return input => {
    const lifecycleRunId = lifecycleRunIdOf(deps.db, input.processRunId);
    if (!lifecycleRunId) return;
    const orderRef = orderRefOf(deps.db, lifecycleRunId);
    if (!orderRef) return;
    // Table lookup first; a raw node id is accepted verbatim when the module
    // declares it. Parentheses are load-bearing: `a ?? b ? c : d` would parse
    // as `(a ?? b) ? c : d` and drop every role-label gap (e.g. 'use-case').
    const ownerNode = GAP_OWNER_NODE[input.ownerNode]
      ?? ((FORMALIZATION_REVISION_OWNER_NODE_ORDER as readonly string[]).includes(input.ownerNode)
        ? input.ownerNode
        : null);
    if (!ownerNode) return;
    ledger.recordFinding(deps.db, {
      orderRef,
      lifecycleRunId,
      processRunId: input.processRunId,
      origin: 'readiness',
      sourceRef: input.sourceRef,
      subject: {
        subjectRef: `acceptance:${input.outcomeKey ?? 'baseline'}`,
        candidateSetRef: input.subjectCandidateSetRef,
      },
      outcomeKey: input.outcomeKey,
      expected: 'the accepted outcome map resolves without open gaps',
      observed: input.missing,
      owner: { stageId: 'solution-formalization', nodeId: ownerNode },
      requestedChange: input.missing,
      requiresHuman: input.requiresHuman,
      ...(input.question !== undefined ? { question: input.question } : {}),
    });
  };
}

function lifecycleRunIdOf(db: DatabaseHandle, processRunId: number): number | null {
  const row = db.prepare(
    'SELECT lifecycle_run_id FROM factory_stage_runs WHERE process_run_id=? LIMIT 1',
  ).get(processRunId) as { lifecycle_run_id: number } | undefined;
  return row?.lifecycle_run_id ?? null;
}

function orderRefOf(db: DatabaseHandle, lifecycleRunId: number): string | null {
  const row = db.prepare(
    'SELECT order_ref FROM factory_order_runs WHERE lifecycle_run_id=? ORDER BY ordinal LIMIT 1',
  ).get(lifecycleRunId) as { order_ref: string } | undefined;
  return row?.order_ref ?? null;
}
