import assert from 'node:assert/strict';
import test from 'node:test';
import { readAcceptedSrsRevision } from '../../../dist/modules/formalization/infrastructure/read-accepted-srs-revision.js';
import { SRS_CONTRACT_VALIDATOR_ID, SRS_CONTRACT_VALIDATOR_VERSION } from '../../../dist/modules/formalization/application/srs-contract-validator.js';
import { SRS_CONTRACT_REF } from '../../../dist/modules/formalization/domain/srs-contract.js';
import { submissionValidationContentDigest, submissionValidationMemberKey } from '../../../dist/process-modules/application/submission-validation-receipt-authority.js';

test('settlement resolves the validated SRS of the accepted cell revision', () => {
  const receipt = {
    receiptId: 7, validatorId: SRS_CONTRACT_VALIDATOR_ID,
    validatorVersion: SRS_CONTRACT_VALIDATOR_VERSION, processRunId: 12,
    moduleRef: 'solution-formalization@1.0.0', nodeId: 'define-architecture-contract',
    inputSnapshotHash: 'input', artifactIds: [29], traceIds: [],
    artifactHashes: { 29: 'new-hash' }, traceDigest: 'trace',
    contractRef: SRS_CONTRACT_REF, validatedSetDigest: 'set',
  };
  const member = {
    memberKey: submissionValidationMemberKey({ validatorId: receipt.validatorId,
      validatorVersion: receipt.validatorVersion, nodeId: receipt.nodeId }),
    productRef: 'submission-validation-receipt:7',
    contentDigest: submissionValidationContentDigest(receipt),
  };
  const deps = {
    candidateSetRepo: { read: () => ({ role: 'author', productionRevisionRef: 'revision',
      workplaceRef: { processRunId: 12, moduleRef: receipt.moduleRef,
        productionCellId: 'formalization-architecture-contract' } }) },
    db: { prepare: sql => {
      if (sql.includes('production_revisions')) return { get: () => ({ members: JSON.stringify([member]) }) };
      if (sql.includes('validation_receipts')) return { get: () => ({ ...receipt,
        artifactIds: JSON.stringify(receipt.artifactIds), traceIds: '[]',
        artifactHashes: JSON.stringify(receipt.artifactHashes), contractRef: JSON.stringify(receipt.contractRef) }) };
      return { all: () => [{ id: 29, content_hash: 'new-hash', accepted_hash: 'new-hash', drift_state: 'clean' }] };
    } },
  };
  const input = { candidateSetRef: 'candidate', processRunId: 12, epicId: 3 };
  assert.equal(readAcceptedSrsRevision(deps, input), 29);
  assert.throws(() => readAcceptedSrsRevision(deps, { ...input, processRunId: 13 }));
  member.contentDigest = 'tampered';
  assert.throws(() => readAcceptedSrsRevision(deps, input));
});
