import { outcomeKeysOf } from '../../../process-modules/application/outcome-map-contract.js';
import { deserializeWorkplaceRef, type WorkplaceRef } from '../../../process-modules/domain/workplace/workplace-ref.js';
import type { AcceptedOutcomeMap } from '../infrastructure/read-accepted-outcome-map.js';

interface ReviewSubject {
  workplaceRef: string;
  subjectCandidateSetRef: string;
}

export interface OutcomeAuthorityInspection {
  readonly keys: readonly string[] | null;
  readonly reason: string | null;
}

/** Resolve only the desk that owns the reviewed material. A failed direct read
 * must never fall through to a previously accepted map. */
export function createFormalizationOutcomeDecisionsHook(input: {
  readReviewMap(candidateSetRef: string, workplace: WorkplaceRef): AcceptedOutcomeMap;
  readAcceptedArchitectureMap(workplace: WorkplaceRef): AcceptedOutcomeMap | null;
}): {
  expectedOutcomeKeys(context: ReviewSubject): readonly string[] | null;
  inspectOutcomeAuthority(context: ReviewSubject): OutcomeAuthorityInspection;
} {
  const inspectOutcomeAuthority = ({ workplaceRef, subjectCandidateSetRef }: ReviewSubject): OutcomeAuthorityInspection => {
    try {
      const workplace = deserializeWorkplaceRef(workplaceRef);
      const map = workplace.productionCellId === 'formalization-use-cases'
        || workplace.productionCellId === 'formalization-acceptance-contract'
        ? input.readReviewMap(subjectCandidateSetRef, workplace)
        : workplace.productionCellId === 'formalization-architecture-contract'
          ? input.readAcceptedArchitectureMap(workplace) : null;
      return map ? { keys: outcomeKeysOf(map.map), reason: null }
        : { keys: null, reason: 'REVIEW_OUTCOME_AUTHORITY_MISSING' };
    } catch (error) {
      return { keys: null, reason: error instanceof Error ? error.message : 'REVIEW_OUTCOME_READ_FAILED' };
    }
  };
  return {
    inspectOutcomeAuthority,
    expectedOutcomeKeys: context => inspectOutcomeAuthority(context).keys,
  };
}
