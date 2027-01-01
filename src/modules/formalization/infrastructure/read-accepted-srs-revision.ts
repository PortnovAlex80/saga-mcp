import type { ModuleSharedDeps } from '../../module-registration.js';
import { decodeReceipt } from '../../../process-modules/application/submission-validator-check-provider.js';
import {
  submissionValidationContentDigest,
  submissionValidationMemberKey,
} from '../../../process-modules/application/submission-validation-receipt-authority.js';
import { FORMALIZATION_PROCESS_MODULE_REF } from '../../../process-modules/lifecycles/product-delivery-module-contracts.js';
import { SRS_CONTRACT_VALIDATOR_ID, SRS_CONTRACT_VALIDATOR_VERSION } from '../application/srs-contract-validator.js';
import { SRS_CONTRACT_REF } from '../domain/srs-contract.js';

/** Resolve the SRS proven by the exact accepted architecture cell revision. */
export function readAcceptedSrsRevision(
  deps: Pick<ModuleSharedDeps, 'db' | 'candidateSetRepo'>,
  input: { candidateSetRef: string; processRunId: number; epicId: number },
): number {
  const candidate = deps.candidateSetRepo.read(input.candidateSetRef);
  // The base module and the revision module (linked correction continuation)
  // share the settlement path; both identities are lawful producers here.
  const moduleRefs = [
    `${FORMALIZATION_PROCESS_MODULE_REF.name}@${FORMALIZATION_PROCESS_MODULE_REF.version}`,
    'solution-formalization-revision@1.0.0',
  ];
  if (!candidate || candidate.role !== 'author'
    || candidate.workplaceRef.processRunId !== input.processRunId
    || !moduleRefs.includes(candidate.workplaceRef.moduleRef)
    || candidate.workplaceRef.productionCellId !== 'formalization-architecture-contract') {
    throw new Error('Accepted architecture candidate does not belong to this process run');
  }
  const moduleRef = candidate.workplaceRef.moduleRef;
  const revision = deps.db.prepare(
    'SELECT members FROM factory_workplace_production_revisions WHERE revision_ref=?',
  ).get(candidate.productionRevisionRef) as { members: string } | undefined;
  if (!revision) throw new Error('Accepted architecture production revision is missing');
  const key = submissionValidationMemberKey({
    validatorId: SRS_CONTRACT_VALIDATOR_ID,
    validatorVersion: SRS_CONTRACT_VALIDATOR_VERSION,
    nodeId: 'define-architecture-contract',
  });
  const members = JSON.parse(revision.members) as Array<{
    memberKey: string; productRef: string; contentDigest: string;
  }>;
  const proofs = members.filter(member => member.memberKey === key);
  const proof = proofs.length === 1 ? proofs[0] : undefined;
  const match = proof && /^submission-validation-receipt:(\d+)$/.exec(proof.productRef);
  if (!proof || !match) throw new Error('Accepted architecture validation proof is missing');
  const row = deps.db.prepare(
    `SELECT id AS receiptId,validator_id AS validatorId,validator_version AS validatorVersion,
            process_run_id AS processRunId,module_ref AS moduleRef,node_id AS nodeId,
            input_snapshot_hash AS inputSnapshotHash,artifact_ids AS artifactIds,
            trace_ids AS traceIds,artifact_hashes AS artifactHashes,trace_digest AS traceDigest,
            contract_ref AS contractRef,validated_set_digest AS validatedSetDigest
       FROM factory_submission_validation_receipts WHERE id=?`,
  ).get(Number(match[1])) as Record<string, unknown> | undefined;
  if (!row) throw new Error('Accepted architecture validation receipt is missing');
  const receipt = decodeReceipt(row);
  if (receipt.validatorId !== SRS_CONTRACT_VALIDATOR_ID
    || receipt.validatorVersion !== SRS_CONTRACT_VALIDATOR_VERSION
    || receipt.processRunId !== input.processRunId || receipt.moduleRef !== moduleRef
    || receipt.nodeId !== 'define-architecture-contract'
    || receipt.contractRef?.version !== SRS_CONTRACT_REF.version
    || receipt.contractRef?.digest !== SRS_CONTRACT_REF.digest
    || submissionValidationContentDigest(receipt) !== proof.contentDigest) {
    throw new Error('Accepted architecture validation receipt does not match its revision');
  }
  const ids = [...new Set(receipt.artifactIds)];
  const srs = ids.length === 0 ? [] : deps.db.prepare(
    `SELECT id,content_hash,accepted_hash,drift_state FROM artifacts
      WHERE epic_id=? AND type='SRS' AND status='accepted'
        AND id IN (${ids.map(() => '?').join(',')})`,
  ).all(input.epicId, ...ids) as Array<{
    id: number; content_hash: string | null; accepted_hash: string | null; drift_state: string;
  }>;
  const item = srs.length === 1 ? srs[0] : undefined;
  if (!item || !item.content_hash || item.content_hash !== item.accepted_hash
    || item.drift_state !== 'clean' || receipt.artifactHashes[String(item.id)] !== item.content_hash) {
    throw new Error('Accepted architecture revision does not identify one clean validated SRS');
  }
  return item.id;
}
