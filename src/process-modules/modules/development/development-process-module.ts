import type { ProcessModuleDefinition } from '../../domain/process-module.js';
import { singletonProductionCell } from '../../application/standard-production-cell.js';
import { buildCheckPlan } from '../../application/standard-check-providers.js';
import {
  FACTORY_REVIEW_VERDICT_SCHEMA,
  FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_ID,
  FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_VERSION,
  FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_DIGEST,
  REVIEW_VERDICT_CHECK_PROVIDER_DIGEST,
  REVIEW_VERDICT_CHECK_PROVIDER_ID,
  REVIEW_VERDICT_CHECK_PROVIDER_VERSION,
} from '../../application/review-verdict-check-provider.js';
import { SCENARIO_MAP_SCHEMA } from '../../../modules/development/domain/scenario-map.js';
import { ARCHITECTURE_AMENDMENT_SCHEMA } from '../../../modules/development/domain/architecture-amendment.js';
import { DEVELOPMENT_PROCESS_MODULE_REF } from '../../lifecycles/product-delivery-module-contracts.js';
import { DEVELOPMENT_KERNEL_HANDLER_IDS } from '../../../modules/development/domain/development-kernel-ports.js';
import {
  ACCEPTANCE_VERIFICATION_SCHEMA,
  DEVELOPMENT_CASE_SCHEMA,
  DEVELOPMENT_CERTIFICATE_SCHEMA,
  DEVELOPMENT_IMPLEMENTATION_WORKSET_SCHEMA,
  DEVELOPMENT_IMPLEMENTATION_RESULT_SCHEMA,
  DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA,
  DEVELOPMENT_REVIEW_VERDICT_SCHEMA,
  DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
  DEVELOPMENT_TASK_GRAPH_SCHEMA,
  INTEGRATED_CANDIDATE_SCHEMA,
  INTEGRATED_SOURCE_CANDIDATE_SCHEMA,
  DEVELOPMENT_READINESS_MANIFEST_SCHEMA,
  VERIFIED_INTEGRATION_BUNDLE_SCHEMA,
  DEVELOPMENT_VERIFICATION_EVIDENCE_PRODUCT_SCHEMA,
} from '../../../modules/development/domain/development-schemas.js';
import {
  scenarioMapPayloadContract,
  architectureAmendmentPayloadContract,
  DEVELOPMENT_SCENARIO_MAP_CHECK_PROVIDER_ID,
  DEVELOPMENT_SCENARIO_MAP_CHECK_PROVIDER_VERSION,
  DEVELOPMENT_SCENARIO_MAP_CHECK_PROVIDER_DIGEST,
  DEVELOPMENT_TASK_GRAPH_CHECK_PROVIDER_DIGEST,
  DEVELOPMENT_TASK_GRAPH_CHECK_PROVIDER_ID,
  DEVELOPMENT_TASK_GRAPH_CHECK_PROVIDER_VERSION,
  DEVELOPMENT_TASK_GRAPH_PAYLOAD_CONTRACT_DIGEST,
  DEVELOPMENT_TASK_GRAPH_PAYLOAD_CONTRACT_ID,
  DEVELOPMENT_TASK_GRAPH_PAYLOAD_CONTRACT_VERSION,
  DEVELOPMENT_IMPLEMENTATION_SCOPE_CHECK_PROVIDER_DIGEST,
  DEVELOPMENT_IMPLEMENTATION_SCOPE_CHECK_PROVIDER_ID,
  DEVELOPMENT_IMPLEMENTATION_SCOPE_CHECK_PROVIDER_VERSION,
  DEVELOPMENT_IMPLEMENTATION_PAYLOAD_CONTRACT_DIGEST,
  DEVELOPMENT_IMPLEMENTATION_PAYLOAD_CONTRACT_ID,
  DEVELOPMENT_IMPLEMENTATION_PAYLOAD_CONTRACT_VERSION,
  DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_DIGEST,
  DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_ID,
  DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_VERSION,
  DEVELOPMENT_VERIFICATION_PAYLOAD_CONTRACT_DIGEST,
  DEVELOPMENT_VERIFICATION_PAYLOAD_CONTRACT_ID,
  DEVELOPMENT_VERIFICATION_PAYLOAD_CONTRACT_VERSION,
  DEVELOPMENT_OUTCOME_EVIDENCE_PAYLOAD_CONTRACT_DIGEST,
  DEVELOPMENT_OUTCOME_EVIDENCE_PAYLOAD_CONTRACT_ID,
  DEVELOPMENT_OUTCOME_EVIDENCE_PAYLOAD_CONTRACT_VERSION,
  DEVELOPMENT_OUTCOME_EVIDENCE_CHECK_PROVIDER_DIGEST,
  DEVELOPMENT_OUTCOME_EVIDENCE_CHECK_PROVIDER_ID,
  DEVELOPMENT_OUTCOME_EVIDENCE_CHECK_PROVIDER_VERSION,
  DEVELOPMENT_REVIEW_VERDICT_PAYLOAD_CONTRACT_DIGEST,
  DEVELOPMENT_REVIEW_VERDICT_PAYLOAD_CONTRACT_ID,
  DEVELOPMENT_REVIEW_VERDICT_PAYLOAD_CONTRACT_VERSION,
  DEVELOPMENT_READINESS_MANIFEST_PAYLOAD_CONTRACT_DIGEST,
  DEVELOPMENT_READINESS_MANIFEST_PAYLOAD_CONTRACT_ID,
  DEVELOPMENT_READINESS_MANIFEST_PAYLOAD_CONTRACT_VERSION,
} from '../../../modules/development/application/development-check-providers.js';
import {
  DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST,
  DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID,
  DEVELOPMENT_JOURNEY_CHECK_PROVIDER_VERSION,
  LOCAL_RUNNABILITY_CHECK_PROVIDER_DIGEST,
  LOCAL_RUNNABILITY_CHECK_PROVIDER_ID,
  LOCAL_RUNNABILITY_CHECK_PROVIDER_VERSION,
} from '../../../modules/development/application/candidate-check-contracts.js';

export { DEVELOPMENT_PROCESS_MODULE_REF };

const PROCESS_PROTOCOL_SKILL = 'saga-process-module-worker-protocol';
const DEVELOPMENT_RESOURCE_ROOT =
  'src/process-modules/modules/development/package/resources';
const DEVELOPMENT_TRACKER =
  `${DEVELOPMENT_RESOURCE_ROOT}/process-module-stage-tracker.md`;
const SCENARIO_TRACKER = `${DEVELOPMENT_RESOURCE_ROOT}/scenario-analysis-tracker.md`;
const SCENARIO_CALL = `${DEVELOPMENT_RESOURCE_ROOT}/scenario-map-submit-call-template.json`;
const PLANNING_CONTEXT = `${DEVELOPMENT_RESOURCE_ROOT}/planning-review-context-template.json`;
const PLANNING_REVIEW_TRACKER = `${DEVELOPMENT_RESOURCE_ROOT}/planning-review-tracker.md`;
const DEVELOPMENT_SUBMISSION_CALL =
  `${DEVELOPMENT_RESOURCE_ROOT}/task-graph-submit-call-template.json`;
const DEVELOPMENT_CHECKLIST =
  `${DEVELOPMENT_RESOURCE_ROOT}/task-graph-planner-checklist.md`;
const IMPLEMENTATION_TRACKER =
  `${DEVELOPMENT_RESOURCE_ROOT}/implementation-task-tracker.md`;
const IMPLEMENTATION_CHECKLIST =
  `${DEVELOPMENT_RESOURCE_ROOT}/implementation-worker-checklist.md`;
const READINESS_CHECKLIST =
  `${DEVELOPMENT_RESOURCE_ROOT}/readiness-certification-checklist.md`;

const COMMON_READ_TOOLS = [
  'task_get', 'task_list', 'artifact_list', 'artifact_get', 'trace_list', 'repository_list',
  'repository_checkout_list', 'candidate_read', 'product_read', 'Read', 'Glob', 'Grep',
] as const;
const COMMON_WRITE_TOOLS = [
  ...COMMON_READ_TOOLS,
  'worker_done',
  'worker_merge_acquire', 'worker_merge_release',
  'verification_record',
  'product_submit',
  'Write', 'Edit', 'Bash',
] as const;
const ANALYSIS_TOOLS = [...COMMON_READ_TOOLS, 'worker_done', 'product_submit', 'Write', 'Edit'] as const;

const PLANNER_CHECK_PLAN = buildCheckPlan(
  'development.plan-task-graph.final',
  [{
    providerId: DEVELOPMENT_TASK_GRAPH_CHECK_PROVIDER_ID,
    version: DEVELOPMENT_TASK_GRAPH_CHECK_PROVIDER_VERSION,
    providerDigest: DEVELOPMENT_TASK_GRAPH_CHECK_PROVIDER_DIGEST,
  }],
);
const SCENARIO_CHECK_PLAN = buildCheckPlan('development.scenario-analysis.final', [{
  providerId: DEVELOPMENT_SCENARIO_MAP_CHECK_PROVIDER_ID,
  version: DEVELOPMENT_SCENARIO_MAP_CHECK_PROVIDER_VERSION,
  providerDigest: DEVELOPMENT_SCENARIO_MAP_CHECK_PROVIDER_DIGEST,
  repairTargetRoleOnFailure: 'author',
  indeterminateDisposition: 'human-required',
  expectedSubjectSchemaRef: SCENARIO_MAP_SCHEMA,
  subjectScope: 'cell-product',
}]);
const PLANNING_REVIEW_PLAN = buildCheckPlan('development.plan-task-graph.review', [{
  providerId: REVIEW_VERDICT_CHECK_PROVIDER_ID,
  version: REVIEW_VERDICT_CHECK_PROVIDER_VERSION,
  providerDigest: REVIEW_VERDICT_CHECK_PROVIDER_DIGEST,
  // Composition review: the reviewer states one decision per accepted outcome.
  // An approved verdict naming an unsupported link is routed to the link's
  // owner by the route-planning-review kernel. The gate demands the decisions
  // itself (`requireOutcomeDecisions`): the shared review provider resolves the
  // outcome keys through every module's reader, answers "nothing to demand"
  // for a contract written before the map existed, and treats a missing
  // decision as indeterminate evidence about the REVIEW — the same subject is
  // checked again with the reviewer as the target; the plan is not regenerated.
  parameters: {
    verdictSchemaRef: FACTORY_REVIEW_VERDICT_SCHEMA,
    routePlanningDefects: true,
    // Composition review is demanded by the GATE: a missing decision is
    // indeterminate evidence about the review (the SAME subject is checked
    // again, the reviewer is the indeterminate repair target), never a plan
    // rejection. The shared readers (review-verdict-check-provider) resolve
    // the accepted outcome keys from the subject's own solution contract.
    requireOutcomeDecisions: true,
  },
  repairTargetRoleOnFailure: 'author',
  repairTargetRoleOnIndeterminate: 'reviewer',
  expectedSubjectSchemaRef: FACTORY_REVIEW_VERDICT_SCHEMA,
  subjectScope: 'cell-product',
}]);
const AMENDMENT_REVIEW_PLAN = buildCheckPlan('development.architecture-amendment.review', [{
  providerId: REVIEW_VERDICT_CHECK_PROVIDER_ID,
  version: REVIEW_VERDICT_CHECK_PROVIDER_VERSION,
  providerDigest: REVIEW_VERDICT_CHECK_PROVIDER_DIGEST,
  parameters: { verdictSchemaRef: FACTORY_REVIEW_VERDICT_SCHEMA, routeBaselineDefects: true },
  repairTargetRoleOnFailure: 'author', repairTargetRoleOnIndeterminate: 'reviewer',
  expectedSubjectSchemaRef: FACTORY_REVIEW_VERDICT_SCHEMA, subjectScope: 'cell-product',
}]);
const IMPLEMENTATION_AUTHOR_PLAN = buildCheckPlan(
  'development.implementation.author.v2',
  [{
    providerId: DEVELOPMENT_IMPLEMENTATION_SCOPE_CHECK_PROVIDER_ID,
    version: DEVELOPMENT_IMPLEMENTATION_SCOPE_CHECK_PROVIDER_VERSION,
    providerDigest: DEVELOPMENT_IMPLEMENTATION_SCOPE_CHECK_PROVIDER_DIGEST,
    repairTargetRoleOnFailure: 'author',
    repairTargetRoleOnIndeterminate: 'author',
    // Desync firewall: this check reads an implementation-result payload and
    // its Git diff. If the cell's product contract ever changes shape (e.g.
    // a managed textual candidate), module install must fail here instead of
    // the gate rejecting every submission live.
    expectedSubjectSchemaRef: DEVELOPMENT_IMPLEMENTATION_RESULT_SCHEMA,
    subjectScope: 'cell-product',
  }],
);
const IMPLEMENTATION_FINAL_PLAN = buildCheckPlan(
  'development.implementation.final',
  [{
    providerId: REVIEW_VERDICT_CHECK_PROVIDER_ID,
    version: REVIEW_VERDICT_CHECK_PROVIDER_VERSION,
    providerDigest: REVIEW_VERDICT_CHECK_PROVIDER_DIGEST,
    parameters: { verdictSchemaRef: DEVELOPMENT_REVIEW_VERDICT_SCHEMA },
    repairTargetRoleOnFailure: 'author',
    repairTargetRoleOnIndeterminate: 'reviewer',
    expectedSubjectSchemaRef: DEVELOPMENT_REVIEW_VERDICT_SCHEMA,
    subjectScope: 'cell-product',
  }],
);
const VERIFICATION_FINAL_PLAN = buildCheckPlan(
  'development.verification.final.v4',
  [{
    providerId: DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_ID,
    version: DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_VERSION,
    providerDigest: DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_DIGEST,
    // Failed evidence refutes the FROZEN candidate (a producer defect), not
    // the verifier's product — the verifier must not repair its verdict.
    failureOwnership: 'upstream',
    repairTargetRoleOnIndeterminate: 'author',
  }],
);
const OUTCOME_VERIFICATION_FINAL_PLAN = buildCheckPlan(
  'development.outcome-verification.final.v1',
  [{
    providerId: DEVELOPMENT_OUTCOME_EVIDENCE_CHECK_PROVIDER_ID,
    version: DEVELOPMENT_OUTCOME_EVIDENCE_CHECK_PROVIDER_VERSION,
    providerDigest: DEVELOPMENT_OUTCOME_EVIDENCE_CHECK_PROVIDER_DIGEST,
    failureOwnership: 'upstream',
    repairTargetRoleOnIndeterminate: 'author',
  }],
);
const READINESS_CERTIFICATION_PLAN = buildCheckPlan(
  'development.readiness-certification.final.v2',
  [{
    providerId: LOCAL_RUNNABILITY_CHECK_PROVIDER_ID,
    version: LOCAL_RUNNABILITY_CHECK_PROVIDER_VERSION,
    providerDigest: LOCAL_RUNNABILITY_CHECK_PROVIDER_DIGEST,
    // The runnability subject resolves (LR-01) to the FROZEN integrated
    // release candidate produced upstream — not this verifier's own probe.
    // A deterministic failure is a producer defect: escalate to 'failed'
    // (continuation re-routes the defect to the producing workshop) instead
    // of burning this workplace's repair budget on probe rewrites that
    // cannot fix the product.
    expectedSubjectSchemaRef: DEVELOPMENT_READINESS_MANIFEST_SCHEMA,
    subjectScope: 'cell-product',
    // A deterministic runnability failure refutes the FROZEN tree — the
    // manifest author cannot repair it; escalate without burning repairs.
    failureOwnership: 'upstream',
    repairTargetRoleOnIndeterminate: 'author',
  },
  // Executed whole-result authority: when the manifest declares a journey
  // section, each outcome command is run against the exact frozen tree and
  // the receipt records per-outcome pass/fail. The operator's three cases
  // stay distinct in both contract and routing:
  //   (1) executed + passed → the product is verified;
  //   (2) executed and the PRODUCT failed (non-zero exit, timeout kill) →
  //       outcome 'failed' (failureOwnership 'upstream'): the gate escalates
  //       and settlement issues rework-required naming the assembly owner of
  //       the failed outcome — nobody re-dispatches the verifier or the
  //       author to make a defective product pass;
  //   (3) the check COULD NOT EXECUTE (subject unresolvable, malformed
  //       journey section, git archive/tar failure, unspawnable command) →
  //       outcome 'error' → fail-closed repair_required routed to
  //       repairTargetRoleOnIndeterminate 'author' — the readiness manifest
  //       author (or the substrate) repairs; never a negative verdict
  //       against the product.
  // An absent section is not one of the three cases: the receipt passes with
  // a note and settlement blocks it as outcome-journey-missing — an asserted
  // whole result is never accepted.
  {
    providerId: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID,
    version: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_VERSION,
    providerDigest: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST,
    expectedSubjectSchemaRef: DEVELOPMENT_READINESS_MANIFEST_SCHEMA,
    subjectScope: 'cell-product',
    failureOwnership: 'upstream',
    repairTargetRoleOnIndeterminate: 'author',
  }],
);

export const developmentProcessModule: ProcessModuleDefinition = {
  identity: {
    ...DEVELOPMENT_PROCESS_MODULE_REF,
    kind: 'development',
    displayName: 'Solution Development',
    description:
      'Plans, implements, reviews, integrates, freezes and verifies one exact release candidate.',
  },
  inputContract: { id: DEVELOPMENT_CASE_SCHEMA },
  outputContract: { id: VERIFIED_INTEGRATION_BUNDLE_SCHEMA },
  outcomes: [
    { code: 'verified', description: 'All required implementation and acceptance evidence binds to the unchanged frozen candidate.', terminal: true },
    { code: 'rework-required', description: 'Implementation, review or acceptance evidence found a product defect that requires a new work cycle.', terminal: true },
    { code: 'clarification-required', description: 'The accepted decomposition cannot be converted into a complete, deterministic task graph.', terminal: true },
    { code: 'blocked', description: 'Required work, trusted evidence, integration state or a human decision is unavailable.', terminal: true },
    { code: 'failed', description: 'Development infrastructure or immutable lineage validation failed.', terminal: true },
  ],
  flow: {
    id: 'factory.development.standard',
    version: '2.5.0',
    entryNodeId: 'bind-correction-chain',
    nodes: [
      {
        id: 'bind-correction-chain',
        label: 'Bind Correction Chain',
        kind: 'kernel',
        description: 'Bind the order correction chain: a normal run starts at pass 1; a revision continuation starts at the chain current pass — five substantive passes including the original, no sixth.',
        handler: DEVELOPMENT_KERNEL_HANDLER_IDS.bindCorrectionChain,
        inputSchema: { id: DEVELOPMENT_CASE_SCHEMA },
        outputSchema: { id: 'factory.development-correction-context.v1' },
      },
      {
        id: 'analyse-scenarios',
        label: 'Analyse Scenarios',
        kind: 'production-cell',
        description: 'Analyse the accepted Development case and produce a scenario map for planning.',
        inputSchema: { id: 'factory.development-correction-context.v1' },
        outputSchema: { id: SCENARIO_MAP_SCHEMA },
        cellDefinition: singletonProductionCell({
          id: 'development-scenario-analysis',
          workKeyPassBinding: 'planningPass',
          executionProfileId: 'development-scenario-analyst',
          outputSchemaRef: SCENARIO_MAP_SCHEMA,
          payloadContract: {
            contractId: scenarioMapPayloadContract.contractId,
            version: scenarioMapPayloadContract.version,
            contractDigest: scenarioMapPayloadContract.contractDigest,
          },
          cardinality: '1', maxAttempts: 3, onExhausted: 'pause',
          checkPlan: SCENARIO_CHECK_PLAN,
          acceptedTransition: 'bind-scenario-plan',
          failedTransition: 'complete-failed', humanRequiredTransition: 'complete-blocked',
        }),
      },
      {
        id: 'bind-scenario-plan', label: 'Bind Scenario Plan', kind: 'kernel',
        description: 'Bind the accepted scenario map to the original Development case for planning.',
        handler: DEVELOPMENT_KERNEL_HANDLER_IDS.bindScenarioPlan,
        inputSchema: { id: SCENARIO_MAP_SCHEMA },
        outputSchema: { id: 'factory.planning-input.v1' },
      },
      {
        id: 'plan-task-graph',
        label: 'Plan Task Graph',
        kind: 'production-cell',
        description:
          'Produce one typed implementation/integration/verification graph; the cell gate validates exact lineage, coverage and DAG semantics before acceptance.',
        inputSchema: { id: 'factory.planning-input.v1' },
        outputSchema: { id: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA },
        cellDefinition: singletonProductionCell({
          id: 'development-plan-task-graph',
          workKeyPassBinding: 'planningPass',
          executionProfileId: 'development-task-graph-planner',
          outputSchemaRef: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
          payloadContract: {
            contractId: DEVELOPMENT_TASK_GRAPH_PAYLOAD_CONTRACT_ID,
            version: DEVELOPMENT_TASK_GRAPH_PAYLOAD_CONTRACT_VERSION,
            contractDigest: DEVELOPMENT_TASK_GRAPH_PAYLOAD_CONTRACT_DIGEST,
          },
          cardinality: '1',
          maxAttempts: 3,
          onExhausted: 'pause',
          checkPlan: PLANNER_CHECK_PLAN,
          review: {
            executionProfileId: 'development-plan-reviewer',
            verdictSchemaRef: FACTORY_REVIEW_VERDICT_SCHEMA,
            // The verdict payload is the SHARED review-verdict contract (one
            // registration per schema id). Outcome decisions ride as the
            // optional extension validated by the gate and routed by the
            // kernel; the development verdict contract (1.2.0) pins the
            // extension for the module's own implementation-review schema.
            payloadContract: {
              contractId: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_ID,
              version: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_VERSION,
              contractDigest: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_DIGEST,
            },
            finalCheckPlan: PLANNING_REVIEW_PLAN,
          },
          acceptedTransition: 'route-planning-review',
          failedTransition: 'complete-failed',
          humanRequiredTransition: 'complete-blocked',
        }),
      },
      {
        id: 'route-planning-review', label: 'Route Planning Review', kind: 'kernel',
        description: 'Route the exact review verdict before any proposed tasks are materialized.',
        handler: DEVELOPMENT_KERNEL_HANDLER_IDS.routePlanningReview,
      },
      {
        id: 'stop-for-architecture-review', label: 'Request Architecture Review', kind: 'kernel',
        description: 'Preserve the exact architecture revision request and stop before task materialization.',
        handler: DEVELOPMENT_KERNEL_HANDLER_IDS.stopForArchitectureReview,
      },
      {
        id: 'revise-architecture', label: 'Revise Architecture', kind: 'production-cell',
        description: 'Author and independently review an amendment to the immutable accepted SRS.',
        inputSchema: { id: 'factory.planning-review-route.v1' },
        outputSchema: { id: ARCHITECTURE_AMENDMENT_SCHEMA },
        cellDefinition: singletonProductionCell({
          id: 'development-architecture-amendment', workKeyPassBinding: 'planningPass',
          executionProfileId: 'development-architecture-author',
          outputSchemaRef: ARCHITECTURE_AMENDMENT_SCHEMA, cardinality: '1',
          payloadContract: { contractId: architectureAmendmentPayloadContract.contractId,
            version: architectureAmendmentPayloadContract.version,
            contractDigest: architectureAmendmentPayloadContract.contractDigest },
          maxAttempts: 3, onExhausted: 'pause',
          review: { executionProfileId: 'development-architecture-reviewer',
            verdictSchemaRef: FACTORY_REVIEW_VERDICT_SCHEMA,
            payloadContract: { contractId: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_ID,
              version: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_VERSION,
              contractDigest: FACTORY_REVIEW_VERDICT_PAYLOAD_CONTRACT_DIGEST },
            finalCheckPlan: AMENDMENT_REVIEW_PLAN },
          acceptedTransition: 'bind-architecture-amendment', failedTransition: 'complete-failed',
          humanRequiredTransition: 'complete-blocked',
        }),
      },
      {
        id: 'bind-architecture-amendment', label: 'Bind Accepted Amendment', kind: 'kernel',
        description: 'Verify the accepted amendment against the exact SRS and revision request.',
        handler: DEVELOPMENT_KERNEL_HANDLER_IDS.bindArchitectureAmendment,
      },
      {
        id: 'resolve-task-graph',
        label: 'Freeze Task Graph',
        kind: 'kernel',
        description:
          'Canonicalize the already gate-accepted task-graph proposal and materialize its projected work idempotently.',
        handler: DEVELOPMENT_KERNEL_HANDLER_IDS.resolveTaskGraph,
        inputSchema: { id: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA },
        outputSchema: { id: DEVELOPMENT_TASK_GRAPH_SCHEMA },
      },
      {
        id: 'implement-work-items',
        label: 'Implement and Review Work Items',
        kind: 'production-cell',
        description:
          'Fan out validated implementation items through the universal Workplace author/review/gate/repair loop.',
        cellDefinition: {
          id: 'development-implementation',
          inputSelectors: ['resolve-task-graph.items'],
          materialization: {
            sourceBinding: 'resolve-task-graph',
            workKeySelector: 'items',
            dependencySelector: 'dependsOnKeys',
            completionPolicy: 'all',
            taskProvenance: { sourceArtifactIdsSelector: 'acceptanceCriterionIds' },
          },
          author: {
            skillRef: 'development-implementation-worker',
            capabilityPreset: 'sandbox-code-author',
          },
          productContracts: [{
            binding: 'implementationResult',
            schemaRef: DEVELOPMENT_IMPLEMENTATION_RESULT_SCHEMA,
            mediaType: 'application/json',
            cardinality: '1',
            payloadContract: {
              contractId: DEVELOPMENT_IMPLEMENTATION_PAYLOAD_CONTRACT_ID,
              version: DEVELOPMENT_IMPLEMENTATION_PAYLOAD_CONTRACT_VERSION,
              contractDigest: DEVELOPMENT_IMPLEMENTATION_PAYLOAD_CONTRACT_DIGEST,
            },
          }],
          authorGate: {
            gateId: 'development-implementation-author',
            gatePhase: 'author',
            checkPlan: IMPLEMENTATION_AUTHOR_PLAN,
          },
          review: {
            reviewer: {
              skillRef: 'development-implementation-reviewer',
              capabilityPreset: 'sandbox-code-reviewer',
            },
            verdictSchemaRef: DEVELOPMENT_REVIEW_VERDICT_SCHEMA,
            payloadContract: {
              contractId: DEVELOPMENT_REVIEW_VERDICT_PAYLOAD_CONTRACT_ID,
              version: DEVELOPMENT_REVIEW_VERDICT_PAYLOAD_CONTRACT_VERSION,
              contractDigest: DEVELOPMENT_REVIEW_VERDICT_PAYLOAD_CONTRACT_DIGEST,
            },
            finalGate: {
              gateId: 'development-implementation-final',
              gatePhase: 'final',
              checkPlan: IMPLEMENTATION_FINAL_PLAN,
            },
          },
          recovery: { maxAttempts: 3, onExhausted: 'requeue' },
          postAcceptanceEffect: 'git-integration',
          transitions: {
            accepted: 'freeze-integrated-candidate',
            humanRequired: 'complete-blocked',
            failed: 'complete-failed',
          },
        },
      },
      {
        id: 'freeze-integrated-candidate',
        label: 'Freeze Integrated Candidate',
        kind: 'kernel',
        description:
          'Observe the declared integration branches and persist one immutable content-addressed candidate after all accepted implementation results are merged.',
        handler: DEVELOPMENT_KERNEL_HANDLER_IDS.freezeIntegratedCandidate,
        inputSchema: { id: DEVELOPMENT_IMPLEMENTATION_RESULT_SCHEMA },
        outputSchema: { id: INTEGRATED_SOURCE_CANDIDATE_SCHEMA },
      },
      {
        id: 'certify-product-readiness',
        label: 'Certify Product Readiness',
        kind: 'production-cell',
        description: 'Declare and execute one candidate-wide run contract against the exact integrated source.',
        inputSchema: { id: INTEGRATED_SOURCE_CANDIDATE_SCHEMA },
        outputSchema: { id: DEVELOPMENT_READINESS_MANIFEST_SCHEMA },
        cellDefinition: singletonProductionCell({
          id: 'development-readiness-certification',
          executionProfileId: 'development-readiness-certifier',
          outputSchemaRef: DEVELOPMENT_READINESS_MANIFEST_SCHEMA,
          payloadContract: {
            contractId: DEVELOPMENT_READINESS_MANIFEST_PAYLOAD_CONTRACT_ID,
            version: DEVELOPMENT_READINESS_MANIFEST_PAYLOAD_CONTRACT_VERSION,
            contractDigest: DEVELOPMENT_READINESS_MANIFEST_PAYLOAD_CONTRACT_DIGEST,
          },
          cardinality: '1',
          maxAttempts: 3,
          onExhausted: 'requeue',
          checkPlan: READINESS_CERTIFICATION_PLAN,
          acceptedTransition: 'bind-runnable-candidate',
          failedTransition: 'complete-failed',
          humanRequiredTransition: 'complete-blocked',
        }),
      },
      {
        id: 'bind-runnable-candidate',
        label: 'Bind Runnable Candidate',
        kind: 'kernel',
        description: 'Bind the exact accepted readiness manifest and deterministic receipt to the frozen source.',
        handler: DEVELOPMENT_KERNEL_HANDLER_IDS.bindRunnableCandidate,
        inputSchema: { id: DEVELOPMENT_READINESS_MANIFEST_SCHEMA },
        outputSchema: { id: INTEGRATED_CANDIDATE_SCHEMA },
      },
      {
        id: 'verify-outcomes',
        label: 'Verify Accepted Outcomes',
        kind: 'production-cell',
        description:
          'Fan out independent whole-result verification over the exact frozen candidate: one verifier per accepted outcome walks the assembled result from the promised entry through every critical handoff to the observable end.',
        inputSchema: { id: INTEGRATED_CANDIDATE_SCHEMA },
        outputSchema: { id: DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA },
        cellDefinition: {
          id: 'development-outcome-verification',
          inputSelectors: [
            'resolve-task-graph.outcomeVerificationItems',
            'bind-runnable-candidate.candidate',
          ],
          materialization: {
            sourceBinding: 'resolve-task-graph',
            workKeySelector: 'outcomeVerificationItems',
            completionPolicy: 'all',
            // No verification target: the engine reserves targets for
            // verification.ac items; a whole-result item is provenance-only
            // over the accepted outcome, not an AC artifact check.
            taskProvenance: {
              sourceArtifactIdsSelector: 'acceptanceCriterionIds',
              // No single verification target: the whole-result item verifies the
              // assembled outcome, not one criterion artifact (the engine allows
              // a target only for verification.ac).
            },
          },
          author: {
            skillRef: 'development-outcome-verifier',
            capabilityPreset: 'sandbox-verifier',
          },
          productContracts: [{
            binding: 'outcomeEvidence',
            schemaRef: DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA,
            mediaType: 'application/json',
            cardinality: '1',
            payloadContract: {
              contractId: DEVELOPMENT_OUTCOME_EVIDENCE_PAYLOAD_CONTRACT_ID,
              version: DEVELOPMENT_OUTCOME_EVIDENCE_PAYLOAD_CONTRACT_VERSION,
              contractDigest: DEVELOPMENT_OUTCOME_EVIDENCE_PAYLOAD_CONTRACT_DIGEST,
            },
          }],
          authorGate: {
            gateId: 'development-outcome-verification-final',
            gatePhase: 'final',
            checkPlan: OUTCOME_VERIFICATION_FINAL_PLAN,
          },
          recovery: { maxAttempts: 2, onExhausted: 'requeue' },
          transitions: {
            accepted: 'verify-acceptance',
            humanRequired: 'complete-blocked',
            failed: 'settle-development',
          },
        },
      },
      {
        id: 'verify-acceptance',
        label: 'Verify Acceptance Criteria',
        kind: 'production-cell',
        description:
          'Fan out independent acceptance verification over the exact frozen candidate.',
        cellDefinition: {
          id: 'development-verification',
          inputSelectors: [
            'resolve-task-graph.verificationItems',
            'bind-runnable-candidate.candidate',
          ],
          materialization: {
            sourceBinding: 'resolve-task-graph',
            workKeySelector: 'verificationItems',
            completionPolicy: 'all',
            taskProvenance: {
              sourceArtifactIdsSelector: 'acceptanceCriterionIds',
              verificationTargetArtifactIdSelector: 'acceptanceCriterionIds',
            },
          },
          author: {
            skillRef: 'development-verification-worker',
            capabilityPreset: 'sandbox-verifier',
          },
          productContracts: [{
            binding: 'verificationEvidence',
            schemaRef: DEVELOPMENT_VERIFICATION_EVIDENCE_PRODUCT_SCHEMA,
            mediaType: 'application/json',
            cardinality: '1',
            payloadContract: {
              contractId: DEVELOPMENT_VERIFICATION_PAYLOAD_CONTRACT_ID,
              version: DEVELOPMENT_VERIFICATION_PAYLOAD_CONTRACT_VERSION,
              contractDigest: DEVELOPMENT_VERIFICATION_PAYLOAD_CONTRACT_DIGEST,
            },
          }],
          authorGate: {
            gateId: 'development-verification-final',
            gatePhase: 'final',
            checkPlan: VERIFICATION_FINAL_PLAN,
          },
          recovery: { maxAttempts: 2, onExhausted: 'requeue' },
          transitions: {
            accepted: 'settle-development',
            humanRequired: 'complete-blocked',
            // See the flow transition comment: a failed verification verdict
            // is routed through settlement for an explicit completion and a
            // continuation-acceptable terminal outcome (blocked/rework).
            failed: 'settle-development',
          },
        },
      },
      {
        id: 'settle-development',
        label: 'Settle Development',
        kind: 'kernel',
        description:
          'Re-read exact accepted Cell products and the frozen candidate, then issue the deterministic Development certificate.',
        handler: DEVELOPMENT_KERNEL_HANDLER_IDS.settle,
        inputSchema: { id: DEVELOPMENT_TASK_GRAPH_SCHEMA },
        outputSchema: { id: DEVELOPMENT_CERTIFICATE_SCHEMA },
      },
      ...['verified', 'rework-required', 'clarification-required', 'blocked', 'failed']
        .map(code => ({
          id: `complete-${code}`,
          label: `Complete: ${code}`,
          kind: 'kernel' as const,
          description: `Emit the local Development process outcome '${code}'.`,
          handler: 'process-outcome-emitter',
          emitsOutcome: code,
        })),
    ],
    transitions: [
      { from: 'bind-correction-chain', to: 'analyse-scenarios', on: 'domain.bound' },
      { from: 'bind-correction-chain', to: 'complete-failed', on: 'domain.failed' },
      { from: 'analyse-scenarios', to: 'bind-scenario-plan', on: 'domain.accepted' },
      { from: 'analyse-scenarios', to: 'complete-failed', on: 'domain.failed' },
      { from: 'bind-scenario-plan', to: 'plan-task-graph', on: 'domain.bound' },
      { from: 'bind-scenario-plan', to: 'complete-failed', on: 'domain.failed' },
      { from: 'plan-task-graph', to: 'route-planning-review', on: 'domain.accepted' },
      { from: 'route-planning-review', to: 'resolve-task-graph', on: 'domain.approved' },
      { from: 'route-planning-review', to: 'analyse-scenarios', on: 'domain.scenario-revision' },
      { from: 'route-planning-review', to: 'revise-architecture', on: 'domain.architecture-revision-required' },
      { from: 'route-planning-review', to: 'stop-for-architecture-review', on: 'domain.baseline-review-required' },
      { from: 'revise-architecture', to: 'bind-architecture-amendment', on: 'domain.accepted' },
      { from: 'revise-architecture', to: 'complete-failed', on: 'domain.failed' },
      { from: 'bind-architecture-amendment', to: 'analyse-scenarios', on: 'domain.bound' },
      { from: 'bind-architecture-amendment', to: 'stop-for-architecture-review', on: 'domain.baseline-review-required' },
      { from: 'stop-for-architecture-review', to: 'complete-clarification-required', on: 'domain.clarification-required' },
      { from: 'route-planning-review', to: 'stop-for-architecture-review', on: 'domain.exhausted' },
      { from: 'plan-task-graph', to: 'complete-failed', on: 'domain.failed' },
      { from: 'resolve-task-graph', to: 'implement-work-items', on: 'domain.valid' },
      { from: 'resolve-task-graph', to: 'settle-development', on: 'domain.clarification-required' },
      { from: 'resolve-task-graph', to: 'settle-development', on: 'domain.failed' },
      { from: 'implement-work-items', to: 'freeze-integrated-candidate', on: 'domain.accepted' },
      { from: 'implement-work-items', to: 'complete-failed', on: 'domain.failed' },
      { from: 'freeze-integrated-candidate', to: 'certify-product-readiness', on: 'domain.frozen' },
      { from: 'freeze-integrated-candidate', to: 'settle-development', on: 'domain.failed' },
      { from: 'certify-product-readiness', to: 'bind-runnable-candidate', on: 'domain.accepted' },
      // A failed upstream readiness/journey verdict refutes the frozen tree:
      // route the failure through settlement for the explicit terminal
      // outcome (rework-required with the owning desk) instead of looping
      // repairs that can never fix a frozen candidate.
      { from: 'certify-product-readiness', to: 'settle-development', on: 'domain.failed' },
      { from: 'bind-runnable-candidate', to: 'verify-outcomes', on: 'domain.bound-outcomes' },
      { from: 'bind-runnable-candidate', to: 'verify-acceptance', on: 'domain.bound' },
      { from: 'bind-runnable-candidate', to: 'settle-development', on: 'domain.failed' },
      { from: 'verify-outcomes', to: 'verify-acceptance', on: 'domain.accepted' },
      // A failed whole-result verdict refuted the frozen candidate; like the
      // per-AC verification failure it routes through settlement for an
      // explicit terminal outcome (rework-required for the owning desk).
      { from: 'verify-outcomes', to: 'settle-development', on: 'domain.failed' },
      { from: 'verify-acceptance', to: 'settle-development', on: 'domain.accepted' },
      // Upstream-defect escalation: a failed verification verdict refuted the
      // FROZEN integrated candidate (failureOwnership:'upstream'). Route the
      // failure through the settlement kernel — exactly like the other
      // failed-cell transitions above — so it issues an explicit
      // ModuleCompletion and a terminal conveyor outcome the Development
      // continuation service accepts (blocked on missing verification
      // evidence, rework-required on failed evidence).
      { from: 'verify-acceptance', to: 'settle-development', on: 'domain.failed' },
      ...['verified', 'rework-required', 'clarification-required', 'blocked', 'failed']
        .map(code => ({
          from: 'settle-development',
          to: `complete-${code}`,
          on: `domain.${code}`,
        })),
    ],
    terminalNodeIds: [
      'complete-verified', 'complete-rework-required',
      'complete-clarification-required', 'complete-blocked', 'complete-failed',
    ],
  },
  artifacts: [
    { type: 'development-case', schema: { id: DEVELOPMENT_CASE_SCHEMA }, authority: 'kernel', description: 'Immutable Development input.' },
    { type: 'scenario-map', schema: { id: SCENARIO_MAP_SCHEMA }, authority: 'worker', description: 'Accepted scenario analysis for task-graph planning.' },
    { type: 'development-task-graph-proposal', schema: { id: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA }, authority: 'worker', description: 'Typed planner product inspected inside its Production Cell.' },
    { type: 'development-task-graph', schema: { id: DEVELOPMENT_TASK_GRAPH_SCHEMA }, authority: 'kernel', description: 'Canonical coverage-complete acyclic work graph.' },
    { type: 'development-implementation-workset', schema: { id: DEVELOPMENT_IMPLEMENTATION_WORKSET_SCHEMA }, authority: 'kernel', description: 'Accepted implementation/review products reconstructed from Cell CandidateSets.' },
    { type: 'integrated-release-candidate', schema: { id: INTEGRATED_CANDIDATE_SCHEMA }, authority: 'kernel', description: 'Frozen integrated repository/build target.' },
    { type: 'integrated-source-candidate', schema: { id: INTEGRATED_SOURCE_CANDIDATE_SCHEMA }, authority: 'kernel', description: 'Exact integrated source before run certification.' },
    { type: 'development-readiness-manifest', schema: { id: DEVELOPMENT_READINESS_MANIFEST_SCHEMA }, authority: 'worker', description: 'Candidate-wide run contract checked against the exact source.' },
    { type: 'acceptance-verification-workset', schema: { id: ACCEPTANCE_VERIFICATION_SCHEMA }, authority: 'kernel', description: 'Independent verification evidence bound to the frozen candidate.' },
    { type: 'development-outcome-evidence', schema: { id: DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA }, authority: 'worker', description: 'Whole-result verification evidence for one accepted outcome, bound to the frozen candidate.' },
    { type: 'verified-integration-bundle', schema: { id: VERIFIED_INTEGRATION_BUNDLE_SCHEMA }, authority: 'kernel', description: 'Canonical Development output for Delivery.' },
    { type: 'development-certificate', schema: { id: DEVELOPMENT_CERTIFICATE_SCHEMA }, authority: 'kernel', description: 'Immutable Development settlement decision.' },
  ],
  policies: [
    { id: 'development-task-graph-validation', version: '2.0.0', handler: DEVELOPMENT_KERNEL_HANDLER_IDS.resolveTaskGraph, description: 'Cell gate validates the proposal; kernel canonicalizes and materializes the accepted graph.' },
    { id: 'development-settlement', version: '1.0.0', handler: DEVELOPMENT_KERNEL_HANDLER_IDS.settle, description: 'Admits only a complete workset with trusted evidence for the unchanged frozen candidate.' },
    { id: 'development-candidate-freeze', version: '1.0.0', handler: DEVELOPMENT_KERNEL_HANDLER_IDS.freezeIntegratedCandidate, description: 'Seals merged repository heads before verification.' },
  ],
  invariants: [
    { id: 'development.planner-cell-gates-graph', description: 'Task-graph semantics are accepted or repaired inside the planner Production Cell before kernel materialization.', enforcement: 'runtime' },
    { id: 'development.review-before-integration', description: 'Only the exact source commit accepted by the implementation Cell may enter integration.', enforcement: 'policy' },
    { id: 'development.integrate-before-verification', description: 'Integration completes and one candidate freezes before verification starts.', enforcement: 'runtime' },
    { id: 'development.evidence-pins-candidate', description: 'Every acceptance record pins the accepted AC hash and frozen candidate hash.', enforcement: 'policy' },
    { id: 'development.whole-result-before-verified', description: 'A declared outcome is verified only by whole-result evidence bound to the exact candidate plus a passed executed-journey receipt; producer assertions and per-AC sums never substitute.', enforcement: 'policy' },
    { id: 'development.no-post-verification-mutation', description: 'Candidate drift invalidates prior evidence.', enforcement: 'policy' },
    { id: 'development.unknown-denies', description: 'Unknown/error verification never authorizes a verified bundle.', enforcement: 'policy' },
    { id: 'development.exact-lineage', description: 'All cells and kernels consume exact immutable refs/hashes.', enforcement: 'test' },
    { id: 'development.module-does-not-route', description: 'Development emits only local outcomes; lifecycle routing is external.', enforcement: 'static' },
  ],
  executionProfiles: [
    ...(['author', 'reviewer'] as const).map(role => ({
      id: `development-architecture-${role}`,
      workIntentKind: `development.architecture-${role}`,
      workIntentSchema: { id: `factory.work-intent.development-architecture-${role}.v1` },
      taskKind: `planning.architecture-${role}`,
      executionSkill: `saga-development-architecture-${role}`, reviewSkill: null,
      protocolSkill: PROCESS_PROTOCOL_SKILL, semanticSkill: `saga-development-architecture-${role}`,
      artifactAcceptanceAuthority: 'kernel-gate' as const, executionMode: 'tracker_only' as const,
      allowedTools: ANALYSIS_TOOLS, trackerTemplate: PLANNING_REVIEW_TRACKER,
      workspaceTemplates: [PLANNING_CONTEXT, `${DEVELOPMENT_RESOURCE_ROOT}/architecture-base-srs-template.md`,
        `${DEVELOPMENT_RESOURCE_ROOT}/architecture-amendment-submit-call-template.json`],
      callTemplates: role === 'author' ? [`${DEVELOPMENT_RESOURCE_ROOT}/architecture-amendment-submit-call-template.json`] : [],
      checklists: [], outputSchema: { id: role === 'author' ? ARCHITECTURE_AMENDMENT_SCHEMA : FACTORY_REVIEW_VERDICT_SCHEMA },
      retryPolicy: { maxAttempts: 3, retryOn: ['schema-rejected'], backoff: 'none' as const },
      recoveryPolicy: { resumeFromCheckpoint: true, reuseWorkIntent: true, reuseAcceptedOutput: true, onExhausted: 'pause' as const },
    })),
    {
      id: 'development-scenario-analyst',
      workIntentKind: 'development.scenario-analysis',
      workIntentSchema: { id: 'factory.work-intent.development-scenario-analysis.v1' },
      taskKind: 'planning.scenario-analysis',
      executionSkill: 'saga-scenario-analyst', reviewSkill: null,
      protocolSkill: PROCESS_PROTOCOL_SKILL, semanticSkill: 'saga-scenario-analyst',
      artifactAcceptanceAuthority: 'kernel-gate', executionMode: 'tracker_only',
      allowedTools: ANALYSIS_TOOLS, trackerTemplate: SCENARIO_TRACKER,
      workspaceTemplates: [SCENARIO_CALL, PLANNING_CONTEXT], callTemplates: [SCENARIO_CALL], checklists: [],
      outputSchema: { id: SCENARIO_MAP_SCHEMA },
      retryPolicy: { maxAttempts: 3, retryOn: ['schema-rejected'], backoff: 'none' },
      recoveryPolicy: { resumeFromCheckpoint: true, reuseWorkIntent: true, reuseAcceptedOutput: true, onExhausted: 'pause' },
    },
    {
      id: 'development-plan-reviewer',
      workIntentKind: 'development.plan-review',
      workIntentSchema: { id: 'factory.work-intent.development-plan-review.v1' },
      taskKind: 'planning.review',
      executionSkill: 'saga-planning-reviewer', reviewSkill: null,
      protocolSkill: PROCESS_PROTOCOL_SKILL, semanticSkill: 'saga-planning-reviewer',
      artifactAcceptanceAuthority: 'kernel-gate', executionMode: 'tracker_only',
      allowedTools: ANALYSIS_TOOLS, trackerTemplate: PLANNING_REVIEW_TRACKER,
      workspaceTemplates: [PLANNING_CONTEXT], callTemplates: [], checklists: [],
      outputSchema: { id: FACTORY_REVIEW_VERDICT_SCHEMA },
      retryPolicy: { maxAttempts: 3, retryOn: ['review-rejected'], backoff: 'none' },
      recoveryPolicy: { resumeFromCheckpoint: true, reuseWorkIntent: true, reuseAcceptedOutput: true, onExhausted: 'pause' },
    },
    {
      id: 'development-task-graph-planner',
      workIntentKind: 'development.plan-task-graph',
      workIntentSchema: { id: 'factory.work-intent.development-task-graph.v1' },
      taskKind: 'planning.decomposition',
      executionSkill: 'saga-planner',
      reviewSkill: null,
      protocolSkill: PROCESS_PROTOCOL_SKILL,
      semanticSkill: 'saga-planner',
      artifactAcceptanceAuthority: 'kernel-gate',
      executionMode: 'tracker_only',
      allowedTools: [
        ...COMMON_READ_TOOLS,
        'conflict_check', 'product_submit', 'worker_done',
        'Write', 'Edit', 'Bash',
      ],
      trackerTemplate: DEVELOPMENT_TRACKER,
      workspaceTemplates: [DEVELOPMENT_SUBMISSION_CALL, DEVELOPMENT_CHECKLIST, PLANNING_CONTEXT],
      callTemplates: [DEVELOPMENT_SUBMISSION_CALL],
      checklists: [DEVELOPMENT_CHECKLIST],
      outputSchema: { id: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA },
      retryPolicy: { maxAttempts: 3, retryOn: ['schema-rejected', 'lineage-gap', 'review-rejected'], backoff: 'none' },
      recoveryPolicy: { resumeFromCheckpoint: true, reuseWorkIntent: true, reuseAcceptedOutput: true, onExhausted: 'pause' },
    },
    {
      id: 'development-implementation-worker',
      workIntentKind: 'development.implementation',
      workIntentSchema: { id: 'factory.work-intent.development-implementation.v1' },
      taskKind: 'development.code',
      executionSkill: 'saga-worker',
      reviewSkill: null,
      protocolSkill: PROCESS_PROTOCOL_SKILL,
      semanticSkill: 'saga-worker',
      artifactAcceptanceAuthority: 'kernel-gate',
      executionMode: 'git_change',
      allowedTools: COMMON_WRITE_TOOLS,
      trackerTemplate: IMPLEMENTATION_TRACKER,
      workspaceTemplates: [IMPLEMENTATION_CHECKLIST],
      callTemplates: [],
      checklists: [IMPLEMENTATION_CHECKLIST],
      outputSchema: { id: DEVELOPMENT_IMPLEMENTATION_RESULT_SCHEMA },
      retryPolicy: { maxAttempts: 3, retryOn: ['review-rejected', 'merge-conflict'], backoff: 'none' },
      recoveryPolicy: { resumeFromCheckpoint: true, reuseWorkIntent: true, reuseAcceptedOutput: true, onExhausted: 'pause' },
    },
    {
      id: 'development-implementation-reviewer',
      workIntentKind: 'development.implementation-review',
      workIntentSchema: { id: 'factory.work-intent.development-implementation-review.v1' },
      taskKind: 'development.code.review',
      executionSkill: 'saga-development-code-reviewer',
      reviewSkill: null,
      protocolSkill: PROCESS_PROTOCOL_SKILL,
      semanticSkill: 'saga-development-code-reviewer',
      artifactAcceptanceAuthority: 'kernel-gate',
      executionMode: 'tracker_only',
      allowedTools: COMMON_WRITE_TOOLS,
      trackerTemplate: IMPLEMENTATION_TRACKER,
      workspaceTemplates: [IMPLEMENTATION_CHECKLIST],
      callTemplates: [],
      checklists: [IMPLEMENTATION_CHECKLIST],
      outputSchema: { id: DEVELOPMENT_REVIEW_VERDICT_SCHEMA },
      retryPolicy: { maxAttempts: 2, retryOn: ['review-rejected'], backoff: 'none' },
      recoveryPolicy: { resumeFromCheckpoint: true, reuseWorkIntent: true, reuseAcceptedOutput: true, onExhausted: 'pause' },
    },
    {
      id: 'development-readiness-certifier',
      workIntentKind: 'development.readiness-certification',
      workIntentSchema: { id: 'factory.work-intent.development-readiness-certification.v1' },
      taskKind: 'development.readiness',
      executionSkill: 'saga-readiness-certifier',
      reviewSkill: null,
      protocolSkill: PROCESS_PROTOCOL_SKILL,
      semanticSkill: 'saga-readiness-certifier',
      artifactAcceptanceAuthority: 'kernel-gate',
      executionMode: 'tracker_only',
      allowedTools: COMMON_WRITE_TOOLS,
      trackerTemplate: IMPLEMENTATION_TRACKER,
      workspaceTemplates: [READINESS_CHECKLIST],
      callTemplates: [],
      checklists: [READINESS_CHECKLIST],
      outputSchema: { id: DEVELOPMENT_READINESS_MANIFEST_SCHEMA },
      retryPolicy: { maxAttempts: 3, retryOn: ['evidence-rejected'], backoff: 'none' },
      recoveryPolicy: { resumeFromCheckpoint: true, reuseWorkIntent: true, reuseAcceptedOutput: true, onExhausted: 'pause' },
    },
    {
      id: 'development-verification-worker',
      workIntentKind: 'development.verification',
      workIntentSchema: { id: 'factory.work-intent.development-verification.v1' },
      taskKind: 'verification.ac',
      executionSkill: 'saga-worker',
      reviewSkill: null,
      protocolSkill: PROCESS_PROTOCOL_SKILL,
      semanticSkill: 'saga-worker',
      artifactAcceptanceAuthority: 'kernel-gate',
      executionMode: 'tracker_only',
      allowedTools: COMMON_WRITE_TOOLS,
      trackerTemplate: IMPLEMENTATION_TRACKER,
      workspaceTemplates: [IMPLEMENTATION_CHECKLIST],
      callTemplates: [],
      checklists: [IMPLEMENTATION_CHECKLIST],
      outputSchema: { id: DEVELOPMENT_VERIFICATION_EVIDENCE_PRODUCT_SCHEMA },
      retryPolicy: { maxAttempts: 2, retryOn: ['evidence-rejected'], backoff: 'none' },
      recoveryPolicy: { resumeFromCheckpoint: true, reuseWorkIntent: true, reuseAcceptedOutput: true, onExhausted: 'pause' },
    },
    {
      id: 'development-outcome-verifier',
      workIntentKind: 'development.outcome-verification',
      workIntentSchema: { id: 'factory.work-intent.development-outcome-verification.v1' },
      taskKind: 'verification.outcome',
      executionSkill: 'saga-outcome-verifier',
      reviewSkill: null,
      protocolSkill: PROCESS_PROTOCOL_SKILL,
      semanticSkill: 'saga-outcome-verifier',
      artifactAcceptanceAuthority: 'kernel-gate',
      executionMode: 'tracker_only',
      allowedTools: COMMON_WRITE_TOOLS,
      trackerTemplate: IMPLEMENTATION_TRACKER,
      workspaceTemplates: [IMPLEMENTATION_CHECKLIST],
      callTemplates: [],
      checklists: [IMPLEMENTATION_CHECKLIST],
      outputSchema: { id: DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA },
      retryPolicy: { maxAttempts: 2, retryOn: ['evidence-rejected'], backoff: 'none' },
      recoveryPolicy: { resumeFromCheckpoint: true, reuseWorkIntent: true, reuseAcceptedOutput: true, onExhausted: 'pause' },
    },
  ],
};
