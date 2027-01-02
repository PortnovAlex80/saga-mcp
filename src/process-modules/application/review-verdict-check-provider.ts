import type Database from 'better-sqlite3';
import type { SqliteCandidateSetRepository } from '../../infrastructure/workplace/sqlite-candidate-set-repository.js';
import type { CheckProvider } from '../domain/workplace/gate.js';
import { encodeCheckDiagnostic } from '../domain/workplace/check-diagnostic.js';
import { serializeWorkplaceRef } from '../domain/workplace/workplace-ref.js';
import { sha256Hex } from '../../shared/canonical-json.js';
import {
  parseRepositoryFilePath,
  parseRepositoryScope,
  repositoryScopeContainsPath,
} from '../../shared/repository-scope.js';
import {
  productPayloadContractDigest,
  type ProductPayloadContract,
} from './product-payload-contract.js';

export const REVIEW_VERDICT_CHECK_PROVIDER_ID = 'factory.review-verdict.v1';
export const REVIEW_VERDICT_CHECK_PROVIDER_VERSION = '1.1.0';
export const REVIEW_VERDICT_CHECK_PROVIDER_DIGEST = sha256Hex({
  providerId: REVIEW_VERDICT_CHECK_PROVIDER_ID,
  version: REVIEW_VERDICT_CHECK_PROVIDER_VERSION,
  invariant: 'review-product-binds-exact-author-candidate-and-approves-it',
});

export const FACTORY_REVIEW_VERDICT_SCHEMA = 'factory.review-verdict.v1';
export const FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_ID =
  'factory.review-verdict-payload.v1';
// 1.2.0 — formalization pins the composition-review extension: the optional
// `outcome_decisions` field (one reconstructable/missing-link decision per
// accepted outcome). Same schema, one additional optional field; orders pinned
// to 1.1.0 keep rejecting decisions and stay reproducible.
export const FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_VERSION = '1.2.0';
export const FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_DEFINITION =
  reviewVerdictDefinitionWithOutcomeDecisions({
    type: 'object',
    required: ['subject_candidate_set_ref', 'verdict', 'findings'],
    subjectCandidateSetRef: 'candidate-set-ref',
    verdict: ['approved', 'changes_requested'],
    findings: 'non-empty-string-or-bounded-finding-object-array',
  });
export const FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_DIGEST =
  productPayloadContractDigest({
    schemaId: FACTORY_REVIEW_VERDICT_SCHEMA,
    contractId: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_ID,
    version: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_VERSION,
    definition: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_DEFINITION,
  });

export interface FactoryReviewVerdictProduct {
  readonly subject_candidate_set_ref: string;
  readonly verdict: 'approved' | 'changes_requested';
  readonly findings: readonly (string | {
    readonly message: string;
    readonly severity?: string;
    readonly subjectRef?: string;
    /**
     * ADR-062 — repository paths this finding is about. When present, the
     * provider can machine-check the ADR-062 rule: a BLOCKING finding must be
     * repairable within the subject item's frozen changeScopes. A blocker whose
     * every declared path lies OUTSIDE the scopes is an observation about files
     * owned by another work item — it is DEFERRED, not blocking.
     */
    readonly paths?: readonly string[];
  })[];
  /**
   * One decision per accepted outcome (composition review). The reviewer
   * states whether the result can be reconstructed from the reviewed material
   * alone, with concise grounds. Absent unless the module's payload contract
   * declares it; a gate that sets `requireOutcomeDecisions` needs one decision
   * for every accepted outcome.
   */
  readonly outcome_decisions?: readonly FactoryReviewOutcomeDecision[];
}

export interface FactoryReviewOutcomeDecision {
  readonly outcome_key: string;
  /** `missing-link` — the first unsupported transition is named; `owner`
   *  is the desk that can fix it, expressed as a routing subjectRef prefix. */
  readonly decision: 'reconstructable' | 'missing-link';
  readonly grounds: string;
  readonly owner?: string;
  readonly first_unsupported_link?: string;
}

export function isReviewOutcomeDecision(value: unknown): value is FactoryReviewOutcomeDecision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const decision = value as Record<string, unknown>;
  return typeof decision.outcome_key === 'string' && decision.outcome_key.trim().length > 0
    && (decision.decision === 'reconstructable' || decision.decision === 'missing-link')
    && typeof decision.grounds === 'string' && decision.grounds.trim().length > 0
    && (decision.owner === undefined || (typeof decision.owner === 'string' && decision.owner.trim().length > 0))
    && (decision.first_unsupported_link === undefined
        || (typeof decision.first_unsupported_link === 'string' && decision.first_unsupported_link.trim().length > 0));
}

/** Payload-contract validation for the optional decision list. */
export function validateReviewOutcomeDecisions(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const decisions = (payload as Record<string, unknown>).outcome_decisions;
  if (decisions === undefined) return [];
  if (!Array.isArray(decisions)) return ['outcome_decisions must be an array of decision objects'];
  if (!decisions.every(isReviewOutcomeDecision)) return ['outcome_decisions must be decision objects with outcome_key, decision and grounds'];
  const keys = new Set<string>();
  for (const decision of decisions) {
    if (keys.has(decision.outcome_key)) return [`outcome_decisions repeats outcome ${decision.outcome_key}`];
    keys.add(decision.outcome_key);
  }
  return [];
}

/** A module pins this extension by bumping its own verdict payload contract:
 *  same schema, an additional optional field. Contracts that do not include it
 *  keep rejecting decisions, so an older pinned order stays reproducible. */
export function reviewVerdictDefinitionWithOutcomeDecisions(
  definition: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return { ...definition, outcome_decisions: 'optional-array-of-outcome-decision-objects' };
}

function decisionFinding(decision: FactoryReviewOutcomeDecision): {
  message: string;
  severity: string;
  subjectRef?: string;
} {
  return {
    message: `${decision.outcome_key}: ${decision.grounds}`
      + (decision.first_unsupported_link ? ` (first unsupported link: ${decision.first_unsupported_link})` : ''),
    severity: 'blocking',
    ...(decision.owner ? { subjectRef: decision.owner } : {}),
  };
}

function isReviewFinding(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const finding = value as Record<string, unknown>;
  return typeof finding.message === 'string' && finding.message.trim().length > 0
    && (finding.severity === undefined || typeof finding.severity === 'string')
    && (finding.subjectRef === undefined || typeof finding.subjectRef === 'string')
    && (finding.paths === undefined
        || (Array.isArray(finding.paths)
            && finding.paths.every(p => typeof p === 'string' && p.trim().length > 0)));
}

export const factoryReviewVerdictPayloadContract: ProductPayloadContract = {
  schemaId: FACTORY_REVIEW_VERDICT_SCHEMA,
  contractId: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_ID,
  version: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_VERSION,
  definition: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_DEFINITION,
  contractDigest: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_DIGEST,
  validate(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return ['payload must be an object'];
    }
    const value = payload as Record<string, unknown>;
    const errors: string[] = [];
    if (typeof value.subject_candidate_set_ref !== 'string'
        || !value.subject_candidate_set_ref.startsWith('candidate-set/')) {
      errors.push('subject_candidate_set_ref must be an exact candidate-set/ reference');
    }
    if (value.verdict !== 'approved' && value.verdict !== 'changes_requested') {
      errors.push('verdict must be approved or changes_requested');
    }
    if (!Array.isArray(value.findings) || !value.findings.every(isReviewFinding)) {
      errors.push('findings must be strings or structured finding objects');
    }
    errors.push(...validateReviewOutcomeDecisions(payload));
    return errors;
  },
};

type OutcomeKeyReader = (context: {
  workplaceRef: string;
  subjectCandidateSetRef: string;
}) => readonly string[] | null | undefined;

/** Every reader contributed by a module that created the shared provider. */
const outcomeKeyReaders: OutcomeKeyReader[] = [];

/** Test seam: forget the readers contributed so far (one module set per test). */
export function resetReviewOutcomeKeyReaders(): void {
  outcomeKeyReaders.length = 0;
}

/**
 * Resolve the outcome keys a review must decide on. A reader answers with the
 * keys, with `undefined` — "this subject's contract carries no accepted outcome
 * map (an older baseline): nothing to demand" — or with `null` — "not mine, or
 * a map is required but unavailable". `undefined` is definitive; `null` lets
 * the next module's reader answer; nobody answering means unavailable.
 */
function resolveExpectedOutcomeKeys(context: {
  workplaceRef: string;
  subjectCandidateSetRef: string;
}): readonly string[] | null | undefined {
  for (const reader of [...outcomeKeyReaders]) {
    let keys: readonly string[] | null | undefined;
    try { keys = reader(context); } catch { keys = null; }
    if (keys === undefined) return undefined;
    if (keys) return keys;
  }
  return null;
}

export function createReviewVerdictCheckProvider(input: {
  db: Database.Database;
  candidateSets: SqliteCandidateSetRepository;
  /**
   * Composition review (optional). The module resolves the accepted outcome
   * keys for the reviewed subject from its own pinned inputs; the engine only
   * demands that each of them carries a decision.
   */
  outcomeDecisions?: {
    expectedOutcomeKeys(context: {
      workplaceRef: string;
      subjectCandidateSetRef: string;
    }): readonly string[] | null | undefined;
  };
}): CheckProvider {
  // The factory registers ONE instance of this provider (the first module to
  // register wins), so a later module's reader would never be consulted. The
  // readers are therefore shared by the provider itself and tried in turn: a
  // module that cannot name the outcomes of a subject answers null and the
  // next one is asked; `undefined` (no accepted map for this contract) ends
  // the search with nothing to demand. No registration order can silence a module.
  const reader = input.outcomeDecisions?.expectedOutcomeKeys;
  if (reader && !outcomeKeyReaders.includes(reader)) outcomeKeyReaders.push(reader);
  return {
    providerId: REVIEW_VERDICT_CHECK_PROVIDER_ID,
    version: REVIEW_VERDICT_CHECK_PROVIDER_VERSION,
    providerDigest: REVIEW_VERDICT_CHECK_PROVIDER_DIGEST,
    run({ subjectCandidateSetRef, parameters }) {
      try {
        const refs = parameters.assessmentCandidateSetRefs;
        if (!Array.isArray(refs) || refs.length !== 1 || typeof refs[0] !== 'string') {
          return 'unknown';
        }
        const reviewSet = input.candidateSets.read(refs[0]);
        if (
          !reviewSet
          || reviewSet.role !== 'reviewer'
          || reviewSet.subjectCandidateSetRef !== subjectCandidateSetRef
        ) return 'unknown';
        const verdictSchemaRef = typeof parameters.verdictSchemaRef === 'string'
          ? parameters.verdictSchemaRef
          : FACTORY_REVIEW_VERDICT_SCHEMA;
        const verdictRefs = reviewSet.members
          .map(member => member.productRef)
          .filter(ref => ref.schemaId === verdictSchemaRef);
        if (verdictRefs.length !== 1) return 'unknown';
        const ref = verdictRefs[0]!;
        if (!ref.ref.startsWith('managed-node-submission:')) return 'unknown';
        const id = Number(ref.ref.slice('managed-node-submission:'.length));
        if (!Number.isSafeInteger(id) || id < 1) return 'unknown';
        const row = input.db.prepare(
          `SELECT schema_version,payload_snapshot,content_hash
             FROM factory_managed_node_submissions WHERE id=?`,
        ).get(id) as {
          schema_version: string;
          payload_snapshot: string;
          content_hash: string;
        } | undefined;
        if (
          !row
          || row.schema_version !== verdictSchemaRef
          || row.content_hash !== ref.digest
        ) return 'unknown';
        const payload = JSON.parse(row.payload_snapshot) as Partial<FactoryReviewVerdictProduct>;
        if (
          payload.subject_candidate_set_ref !== subjectCandidateSetRef
          || !Array.isArray(payload.findings)
          || !payload.findings.every(isReviewFinding)
          || (payload.verdict !== 'approved' && payload.verdict !== 'changes_requested')
          || validateReviewOutcomeDecisions(payload).length > 0
        ) return 'unknown';
        const decisions = payload.outcome_decisions ?? [];
        const decisionFindings = decisions
          .filter(decision => decision.decision === 'missing-link')
          .map(decisionFinding);
        if (parameters.requireOutcomeDecisions === true) {
          // Composition review: every accepted outcome needs a decision. A
          // missing decision is indeterminate evidence about an otherwise
          // sound review — the SAME subject is checked again; the product is
          // not regenerated.
          const expected = resolveExpectedOutcomeKeys({
            workplaceRef: serializeWorkplaceRef(reviewSet.workplaceRef),
            subjectCandidateSetRef,
          });
          if (expected === undefined) {
            // No accepted outcome map for this subject's contract (a baseline
            // that predates the map): nothing to decide — the verdict stands
            // on its findings as before.
          } else if (!expected) {
            return { outcome: 'error', evidenceRefs: [encodeCheckDiagnostic({
              code: 'review-outcome-decisions-unavailable',
              message: 'outcome decisions are required but the accepted outcome map is unavailable',
            })] };
          } else {
            const decided = new Set(decisions.map(decision => decision.outcome_key));
            const missing = expected.filter(key => !decided.has(key));
            if (missing.length > 0) {
              return { outcome: 'error', evidenceRefs: [encodeCheckDiagnostic({
                code: 'review-outcome-decision-missing',
                message: `a decision is required for every accepted outcome; missing: ${missing.join(', ')}`,
              })] };
            }
          }
        }
        // An approved verdict that names an unsupported outcome is a request
        // for changes addressed to the owner of the first unsupported link.
        const verdict = payload.verdict === 'approved' && decisionFindings.length > 0
          ? 'changes_requested'
          : payload.verdict;
        if (verdict === 'approved') {
          return decisions.length === 0 ? 'passed' : {
            outcome: 'passed',
            evidenceRefs: decisions.map(decision => encodeCheckDiagnostic({
              code: `outcome-decision:${decision.outcome_key}`,
              message: decision.grounds,
            })),
          };
        }
        const findings: typeof payload.findings = [...payload.findings, ...decisionFindings];
        // Same routing seal for the amendment review: its kernel consumer
        // (bind-architecture-amendment) also routes the verdict through
        // `routePlanningVerdict`, whose baseline class list — including
        // use-case/product obligations lost from the accepted material — the
        // gate must mirror exactly.
        if (parameters.routeBaselineDefects === true && findings.some(finding =>
          typeof finding !== 'string' && /^(srs-contract|requirements|acceptance|use-case|product)(:|$)/.test(finding.subjectRef ?? ''))) return 'passed';
        // A routing gate may seal the reviewed proposal without authorizing its
        // materialization. The following kernel must consume this exact verdict
        // and send scenario defects back to their producing desk. The baseline
        // class list (srs-contract/requirements/acceptance/use-case/product)
        // mirrors the kernel's `routePlanningVerdict` exactly: a use-case- or
        // product-owned finding is accepted Formalization material routed to
        // the baseline stop, never a planning-local repair.
        if (parameters.routePlanningDefects === true && findings.some(finding =>
          typeof finding !== 'string' && (finding.subjectRef === 'scenario-map'
            || finding.subjectRef?.startsWith('scenario-map:')
            || finding.subjectRef === 'architecture'
            || finding.subjectRef?.startsWith('architecture:')
            || /^(srs-contract|requirements|acceptance|use-case|product)(:|$)/.test(finding.subjectRef ?? '')))) return 'passed';
        // ADR-062 (executable): a blocking finding must be repairable within the
        // subject item's frozen changeScopes. A blocker whose every declared path
        // lies outside the scopes is an observation about files owned by another
        // graph item — it is DEFERRED and cannot, alone, produce
        // changes_requested. Universal: when no scopes are declared for the
        // subject (non-repository cells), the filter is a no-op.
        const scopes = readSubjectChangeScopes(
          input.db,
          reviewSet.workplaceRef,
          subjectCandidateSetRef,
        );
        const actionable: Array<{ finding: typeof payload.findings[number]; index: number }> = [];
        const deferred: Array<{ finding: typeof payload.findings[number]; index: number }> = [];
        findings.forEach((finding, index) => {
          const structured = typeof finding === 'string'
            ? { message: finding }
            : finding;
          if (scopes !== null && isBlockingSeverity(structured.severity)) {
            const paths = structured.paths;
            if (Array.isArray(paths)
                && paths.length > 0
                && paths.every(path => !pathWithinScopes(path, scopes))) {
              deferred.push({ finding, index });
              return;
            }
          }
          actionable.push({ finding, index });
        });
        const encode = (
          entry: { finding: typeof payload.findings[number]; index: number },
          deferredOut: boolean,
        ): string => {
          const structured = typeof entry.finding === 'string'
            ? { message: entry.finding }
            : entry.finding;
          return encodeCheckDiagnostic({
            code: deferredOut
              ? `deferred-out-of-scope-${entry.index + 1}`
              : `review-finding-${entry.index + 1}`,
            message: deferredOut
              ? `[DEFERRED — outside this item's frozen changeScopes; owned by another work item] ${structured.message}`
              : structured.message,
            ...(structured.subjectRef ? { subjectRef: structured.subjectRef } : {}),
          });
        };
        if (actionable.length > 0) {
          return {
            outcome: 'failed',
            evidenceRefs: [
              ...actionable.map(entry => encode(entry, false)),
              ...deferred.map(entry => encode(entry, true)),
            ],
          };
        }
        // Every blocking finding was out-of-scope: per ADR-062 they cannot
        // produce changes_requested. The verdict passes and the deferred
        // observations still ride along as decodable diagnostics so the
        // desk keeps the information for the owning item / final assembly.
        return {
          outcome: 'passed',
          evidenceRefs: deferred.map(entry => encode(entry, true)),
        };
      } catch (error) {
        // Surface a decodable diagnostic with the actual parse/contract error so
        // a reviewer facing an indeterminate result is told WHAT was malformed
        // (which field/value), not just that the verdict was unreadable.
        const reason = error instanceof Error ? error.message : String(error);
        return {
          outcome: 'error',
          evidenceRefs: [encodeCheckDiagnostic({
            code: 'review-verdict-contract',
            message: `review-verdict check threw: ${reason.slice(0, 1000)}`,
          })],
        };
      }

    },
  };
}

/**
 * ADR-062 — resolve the frozen changeScopes of the subject work item (the
 * author task's cell_input_item on the reviewed workplace). Returns null when
 * the cell declares no repository scopes (non-repository work): the scope
 * filter is then a no-op, keeping this check universal across workshops.
 */
function readSubjectChangeScopes(
  db: Database.Database,
  workplaceRef: Parameters<typeof serializeWorkplaceRef>[0],
  subjectCandidateSetRef: string,
): string[] | null {
  // ADR-053 B-6: the accepted-author head binds the exact author task whose
  // immutable CandidateSet is under review. A later repair task on the same
  // Workplace must never change the jurisdiction of an already-sealed review.
  const row = db.prepare(
    `SELECT t.metadata
       FROM factory_accepted_authority_head h
       JOIN tasks t ON CAST(t.id AS TEXT)=h.accepted_author_task_id
      WHERE h.workplace_ref=?
        AND h.accepted_author_candidate_set_ref=?
        AND t.workplace_ref=h.workplace_ref
        AND json_extract(t.metadata,'$.role')='author'`,
  ).get(
    serializeWorkplaceRef(workplaceRef),
    subjectCandidateSetRef,
  ) as { metadata: string } | undefined;
  if (!row) return null;
  let metadata: Record<string, unknown>;
  try {
    metadata = JSON.parse(row.metadata) as Record<string, unknown>;
  } catch {
    return null;
  }
  const item = metadata.cell_input_item as { changeScopes?: unknown } | undefined;
  const scopes = item?.changeScopes;
  if (!Array.isArray(scopes) || scopes.length === 0
      || !scopes.every(value => typeof value === 'string' && value.trim().length > 0)) {
    return null;
  }
  return scopes as string[];
}

/** Blocking severities per the reviewer finding contract; absent severity on a
 * structured finding (and bare prose strings) default to blocking — the
 * conservative pre-ADR-062 behaviour. */
function isBlockingSeverity(severity: string | undefined): boolean {
  return severity === undefined || severity === 'error' || severity === 'blocker';
}

/** Path-containment identical to the deterministic scope gate: a scope is an
 * exact file or a directory prefix (trailing slash insignificant). */
function pathWithinScopes(path: string, scopes: readonly string[]): boolean {
  try {
    const candidate = parseRepositoryFilePath(path);
    return scopes
      .map(parseRepositoryScope)
      .some(scope => repositoryScopeContainsPath(scope, candidate));
  } catch {
    return false;
  }
}
