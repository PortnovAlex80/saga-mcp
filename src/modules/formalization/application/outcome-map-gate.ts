/**
 * Accepted-outcome-map author gates for the two Formalization WHAT cells.
 *
 * The structural contract validators (formalization-contract-validator,
 * acceptance-contract-validator) prove trace coverage: every UC covers an FR,
 * every AC derives from a UC and an FR/NFR, every FR has a consumer. They can
 * NOT see composition: a use case whose precondition nobody establishes passes
 * every edge check. That is the first loss of obligation observed in real
 * projects (Project 8: "the flight view is already present" had no supplier
 * while 94 trace rows reported zero gaps).
 *
 * This gate closes that hole at worker_done time. It reads the EXACT validated
 * artifact set sealed by the base validator's receipt (same revision member —
 * no second, divergent material selection), finds the `OUTCOME_MAP` artifact
 * the author wrote for this cell, decodes it through the shared
 * `factory.outcome-map.v1` contract and resolves every reference:
 *
 *   use-case stage   — exactly one map anchored to the run's PRD; every step
 *                      names an accepted UC of this submission; every supplied
 *                      requirement names an existing supplier step; every
 *                      outcome anchors to an artifact of the validated set.
 *   acceptance stage — the map is the SUCCESSOR of the use-case-stage map
 *                      (parent chain), and every outcome owns accepted atomic
 *                      criterion ids from this submission.
 *
 * Structural faults fail the author gate. Declared `unresolvedGaps` are
 * representable and PASS this gate with visible evidence — an open gap blocks
 * the baseline freeze, which names the desk (or human) who closes it.
 * Whether a reconstruction is FAITHFUL is professional judgment and stays
 * with the independent reviewer (`outcome_decisions`), never here.
 */

import { sha256Hex } from '../../../shared/canonical-json.js';
import type { CheckProvider } from '../../../process-modules/domain/workplace/gate.js';
import { encodeCheckDiagnostic } from '../../../process-modules/domain/workplace/check-diagnostic.js';
import type { CandidateSetReaderPort } from '../../../application/ports/candidate-set-reader.js';
import {
  decodeReceipt,
} from '../../../process-modules/application/submission-validator-check-provider.js';
import {
  submissionValidationContentDigest,
  submissionValidationMemberKey,
} from '../../../process-modules/application/submission-validation-receipt-authority.js';
import {
  OUTCOME_MAP_ARTIFACT_TYPE,
  decodeOutcomeMap,
  outcomeMapSemanticDigest,
  validateOutcomeMap,
  type OutcomeMap,
} from '../../../process-modules/application/outcome-map-contract.js';

export const OUTCOME_MAP_GATE_PROVIDER_VERSION = '1.0.0';
export const OUTCOME_MAP_USE_CASE_GATE_PROVIDER_ID =
  'factory.outcome-map-gate.use-case.v1';
export const OUTCOME_MAP_ACCEPTANCE_GATE_PROVIDER_ID =
  'factory.outcome-map-gate.acceptance.v1';

/** Driver-neutral database handle alias (see formalization-contract-validator). */
interface DbHandle {
  prepare(sql: string): { get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] };
}

/**
 * Read exact artifact bytes through the accepted repository projection. The
 * concrete adapter (`readExactArtifactContent`) verifies the ledger
 * content_hash against the file on disk before returning it.
 */
export type ArtifactContentReader = (artifactId: number) => string;

export function outcomeMapGateProviderRef(stage: 'use-case' | 'acceptance'): {
  providerId: string;
  version: string;
  providerDigest: string;
} {
  const providerId = stage === 'use-case'
    ? OUTCOME_MAP_USE_CASE_GATE_PROVIDER_ID
    : OUTCOME_MAP_ACCEPTANCE_GATE_PROVIDER_ID;
  const version = OUTCOME_MAP_GATE_PROVIDER_VERSION;
  const providerDigest = sha256Hex({
    providerId,
    version,
    invariant: 'accepted-outcome-map-resolves-every-supplier-inside-the-validated-set',
    stage,
  });
  return { providerId, version, providerDigest };
}

interface ContractArtifactRow {
  id: number;
  type: string;
  code: string | null;
  status: string;
  content_hash: string | null;
}

export function createOutcomeMapGateProvider(input: {
  db: DbHandle;
  candidateSets: CandidateSetReaderPort;
  readArtifactContent: ArtifactContentReader;
  stage: 'use-case' | 'acceptance';
  /** The base structural validator whose sealed receipt scopes this gate. */
  baseValidator: { validatorId: string; validatorVersion: string; nodeId: string };
}): CheckProvider {
  const ref = outcomeMapGateProviderRef(input.stage);
  return {
    providerId: ref.providerId,
    version: ref.version,
    providerDigest: ref.providerDigest,
    run({ subjectCandidateSetRef, parameters }) {
      try {
        const candidate = input.candidateSets.read(subjectCandidateSetRef);
        if (!candidate || candidate.role !== 'author') return 'error';
        const processRunId = Number(parameters.processRunId);
        const moduleRef = String(parameters.moduleRef ?? '');
        if (
          !Number.isSafeInteger(processRunId)
          || processRunId < 1
          || candidate.workplaceRef.processRunId !== processRunId
          || candidate.workplaceRef.moduleRef !== moduleRef
        ) return 'error';

        // Same sealed receipt the base structural validator proved — this gate
        // never re-selects material by a second, looser rule.
        const revision = input.db.prepare(
          'SELECT members FROM factory_workplace_production_revisions WHERE revision_ref=?',
        ).get(candidate.productionRevisionRef) as { members: string } | undefined;
        if (!revision) return 'error';
        const memberKey = submissionValidationMemberKey(input.baseValidator);
        const members = JSON.parse(revision.members) as Array<{
          memberKey: string;
          productRef: string;
          contentDigest: string;
        }>;
        const proofs = members.filter(member => member.memberKey === memberKey);
        if (proofs.length !== 1) return 'error';
        const match = /^submission-validation-receipt:(\d+)$/.exec(proofs[0]!.productRef);
        if (!match) return 'error';
        const row = input.db.prepare(
          `SELECT id AS receiptId,validator_id AS validatorId,
                  validator_version AS validatorVersion,
                  process_run_id AS processRunId,module_ref AS moduleRef,
                  node_id AS nodeId,input_snapshot_hash AS inputSnapshotHash,
                  artifact_ids AS artifactIds,trace_ids AS traceIds,
                  artifact_hashes AS artifactHashes,trace_digest AS traceDigest,
                  contract_ref AS contractRef,validated_set_digest AS validatedSetDigest
             FROM factory_submission_validation_receipts
            WHERE id=?`,
        ).get(Number(match[1])) as Record<string, unknown> | undefined;
        if (!row) return 'error';
        const receipt = decodeReceipt(row);
        if (
          receipt.validatorId !== input.baseValidator.validatorId
          || receipt.validatorVersion !== input.baseValidator.validatorVersion
          || receipt.processRunId !== processRunId
          || receipt.moduleRef !== moduleRef
          || receipt.nodeId !== input.baseValidator.nodeId
          || proofs[0]!.contentDigest !== submissionValidationContentDigest(receipt)
        ) return 'error';
        if (receipt.artifactIds.length === 0) return 'error';

        const placeholders = receipt.artifactIds.map(() => '?').join(',');
        const artifacts = input.db.prepare(
          `SELECT id, type, code, status, content_hash FROM artifacts
            WHERE id IN (${placeholders})`,
        ).all(...receipt.artifactIds) as ContractArtifactRow[];

        const fail = (code: string, message: string) => ({
          outcome: 'failed' as const,
          evidenceRefs: [encodeCheckDiagnostic({
            code,
            message,
            subjectRef: subjectCandidateSetRef,
          })],
        });

        // 1. The map exists in the exact validated set.
        const mapRows = artifacts.filter(a => a.type === OUTCOME_MAP_ARTIFACT_TYPE);
        if (mapRows.length === 0) {
          return fail(
            'outcome-map-missing',
            `the validated set has no ${OUTCOME_MAP_ARTIFACT_TYPE} artifact; write `
            + `${'docs/requirements/REQ-NNN-<slug>/02b-outcome-map.json'} and register it `
            + 'BEFORE worker_done',
          );
        }

        // 2. Decode every map revision in the set and resolve the parent chain.
        const decodedMaps: { artifactId: number; map: OutcomeMap }[] = [];
        for (const mapRow of mapRows) {
          if (!mapRow.content_hash) {
            return fail(
              'outcome-map-unreadable',
              `${OUTCOME_MAP_ARTIFACT_TYPE} artifact ${mapRow.id} has no content hash; `
                + 'write the file BEFORE artifact_create',
            );
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(input.readArtifactContent(mapRow.id));
          } catch (error) {
            return fail(
              'outcome-map-unreadable',
              `${OUTCOME_MAP_ARTIFACT_TYPE} artifact ${mapRow.id} is not readable JSON: `
                + `${error instanceof Error ? error.message : String(error)}`,
            );
          }
          const decoded = decodeOutcomeMap(parsed);
          if (!decoded.ok) {
            return fail(
              'outcome-map-unreadable',
              `${OUTCOME_MAP_ARTIFACT_TYPE} artifact ${mapRow.id} violates `
                + `${'factory.outcome-map.v1'}: ${decoded.errors.join('; ')}`,
            );
          }
          decodedMaps.push({ artifactId: mapRow.id, map: decoded.value });
        }
        const parentedBy = new Set(
          decodedMaps.map(entry => entry.map.parentArtifactId).filter(
            (id): id is number => typeof id === 'number',
          ),
        );
        const tips = decodedMaps.filter(entry => !parentedBy.has(entry.artifactId));
        if (decodedMaps.length > 1 && tips.length !== 1) {
          return fail(
            'outcome-map-ambiguous',
            `the validated set has ${decodedMaps.length} outcome maps but no single `
              + 'successor: exactly one map must not be referenced as parentArtifactId',
          );
        }
        const current = (tips[0] ?? decodedMaps[0])!;

        // 3. Stage-specific chain obligations.
        const prd = artifacts.find(a => a.type === 'PRD');
        if (input.stage === 'use-case') {
          if (decodedMaps.length !== 1) {
            return fail(
              'outcome-map-ambiguous',
              `the use-case stage owns exactly one outcome map, found ${decodedMaps.length}`,
            );
          }
          if (!prd) {
            return fail('outcome-map-missing', 'the validated set has no PRD to anchor the map');
          }
          if (current.map.parentArtifactId !== prd.id) {
            return fail(
              'outcome-map-invalid',
              `the first outcome map must anchor parentArtifactId to the PRD artifact `
                + `${prd.id}, found ${current.map.parentArtifactId ?? 'none'}`,
            );
          }
        } else {
          const predecessor = decodedMaps.find(
            entry => entry.artifactId !== current.artifactId,
          );
          if (!predecessor) {
            return fail(
              'outcome-map-successor-missing',
              'the acceptance stage must register a SUCCESSOR map whose parentArtifactId '
                + `is the use-case-stage map artifact (${decodedMaps.map(e => e.artifactId).join(', ') || 'none found'})`,
            );
          }
          if (current.map.parentArtifactId !== predecessor.artifactId) {
            return fail(
              'outcome-map-invalid',
              `the successor map must reference the previous map artifact `
                + `${predecessor.artifactId} as parentArtifactId, found `
                + `${current.map.parentArtifactId ?? 'none'}`,
            );
          }
        }

        // 4. Every outcome source anchors to an artifact of this exact set.
        const artifactIds = new Set(artifacts.map(a => a.id));
        for (const outcome of current.map.outcomes) {
          if (!artifactIds.has(outcome.source.artifactId)) {
            return fail(
              'outcome-map-source-unknown',
              `outcome ${outcome.key} cites source artifact ${outcome.source.artifactId} `
                + 'which is not part of this validated contract',
            );
          }
        }

        // 5. Resolve every reference against the accepted codes/ids of THIS
        //    submission. Declared gaps stay visible but do not fail the gate:
        //    an open gap blocks the baseline freeze, which names its owner.
        const acceptedUseCaseCodes = new Set(
          artifacts.filter(a => a.type === 'UC' && a.code).map(a => a.code!),
        );
        const acceptedCriterionIds = new Set(
          artifacts.filter(a => a.type === 'AC').map(a => a.id),
        );
        const validation = validateOutcomeMap(current.map, {
          acceptedUseCaseCodes,
          acceptedCriterionIds,
        });
        if (validation.errors.length > 0) {
          return {
            outcome: 'failed',
            evidenceRefs: validation.errors.map(error => encodeCheckDiagnostic({
              code: 'outcome-map-invalid',
              message: error,
              subjectRef: subjectCandidateSetRef,
            })),
          };
        }
        return {
          outcome: 'passed',
          evidenceRefs: [
            encodeCheckDiagnostic({
              code: `outcome-map:${current.artifactId}`,
              message: outcomeMapSemanticDigest(current.map),
              subjectRef: subjectCandidateSetRef,
            }),
            ...validation.gaps.map(gap => encodeCheckDiagnostic({
              code: `outcome-map-gap:${gap.key}`,
              message: `open gap owned by ${gap.owner}: ${gap.missing}`,
              subjectRef: gap.owner,
            })),
          ],
        };
      } catch {
        return 'error';
      }
    },
  };
}
