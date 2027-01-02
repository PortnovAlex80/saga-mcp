import type { DevelopmentCorrectionFindingPort } from '../domain/development-kernel-ports.js';

/**
 * Cross-workshop findings (technical cards §7.1).
 *
 * A finding leaves Development ONLY when its first unsupported link names an
 * owner outside this stage: a lost use case, a product obligation, an
 * insufficient acceptance criterion, a frozen contract or an architecture
 * defect belongs to Formalization; scenario, plan and implementation defects
 * stay local, where the existing repair loop and continuations own them.
 * Finding a defect never confers permission to edit its source — the ledger
 * routes it back to the desk that can fix it.
 *
 * The routing decision is made ONCE here. The node set is supplied from the
 * installed Formalization module definition (never hard-coded twice), so an
 * unknown owner node fails the ledger's target validation instead of
 * scheduling work against a guess.
 */

const FORMALIZATION_NODE_BY_PREFIX: Readonly<Record<string, string>> = {
  'use-case': 'model-use-cases',
  'product': 'define-product-contract',
  'acceptance': 'define-acceptance-contract',
  'srs-contract': 'define-architecture-contract',
  'architecture': 'define-architecture-contract',
};

export const DEVELOPMENT_FINDING_OWNER_STAGE = 'solution-formalization';

/**
 * The Formalization node that owns the defect named by `firstUnsupportedLink`,
 * or null when the link names a local owner (scenario | plan | implementation
 * prefixes) or is absent — a local defect is handled by the existing loop, not
 * by a finding. An unknown Formalization node also yields null here; the port
 * validates the final target against the installed definition.
 */
export function formalizationOwnerOfLink(
  firstUnsupportedLink: string | null | undefined,
  formalizationNodeIds: ReadonlySet<string>,
): string | null {
  if (!firstUnsupportedLink) return null;
  const prefix = /^([a-z-]+):/.exec(firstUnsupportedLink.trim())?.[1] ?? '';
  const nodeId = FORMALIZATION_NODE_BY_PREFIX[prefix];
  if (!nodeId) return null;
  return formalizationNodeIds.size === 0 || formalizationNodeIds.has(nodeId) ? nodeId : null;
}

export function recordFormalizationFinding(port: DevelopmentCorrectionFindingPort, input: {
  processRunId: number;
  origin: import('../../../app/correction-ledger.js').CorrectionFindingOrigin;
  sourceRef: string;
  subjectRef: string;
  candidateSetRef?: string;
  gateDecisionKey?: string;
  outcomeKey?: string | null;
  expected: string;
  observed: string;
  firstUnsupportedLink?: string | null;
  requestedChange: string;
  formalizationNodeIds: ReadonlySet<string>;
}): boolean {
  // The link decides — it is the reviewer's exact first unsupported transition.
  // A decision may state that link as PROSE (no `<class>:` prefix) while its
  // routing subjectRef still names the class; route by the subjectRef then, so
  // the defect still reaches its owner desk. Both unknown → stay local.
  const ownerNodeId = formalizationOwnerOfLink(input.firstUnsupportedLink, input.formalizationNodeIds)
    ?? formalizationOwnerOfLink(input.subjectRef, input.formalizationNodeIds);
  if (!ownerNodeId) return false;
  port.record({
    ...input,
    ownerStageId: DEVELOPMENT_FINDING_OWNER_STAGE,
    ownerNodeId,
  });
  return true;
}
