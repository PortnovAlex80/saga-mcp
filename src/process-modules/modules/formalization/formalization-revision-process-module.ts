import { OUTCOME_AVAILABILITY_CHECK_REF } from '../../../modules/formalization/application/outcome-availability-check-provider.js';
import type {
  ProcessModuleDefinition,
  ProductionCellFlowNodeDefinition,
} from '../../domain/process-module.js';
import { buildCheckPlan } from '../../application/standard-check-providers.js';
import {
  REVIEW_VERDICT_CHECK_PROVIDER_DIGEST,
  REVIEW_VERDICT_CHECK_PROVIDER_ID,
  REVIEW_VERDICT_CHECK_PROVIDER_VERSION,
} from '../../application/review-verdict-check-provider.js';
import {
  FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_ID,
  FORMALIZATION_REVISION_DISPATCH_HANDLER_ID,
  FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_DIGEST,
  FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_ID,
  FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_VERSION,
  FORMALIZATION_REVISION_OWNER_NODE_ORDER,
  FORMALIZATION_REVISION_PROCESS_MODULE_REF,
} from '../../../modules/formalization/application/formalization-revision-installation.js';
import {
  FORMALIZATION_KERNEL_HANDLER_IDS,
} from '../../../modules/formalization/application/formalization-production-cell-installation.js';
import { formalizationProcessModule } from './formalization-process-module.js';

export {
  FORMALIZATION_REVISION_PROCESS_MODULE_REF,
  FORMALIZATION_REVISION_DISPATCH_HANDLER_ID,
  FORMALIZATION_REVISION_OWNER_NODE_ORDER,
};

const REVISION_TRACKERS =
  'src/process-modules/modules/formalization/package/resources/revision-trackers';

/**
 * The FINAL review plan of a revision cell: the composition-review verdict
 * check plus the revision finding recorder. The recorder runs in the SAME
 * GateRun as the verdict (the driver executes every entry), reads the exact
 * verdict product the verdict check just validated, and durably records every
 * `missing-link` decision whose owner desk is EARLIER than the reviewed node.
 * It never changes the decision — the verdict entry alone does that; the
 * recorder only makes the cross-desk defect durable for the correction chain.
 */
function revisionReviewPlan(id: string, reviewedNode: string, requireOutcomeDecisions: boolean) {
  return buildCheckPlan(`${id}.revision-final`, [
    ...(requireOutcomeDecisions ? [{
      ...OUTCOME_AVAILABILITY_CHECK_REF,
      indeterminateDisposition: 'human-required' as const,
    }] : []),
    {
      providerId: REVIEW_VERDICT_CHECK_PROVIDER_ID,
      version: REVIEW_VERDICT_CHECK_PROVIDER_VERSION,
      providerDigest: REVIEW_VERDICT_CHECK_PROVIDER_DIGEST,
      parameters: {
        verdictSchemaRef: 'factory.review-verdict.v1',
        ...(requireOutcomeDecisions ? { requireOutcomeDecisions: true } : {}),
      },
      repairTargetRoleOnFailure: 'author' as const,
      repairTargetRoleOnIndeterminate: 'reviewer' as const,
    },
    {
      providerId: FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_ID,
      version: FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_VERSION,
      providerDigest: FORMALIZATION_REVISION_FINDING_RECORDER_PROVIDER_DIGEST,
      parameters: { reviewedNode },
    },
  ]);
}

function requireCell(
  module: ProcessModuleDefinition,
  id: string,
): ProductionCellFlowNodeDefinition {
  const node = module.flow.nodes.find(candidate => candidate.id === id);
  if (!node || node.kind !== 'production-cell' || !node.cellDefinition) {
    throw new Error(`formalization revision cell '${id}' is missing`);
  }
  return node;
}

function requireKernel(module: ProcessModuleDefinition, id: string) {
  const node = module.flow.nodes.find(candidate => candidate.id === id);
  if (!node || node.kind !== 'kernel') {
    throw new Error(`formalization kernel node '${id}' is missing`);
  }
  return node;
}

/**
 * Solution Formalization REVISION — the cross-workshop return (technical cards
 * §7). Used ONLY as a stage override when a correction continuation returns an
 * order to Formalization: the composition maps stage `solution-formalization`
 * to `solution-formalization-revision@1.0.0` with the additive input
 * `revisionRequest` (from `$.continuation.externalBaseline.revision`, written
 * by `prepareRevisionContinuation`).
 *
 * The flow is the normal Formalization forward flow prefixed by ONE kernel
 * dispatch node: it selects the EARLIEST owner node among the request's
 * findings (by this module's own node order), binds the exact accepted
 * material of every suffix desk as the warm-start subject (the accepted author
 * candidate set / sealed production revision — never "latest"), and routes
 * there. Every desk then revises as an editable successor: the accepted
 * artifacts are re-opened by the author as drafts, the outcome map is chained
 * as a NEW artifact (parentArtifactId), and the normal gates, reviewers, freeze
 * and settlement run unchanged. Findings owned by the accepted node are
 * resolved against the accepted candidate set; findings owned by later nodes
 * stay open until their node runs; a finding replaced by a new one is closed
 * as superseded.
 */
export const formalizationRevisionProcessModule: ProcessModuleDefinition = (() => {
  const base = structuredClone(formalizationProcessModule) as ProcessModuleDefinition;

  // The reviewed cells keep their gates and profiles; the final plan gains the
  // revision finding recorder, and the post-acceptance effect gains
  // resolve-on-acceptance. Everything else (check providers, profiles, skills,
  // call templates) is shared with the base module.
  const revisedCell = (id: string, requireOutcomeDecisions: boolean): ProductionCellFlowNodeDefinition => {
    const cell = requireCell(base, id);
    const definition = cell.cellDefinition!;
    if (!definition.review) throw new Error(`formalization revision cell '${id}' requires review`);
    return {
      ...cell,
      description: revisionDescription(id, cell.description),
      cellDefinition: {
        ...definition,
        postAcceptanceEffect: FORMALIZATION_REVISION_ACCEPT_PRODUCTS_EFFECT_ID,
        review: {
          ...definition.review,
          finalGate: {
            ...definition.review.finalGate,
            checkPlan: revisionReviewPlan(id, id, requireOutcomeDecisions),
          },
        },
      },
    };
  };

  const cells: Record<string, ProductionCellFlowNodeDefinition> = {
    'define-product-contract': revisedCell('define-product-contract', false),
    'model-use-cases': revisedCell('model-use-cases', true),
    'define-acceptance-contract': revisedCell('define-acceptance-contract', true),
    'reconcile-what': revisedCell('reconcile-what', false),
    'define-architecture-contract': revisedCell('define-architecture-contract', true),
  };

  // Author profiles point at the per-node REVISION trackers: the correction
  // findings and human answers are the tracker's first operations.
  const REVISION_TRACKER_BY_PROFILE: Record<string, string> = {
    'formalization-product': 'formalization-revision-product-tracker.md',
    'formalization-use-cases': 'formalization-revision-use-cases-tracker.md',
    'formalization-acceptance': 'formalization-revision-acceptance-tracker.md',
    'formalization-reconciler': 'formalization-revision-reconciler-tracker.md',
    'formalization-architect': 'formalization-revision-architect-tracker.md',
  };
  const profiles = base.executionProfiles.map(profile => {
    const tracker = REVISION_TRACKER_BY_PROFILE[profile.id];
    if (!tracker) return profile;
    return {
      ...profile,
      trackerTemplate: `${REVISION_TRACKERS}/${tracker}`,
    };
  });

  const freeze = requireKernel(base, 'freeze-acceptance-baseline');
  const settle = requireKernel(base, 'settle-formalization');

  return {
    ...base,
    identity: {
      ...FORMALIZATION_REVISION_PROCESS_MODULE_REF,
      kind: 'formalization',
      displayName: 'Solution Formalization (Revision)',
      description:
        'Revises an accepted Formalization contract as a linked correction continuation: dispatches to the earliest owner desk, binds every suffix desk to its exact accepted revision, and re-runs the normal forward flow.',
    },
    flow: {
      ...base.flow,
      id: 'factory.formalization.revision',
      version: '1.0.0',
      entryNodeId: 'dispatch-owner-node',
      nodes: [
        {
          id: 'dispatch-owner-node',
          label: 'Dispatch Revision Owner Node',
          kind: 'kernel' as const,
          description:
            'Select the earliest owner node among the revision request findings (module node order: product contract → use cases → acceptance → architecture → reconcile), bind the exact accepted desk material as the warm-start subject, and route there. An unknown owner node fails closed.',
          handler: FORMALIZATION_REVISION_DISPATCH_HANDLER_ID,
          inputSchema: { id: 'factory.formalization-case.v1' },
          outputSchema: { id: 'factory.formalization-revision-dispatch.v1' },
        },
        cells['define-product-contract'],
        cells['model-use-cases'],
        cells['define-acceptance-contract'],
        cells['reconcile-what'],
        {
          ...freeze,
          description:
            'Freeze the revised baseline. Open outcome-map gaps are recorded in the correction ledger first: a desk-owned gap fails closed naming the owner; a human-owned gap pauses with the precise question until the operator answers through the ledger.',
        },
        cells['define-architecture-contract'],
        {
          ...settle,
          description:
            'Settle the revised contract: findings owned by each accepted node are resolved against its exact accepted candidate set.',
        },
        ...base.flow.nodes.filter(node =>
          node.kind === 'kernel' && node.id.startsWith('complete-')),
      ],
      transitions: [
        ...FORMALIZATION_REVISION_OWNER_NODE_ORDER.map(nodeId => ({
          from: 'dispatch-owner-node',
          to: nodeId,
          on: `domain.owner-${nodeId}`,
        })),
        ...base.flow.transitions,
      ],
    },
    artifacts: [
      ...base.artifacts,
      {
        type: 'formalization-revision-dispatch',
        schema: { id: 'factory.formalization-revision-dispatch.v1' },
        authority: 'kernel' as const,
        description:
          'Kernel dispatch production binding the earliest owner node and the exact warm-start subjects.',
      },
    ],
    policies: base.policies.map(policy => ({
      ...policy,
      id: 'formalization-revision-settlement',
      version: '1.0.0',
      description: 'Settles the revised canonical graph; accepted nodes resolve their owned findings.',
    })),
    invariants: [
      ...base.invariants,
      {
        id: 'formalization-revision.exact-subject',
        description:
          'Warm start reads the PREVIOUS ACCEPTED revision of each suffix desk through the accepted author CandidateSet and its sealed production revision — never "latest".',
        enforcement: 'runtime' as const,
      },
      {
        id: 'formalization-revision.sealed-material-immutable',
        description:
          'Sealed revisions and outcome-map files are never edited; successors are new artifacts chained by parentArtifactId.',
        enforcement: 'policy' as const,
      },
      {
        id: 'formalization-revision.resolve-on-acceptance',
        description:
          'A request finding owned by a node is resolved only when that node\'s revised material passes its final gate and acceptance effect.',
        enforcement: 'runtime' as const,
      },
      {
        id: 'formalization-revision.earliest-owner',
        description:
          'Dispatch routes to the earliest owner node by the module node order; unknown owner nodes fail closed.',
        enforcement: 'runtime' as const,
      },
    ],
    executionProfiles: profiles,
  };
})();

function revisionDescription(id: string, baseDescription: string): string {
  const prefix = 'Revision pass (correction continuation): ';
  if (id === 'model-use-cases') {
    return prefix
      + 'revise the accepted use-case desk material from the exact accepted subject and register the next chained outcome map (parentArtifactId). '
      + baseDescription;
  }
  if (id === 'define-acceptance-contract') {
    return prefix
      + 'revise the accepted acceptance desk material and register the next chained outcome map with atomic criterion ownership. '
      + baseDescription;
  }
  if (id === 'reconcile-what') {
    return prefix
      + 're-examine composition and trace coverage of the revised WHAT graph and submit an explicit typed reconciliation report. '
      + baseDescription;
  }
  if (id === 'define-architecture-contract') {
    return prefix
      + 'revise the accepted SRS against the re-frozen baseline without silently expanding WHAT. '
      + baseDescription;
  }
  return prefix
    + 'revise the accepted PRD plus FR/NFR/RULE desk material from the exact accepted subject, carrying the correction findings as the first operations. '
    + baseDescription;
}

export {
  FORMALIZATION_KERNEL_HANDLER_IDS,
};
