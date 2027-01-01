/**
 * The `outcomeDecisions` hook formalization passes to the shared review
 * verdict check provider.
 *
 * Composition review: when a final review plan sets `requireOutcomeDecisions`,
 * the provider demands one `outcome_decisions` entry per ACCEPTED outcome key.
 * This module resolves those keys for the reviewed subject — never from a
 * "latest accepted row":
 *
 *   1. The map UNDER REVIEW — the subject (author) CandidateSet's own sealed
 *      OUTCOME_MAP material. This is the use-case and acceptance cells: the
 *      reviewer decides on exactly the map the author submitted.
 *   2. Otherwise the ACCEPTED map of the producing acceptance cell — the
 *      architecture cell's subject seals an SRS, so the accepted outcomes come
 *      from the exact accepted authority head of the acceptance cell.
 *
 * Returning null is honest indeterminacy: the provider answers `error`
 * (`review-outcome-decisions-unavailable`) and the SAME subject is re-checked;
 * the product is not regenerated.
 */

import {
  outcomeKeysOf,
} from '../../../process-modules/application/outcome-map-contract.js';
import { deserializeWorkplaceRef } from '../../../process-modules/domain/workplace/workplace-ref.js';
import type { AcceptedOutcomeMap } from '../infrastructure/read-accepted-outcome-map.js';

export function createFormalizationOutcomeDecisionsHook(input: {
  /** Every map revision sealed in one exact CandidateSet ([] when none). */
  readCandidateSetOutcomeMaps(candidateSetRef: string): readonly AcceptedOutcomeMap[];
  /** Exact accepted-author CandidateSet ref of the acceptance cell, or null. */
  findAcceptedAuthorCandidateSetRef(input: {
    processRunId: number;
    moduleRef: string;
  }): string | null;
}): {
  expectedOutcomeKeys(context: {
    workplaceRef: string;
    subjectCandidateSetRef: string;
  }): readonly string[] | null;
} {
  const keysOf = (maps: readonly AcceptedOutcomeMap[]): readonly string[] | null => {
    const parentedBy = new Set(
      maps.map(entry => entry.map.parentArtifactId).filter(
        (id): id is number => typeof id === 'number',
      ),
    );
    const tips = maps.filter(entry => !parentedBy.has(entry.artifactId));
    const current = tips.length === 1 ? tips[0] : maps[maps.length - 1];
    return current ? outcomeKeysOf(current.map) : null;
  };
  const safeRead = (candidateSetRef: string): readonly AcceptedOutcomeMap[] | null => {
    try {
      return input.readCandidateSetOutcomeMaps(candidateSetRef);
    } catch {
      return null;
    }
  };
  return {
    expectedOutcomeKeys({ workplaceRef, subjectCandidateSetRef }) {
      // 1. The map under review (use-case / acceptance cells).
      const direct = safeRead(subjectCandidateSetRef);
      if (direct && direct.length > 0) return keysOf(direct);
      // 2. The accepted acceptance-cell map (architecture cell review).
      let scope: { processRunId: number; moduleRef: string };
      try {
        const workplace = deserializeWorkplaceRef(workplaceRef);
        scope = { processRunId: workplace.processRunId, moduleRef: workplace.moduleRef };
      } catch {
        return null;
      }
      const acceptedRef = input.findAcceptedAuthorCandidateSetRef(scope);
      if (!acceptedRef) return null;
      const accepted = safeRead(acceptedRef);
      if (accepted && accepted.length > 0) return keysOf(accepted);
      return null;
    },
  };
}
