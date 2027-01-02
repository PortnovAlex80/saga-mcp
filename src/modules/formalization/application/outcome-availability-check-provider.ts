import type { CandidateSetReaderPort } from '../../../application/ports/candidate-set-reader.js';
import type { CheckProvider } from '../../../process-modules/domain/workplace/gate.js';
import { encodeCheckDiagnostic } from '../../../process-modules/domain/workplace/check-diagnostic.js';
import { serializeWorkplaceRef } from '../../../process-modules/domain/workplace/workplace-ref.js';
import { sha256Hex } from '../../../shared/canonical-json.js';
import type { OutcomeAuthorityInspection } from './outcome-decisions-hook.js';

export const OUTCOME_AVAILABILITY_CHECK_REF = {
  providerId: 'formalization.outcome-availability.v1',
  version: '1.0.0',
  providerDigest: sha256Hex({
    providerId: 'formalization.outcome-availability.v1',
    version: '1.0.0',
    invariant: 'exact-review-subject-has-readable-outcome-authority',
  }),
} as const;

/** Missing material needs an operator. Verdict defects remain in the separate
 * review check, whose plan routes them to the reviewer or author. */
export function createOutcomeAvailabilityCheckProvider(input: {
  candidateSets: CandidateSetReaderPort;
  outcomeDecisions: {
    expectedOutcomeKeys(context: {
      workplaceRef: string;
      subjectCandidateSetRef: string;
    }): readonly string[] | null;
    inspectOutcomeAuthority?(context: {
      workplaceRef: string;
      subjectCandidateSetRef: string;
    }): OutcomeAuthorityInspection;
  };
}): CheckProvider {
  return {
    ...OUTCOME_AVAILABILITY_CHECK_REF,
    run({ subjectCandidateSetRef, parameters }) {
      const refs = parameters.assessmentCandidateSetRefs;
      if (!Array.isArray(refs) || refs.length !== 1 || typeof refs[0] !== 'string') return 'unknown';
      const review = input.candidateSets.read(refs[0]);
      if (!review || review.role !== 'reviewer' || review.subjectCandidateSetRef !== subjectCandidateSetRef) {
        return 'unknown';
      }
      const workplaceRef = serializeWorkplaceRef(review.workplaceRef);
      const context = { workplaceRef, subjectCandidateSetRef };
      const inspection = input.outcomeDecisions.inspectOutcomeAuthority?.(context);
      const keys = inspection ? inspection.keys : input.outcomeDecisions.expectedOutcomeKeys(context);
      return keys === null ? {
        outcome: 'error',
        evidenceRefs: [encodeCheckDiagnostic({
          code: 'review-outcome-decisions-unavailable',
          message: `Outcome authority unavailable for ${subjectCandidateSetRef} at ${workplaceRef}; reason=${inspection?.reason ?? 'REVIEW_OUTCOME_AUTHORITY_UNAVAILABLE'}; inspect the producing desk and sealed material before resuming.`,
          subjectRef: workplaceRef,
        })],
      } : 'passed';
    },
  };
}
