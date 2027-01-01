/** Development module registration. */

import { GenericFlowExecutor } from '../../process-modules/application/generic-flow-executor.js';
import { registerWorkshopCheckProvider } from '../../process-modules/application/workshop-capability-manifest.js';
import { createReviewVerdictCheckProvider } from '../../process-modules/application/review-verdict-check-provider.js';
import { outcomeKeysOf } from '../../process-modules/application/outcome-map-contract.js';
import type { DevelopmentCase } from './domain/development-schemas.js';
import { SqliteDevelopmentOutputRepository } from './infrastructure/development-persistence.js';
import { SqliteDevelopmentModuleStore } from './infrastructure/sqlite-development-settlement-state.js';
import { readDevelopmentCaseSrsContent } from './application/development-srs-artifact-content.js';
import { readAcceptedCoverage } from './application/development-accepted-coverage.js';
import { createDevelopmentJourneyCheckProvider } from './application/development-journey-check-provider.js';
import * as correctionLedger from '../../app/correction-ledger.js';
import {
  createDevelopmentOutcomeEvidenceCheckProvider,
} from './application/development-check-providers.js';
import { SqliteManagedProductionLedger } from '../../process-modules/persistence/sqlite-managed-production-ledger.js';
import { createGitPort, createMachinePort } from '../../infrastructure/process-modules/git-machine-ports.js';
import {
  ReferenceDevelopmentSettlementPolicy,
  ReferenceDevelopmentTaskGraphPolicy,
} from './domain/development-settlement-policy.js';
import {
  createDevelopmentKernelHandlers,
  createDevelopmentOutputResolver,
} from './application/development-production-cell-installation.js';
import {
  createDevelopmentTaskGraphCheckProvider,
  createScenarioMapCheckProvider,
  createDevelopmentImplementationScopeCheckProvider,
  createDevelopmentVerificationCheckProvider,
  DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_DIGEST,
  DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_ID,
  DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_VERSION,
} from './application/development-check-providers.js';
import { developmentProcessModule } from '../../process-modules/modules/development/development-process-module.js';
import {
  DEVELOPMENT_CONTINUATION_PROCESS_MODULE_REF,
  developmentContinuationProcessModule,
} from '../../process-modules/modules/development/development-continuation-process-module.js';
import { createDevelopmentContinuationTaskGraphHandler } from './infrastructure/development-continuation-installation.js';
import {
  DEVELOPMENT_VERIFICATION_CONTINUATION_PROCESS_MODULE_REF,
  developmentVerificationContinuationProcessModule,
} from '../../process-modules/modules/development/development-verification-continuation-process-module.js';
import { createDevelopmentVerificationAdoptionHandler } from './infrastructure/sqlite-development-verification-adoption.js';
import { installAccessibleCounterCheckProviders } from '../../infrastructure/verification/accessible-counter-check-providers.js';
import {
  createLocalRunnabilityCheckProvider,
  ensureLocalRunnabilityProviderTrust,
} from '../../infrastructure/verification/local-runnability-check-provider.js';
import {
  createDevelopmentKernelHandlers as createVersionedDevelopmentKernelHandlers,
  createDevelopmentOutputResolver as createVersionedDevelopmentOutputResolver,
} from './application/development-installation.js';
import { DEVELOPMENT_KERNEL_HANDLER_IDS } from './domain/development-kernel-ports.js';
import type { DevelopmentModuleInstallationDependencies } from './domain/development-kernel-ports.js';
import type {
  ModuleRegistries,
  ModuleSharedDeps,
} from '../module-registration.js';

export interface DevelopmentCompositionDependencies {
  store?: DevelopmentModuleInstallationDependencies['graph']
    & DevelopmentModuleInstallationDependencies['taskGraph']
    & DevelopmentModuleInstallationDependencies['settlementState'];
  taskGraph?: DevelopmentModuleInstallationDependencies['taskGraph'];
  settlementState?: DevelopmentModuleInstallationDependencies['settlementState'];
  taskGraphPolicy?: DevelopmentModuleInstallationDependencies['taskGraphPolicy'];
  settlementPolicy?: DevelopmentModuleInstallationDependencies['settlementPolicy'];
  outputRepository?: DevelopmentModuleInstallationDependencies['outputRepository'];
  /**
   * Override the verification check provider. The default provider always
   * returns 'unknown' for LM-authored assessments (by design — an LM
   * "passed" cannot become Factory acceptance without an independent
   * candidate-check receipt). Tests that use scripted workers may inject
   * a factory that builds a provider trusting the assessment contract when
   * the product is well-formed, bypassing the independent-receipt requirement.
   */
  verificationCheckProviderFactory?: (deps: {
    db: ModuleSharedDeps['db'];
    candidateSets: ModuleSharedDeps['candidateSetRepo'];
  }) => ReturnType<typeof createDevelopmentVerificationCheckProvider>;
}
export type RegisterDevelopmentOptions = DevelopmentCompositionDependencies;

export interface DevelopmentRegistration {
  executor: GenericFlowExecutor;
  graph: NonNullable<RegisterDevelopmentOptions['store']>;
  outputRepository: NonNullable<RegisterDevelopmentOptions['outputRepository']>;
}

export function registerDevelopment(
  registries: ModuleRegistries,
  sharedDeps: ModuleSharedDeps,
  options: RegisterDevelopmentOptions = {},
): DevelopmentRegistration {
  const { db, certificateRepo, managedNodeSubmissions, processProductRepo } = sharedDeps;

  const ledger = new SqliteManagedProductionLedger(db);
  const git = createGitPort();
  const machine = createMachinePort();
  const graph = options.store
    ?? new SqliteDevelopmentModuleStore(db, processProductRepo, git, machine);
  const taskGraphPolicy = options.taskGraphPolicy
    ?? new ReferenceDevelopmentTaskGraphPolicy();
  const outputRepository = options.outputRepository
    ?? new SqliteDevelopmentOutputRepository(db, [
      developmentProcessModule.identity,
      developmentContinuationProcessModule.identity,
      developmentVerificationContinuationProcessModule.identity,
    ]);
  // Correction chain (§7.3) and cross-workshop findings (§7.1): the module
  // sees only ports; the ledger (src/app/correction-ledger.ts) owns the
  // durable budget, and finding targets are validated against the order's own
  // lifecycle definition with the ACTUAL node sets of the installed modules.
  const formalizationNodeIds = (): ReadonlySet<string> => {
    const module = registries.moduleRegistry.list()
      .find(candidate => candidate.identity.name === 'solution-formalization');
    return new Set(module ? module.flow.nodes.map(node => node.id) : []);
  };
  const correctionChain: NonNullable<DevelopmentModuleInstallationDependencies['correctionChain']> = {
    resolveOrder(processRunId) {
      const stage = db.prepare(
        'SELECT lifecycle_run_id FROM factory_stage_runs WHERE process_run_id=? LIMIT 1',
      ).get(processRunId) as { lifecycle_run_id: number } | undefined;
      if (!stage) return null;
      // The lineage table is written by the FIRST continuation; until then the
      // order's own root run is known from factory_orders alone (the same
      // resolution as the engine's status view and correction hand-off).
      const orderRef = db.prepare(
        `SELECT COALESCE(
           (SELECT chain.order_ref FROM factory_order_runs chain WHERE chain.lifecycle_run_id=?),
           (SELECT root.order_ref FROM factory_orders root WHERE root.lifecycle_run_id=?)) AS order_ref`,
      ).get(stage.lifecycle_run_id, stage.lifecycle_run_id) as { order_ref: string | null } | undefined;
      if (!orderRef?.order_ref) return null;
      const root = db.prepare(
        'SELECT lifecycle_run_id FROM factory_order_runs WHERE order_ref=? AND ordinal=0',
      ).get(orderRef.order_ref) as { lifecycle_run_id: number } | undefined;
      return {
        orderRef: orderRef.order_ref,
        // factory_orders.lifecycle_run_id never changes: it names the root run.
        rootLifecycleRunId: root?.lifecycle_run_id ?? stage.lifecycle_run_id,
        lifecycleRunId: stage.lifecycle_run_id,
      };
    },
    ensureChain: (orderRef, rootLifecycleRunId) =>
      correctionLedger.ensureCorrectionChain(db, { orderRef, rootLifecycleRunId }),
    recordPass: (chainId, passNumber, lifecycleRunId) =>
      correctionLedger.recordSubstantivePass(db, { chainId, passNumber, kind: 'planning', lifecycleRunId }),
    currentPass: chainId => correctionLedger.currentCorrectionPass(db, chainId),
  };
  const recordCrossWorkshopFinding = { record: (input: import('./domain/development-kernel-ports.js').DevelopmentCorrectionFindingInput): void => {
    const order = correctionChain.resolveOrder(input.processRunId);
    if (!order) throw new Error('DEVELOPMENT_FINDING_ORDER_UNRESOLVED');
    const stage = db.prepare(
      'SELECT lifecycle_run_id FROM factory_stage_runs WHERE process_run_id=? LIMIT 1',
    ).get(input.processRunId) as { lifecycle_run_id: number } | undefined;
    const nodes = formalizationNodeIds();
    correctionLedger.recordCorrectionFinding(db, {
      orderRef: order.orderRef,
      lifecycleRunId: order.lifecycleRunId,
      processRunId: stage?.lifecycle_run_id === order.lifecycleRunId ? input.processRunId : null,
      origin: input.origin,
      sourceRef: input.sourceRef,
      subject: {
        subjectRef: input.subjectRef,
        ...(input.candidateSetRef ? { candidateSetRef: input.candidateSetRef } : {}),
        ...(input.gateDecisionKey ? { gateDecisionKey: input.gateDecisionKey } : {}),
      },
      outcomeKey: input.outcomeKey ?? null,
      expected: input.expected,
      observed: input.observed,
      firstUnsupportedLink: input.firstUnsupportedLink ?? null,
      owner: { stageId: input.ownerStageId, nodeId: input.ownerNodeId },
      requestedChange: input.requestedChange,
    }, { knownNodes: owner => owner.stageId !== 'solution-formalization' || nodes.has(owner.nodeId) });
  } };
  const deps: DevelopmentModuleInstallationDependencies = {
    candidateSets: sharedDeps.candidateSetRepo,
    readAcceptedCoverage: c => readAcceptedCoverage(db, c),
    readSrsContent: srs => readDevelopmentCaseSrsContent(db, srs),
    plannerSubmissions: managedNodeSubmissions,
    ledger,
    graph,
    taskGraph: options.taskGraph ?? graph,
    settlementState: options.settlementState ?? graph,
    taskGraphPolicy,
    settlementPolicy: options.settlementPolicy
      ?? new ReferenceDevelopmentSettlementPolicy(taskGraphPolicy),
    outputRepository,
    certificateRepository: certificateRepo,
    correctionChain,
    recordCrossWorkshopFinding,
  };

  registerWorkshopCheckProvider(createDevelopmentTaskGraphCheckProvider({
    db,
    candidateSets: sharedDeps.candidateSetRepo,
    taskGraphPolicy,
  }));
  registerWorkshopCheckProvider(createScenarioMapCheckProvider({ db, candidateSets: sharedDeps.candidateSetRepo }));
  registerWorkshopCheckProvider(createDevelopmentImplementationScopeCheckProvider({
    db,
    candidateSets: sharedDeps.candidateSetRepo,
    git,
  }));
  // ADR-053 Phase 1: payload contracts are installed from the single workshop
  // capability manifest by the orchestrator composition root, not per-module.
  registerWorkshopCheckProvider(options.verificationCheckProviderFactory
    ? options.verificationCheckProviderFactory({
      db,
      candidateSets: sharedDeps.candidateSetRepo,
    })
    : createDevelopmentVerificationCheckProvider({
      db,
      candidateSets: sharedDeps.candidateSetRepo,
    }));
  const verificationTrust = db.prepare(
    `SELECT id,version,trust_basis,category,determinism,status
       FROM trusted_providers WHERE project_id IS NULL AND name=?`,
  ).all(DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_ID) as Array<{
    id: number; version: string | null; trust_basis: string;
    category: string; determinism: string; status: string;
  }>;
  const expectedVerificationTrust = `built-in:${DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_DIGEST}`;
  if (verificationTrust.length === 0) {
    db.prepare(
      `INSERT INTO trusted_providers
        (project_id,name,version,category,trust_basis,determinism,scope,status)
       VALUES (NULL,?,?,'deterministic_evidence',?,'full','verification-lineage','active')`,
    ).run(
      DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_ID,
      DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_VERSION,
      expectedVerificationTrust,
    );
  } else if (verificationTrust.length !== 1
      || verificationTrust[0]!.version !== DEVELOPMENT_VERIFICATION_CHECK_PROVIDER_VERSION
      || verificationTrust[0]!.trust_basis !== expectedVerificationTrust
      || verificationTrust[0]!.category !== 'deterministic_evidence'
      || verificationTrust[0]!.determinism !== 'full'
      || verificationTrust[0]!.status !== 'active') {
    throw new Error('DEVELOPMENT_VERIFICATION_PROVIDER_TRUST_DRIFT');
  }
  registerWorkshopCheckProvider(createReviewVerdictCheckProvider({
    db,
    candidateSets: sharedDeps.candidateSetRepo,
    // Composition review hook: resolve the accepted outcome keys of the
    // reviewed subject from ITS DevelopmentCase solution contract. Consulted
    // only when a check plan sets requireOutcomeDecisions (planning review).
    outcomeDecisions: {
      expectedOutcomeKeys: ({ workplaceRef }) => {
        try {
          // workplaceRef arrives serialized: workplace/<processRunId>/...
          const processRunId = Number(workplaceRef.split('/')[1]);
          if (!Number.isSafeInteger(processRunId) || processRunId < 1) return null;
          const run = db.prepare(
            'SELECT input_snapshot FROM factory_process_runs WHERE id=?',
          ).get(processRunId) as { input_snapshot: string } | undefined;
          if (!run) return null;
          const developmentCase = JSON.parse(run.input_snapshot) as DevelopmentCase;
          if (developmentCase?.schemaVersion !== 'factory.development-case.v1') return null;
          const coverage = readAcceptedCoverage(db, developmentCase);
          if (!coverage.outcomeMap) return undefined; // older Formalization contract: nothing to demand
          return outcomeKeysOf(coverage.outcomeMap);
        } catch {
          return null;
        }
      },
    },
  }));
  ensureLocalRunnabilityProviderTrust(db);
  registerWorkshopCheckProvider(createLocalRunnabilityCheckProvider({
    db,
    candidateSets: sharedDeps.candidateSetRepo,
  }));
  registerWorkshopCheckProvider(createDevelopmentJourneyCheckProvider({
    db,
    candidateSets: sharedDeps.candidateSetRepo,
  }));
  registerWorkshopCheckProvider(createDevelopmentOutcomeEvidenceCheckProvider({
    db,
    candidateSets: sharedDeps.candidateSetRepo,
  }));
  for (const provider of installAccessibleCounterCheckProviders(
    db,
    sharedDeps.candidateSetRepo,
  )) registerWorkshopCheckProvider(provider);
  registries.kernelHandlers.registerAll(createDevelopmentKernelHandlers(deps));
  const continuationHandlers = createVersionedDevelopmentKernelHandlers(
    deps,
    DEVELOPMENT_CONTINUATION_PROCESS_MODULE_REF,
  );
  const continuationFreeze = continuationHandlers[
    DEVELOPMENT_KERNEL_HANDLER_IDS.freezeIntegratedCandidate
  ];
  const continuationSettle = continuationHandlers[
    DEVELOPMENT_KERNEL_HANDLER_IDS.settle
  ];
  if (!continuationFreeze || !continuationSettle) {
    throw new Error('DEVELOPMENT_CONTINUATION_HANDLERS_INCOMPLETE');
  }
  registries.kernelHandlers.register(
    DEVELOPMENT_KERNEL_HANDLER_IDS.resolveContinuationTaskGraph,
    createDevelopmentContinuationTaskGraphHandler(db, deps),
  );
  const verificationContinuationHandlers = createVersionedDevelopmentKernelHandlers(
    deps,
    DEVELOPMENT_VERIFICATION_CONTINUATION_PROCESS_MODULE_REF,
  );
  const verificationContinuationSettle = verificationContinuationHandlers[
    DEVELOPMENT_KERNEL_HANDLER_IDS.settle
  ];
  if (!verificationContinuationSettle) {
    throw new Error('DEVELOPMENT_VERIFICATION_CONTINUATION_HANDLERS_INCOMPLETE');
  }
  registries.kernelHandlers.register(
    DEVELOPMENT_KERNEL_HANDLER_IDS.adoptVerificationBaseline,
    createDevelopmentVerificationAdoptionHandler(db, deps),
  );
  registries.kernelHandlers.register(
    DEVELOPMENT_KERNEL_HANDLER_IDS.settleVerificationContinuation,
    verificationContinuationSettle,
  );
  registries.kernelHandlers.register(
    DEVELOPMENT_KERNEL_HANDLER_IDS.freezeContinuationCandidate,
    continuationFreeze,
  );
  registries.kernelHandlers.register(
    DEVELOPMENT_KERNEL_HANDLER_IDS.settleContinuation,
    continuationSettle,
  );

  const executor = new GenericFlowExecutor({
    moduleRef: developmentProcessModule.identity,
    processRunRepo: sharedDeps.processRunRepo,
    nodeRunRepo: sharedDeps.nodeRunRepo,
    certificateRepo: sharedDeps.certificateRepo,
    transitionObligations: sharedDeps.transitionObligations,
    nodeExecutors: sharedDeps.nodeExecutors,
    resolveNodeProducts: sharedDeps.resolveNodeProducts,
    resolveOutput: createDevelopmentOutputResolver(outputRepository),
    adoptedNodeResults: sharedDeps.adoptedNodeResults,
    v2: sharedDeps.executorV2Options,
  });

  registries.moduleRegistry.register(developmentProcessModule);
  registries.installationRegistry.register({
    definition: developmentProcessModule,
    executor,
  } as Parameters<typeof registries.installationRegistry.register>[0]);

  const verificationContinuationExecutor = new GenericFlowExecutor({
    moduleRef: developmentVerificationContinuationProcessModule.identity,
    processRunRepo: sharedDeps.processRunRepo,
    nodeRunRepo: sharedDeps.nodeRunRepo,
    certificateRepo: sharedDeps.certificateRepo,
    transitionObligations: sharedDeps.transitionObligations,
    nodeExecutors: sharedDeps.nodeExecutors,
    resolveNodeProducts: sharedDeps.resolveNodeProducts,
    resolveOutput: createVersionedDevelopmentOutputResolver(
      outputRepository,
      DEVELOPMENT_VERIFICATION_CONTINUATION_PROCESS_MODULE_REF,
    ),
    adoptedNodeResults: sharedDeps.adoptedNodeResults,
    v2: sharedDeps.executorV2Options,
  });
  registries.moduleRegistry.register(developmentVerificationContinuationProcessModule);
  registries.installationRegistry.register({
    definition: developmentVerificationContinuationProcessModule,
    executor: verificationContinuationExecutor,
  } as Parameters<typeof registries.installationRegistry.register>[0]);

  const continuationExecutor = new GenericFlowExecutor({
    moduleRef: developmentContinuationProcessModule.identity,
    processRunRepo: sharedDeps.processRunRepo,
    nodeRunRepo: sharedDeps.nodeRunRepo,
    certificateRepo: sharedDeps.certificateRepo,
    transitionObligations: sharedDeps.transitionObligations,
    nodeExecutors: sharedDeps.nodeExecutors,
    resolveNodeProducts: sharedDeps.resolveNodeProducts,
    resolveOutput: createVersionedDevelopmentOutputResolver(
      outputRepository,
      DEVELOPMENT_CONTINUATION_PROCESS_MODULE_REF,
    ),
    adoptedNodeResults: sharedDeps.adoptedNodeResults,
    v2: sharedDeps.executorV2Options,
  });
  registries.moduleRegistry.register(developmentContinuationProcessModule);
  registries.installationRegistry.register({
    definition: developmentContinuationProcessModule,
    executor: continuationExecutor,
  } as Parameters<typeof registries.installationRegistry.register>[0]);

  return { executor, graph, outputRepository };
}
