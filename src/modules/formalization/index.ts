/** Formalization module registration on the target Production Cell runtime. */

import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { GenericFlowExecutor } from '../../process-modules/application/generic-flow-executor.js';
import {
  registerWorkshopCheckProvider,
  registerWorkshopPostAcceptanceEffect,
} from '../../process-modules/application/workshop-capability-manifest.js';
import {
  createReviewVerdictCheckProvider,
} from '../../process-modules/application/review-verdict-check-provider.js';
import {
  createFormalizationProductionCellKernelHandlers,
  createFormalizationOutputResolver,
} from './application/formalization-production-cell-installation.js';
import { registerFormalizationCheckProviders } from './application/formalization-check-providers.js';
import { createFormalizationAcceptProductsEffect } from './application/formalization-accept-products-effect.js';
import { createFormalizationOutcomeDecisionsHook } from './application/outcome-decisions-hook.js';
import { createOutcomeAvailabilityCheckProvider } from './application/outcome-availability-check-provider.js';
import { readAcceptedSrsRevision } from './infrastructure/read-accepted-srs-revision.js';
import {
  readAcceptedOutcomeMapArtifact,
  readReviewOutcomeMap,
} from './infrastructure/read-accepted-outcome-map.js';
import { SqliteSealedProductMaterialRepository } from '../../infrastructure/workplace/sqlite-sealed-product-material-repository.js';
import { assertPersistedAcceptedCandidateAuthority } from '../../infrastructure/workplace/sqlite-accepted-candidate-authority.js';
import { serializeWorkplaceRef } from '../../process-modules/domain/workplace/workplace-ref.js';
import { formalizationProcessModule } from '../../process-modules/modules/formalization/formalization-process-module.js';
import {
  FORMALIZATION_REVISION_DISPATCH_HANDLER_ID,
  FORMALIZATION_REVISION_OWNER_NODE_ORDER,
  formalizationRevisionProcessModule,
} from '../../process-modules/modules/formalization/formalization-revision-process-module.js';
import { getSubmissionPolicyRegistry } from '../../process-modules/application/submission-registries.js';
import {
  createRevisionAcceptProductsEffect,
  createRevisionDispatchHandler,
  createRevisionFindingRecorderProvider,
  readRunRevisionRequest,
} from './application/formalization-revision-installation.js';
import {
  correctionLedgerAdapter,
  createFreezeCorrectionFindingRecorder,
} from './infrastructure/correction-ledger-adapter.js';
import {
  SqliteFormalizationBaselineRepository,
  SqliteFormalizationSolutionContractRepository,
} from './infrastructure/formalization-persistence.js';
import {
  ReferenceFormalizationSettlementPolicy,
  SqliteFormalizationArtifactGraph,
} from './infrastructure/sqlite-formalization-kernel.js';
import type {
  ModuleRegistries,
  ModuleSharedDeps,
} from '../module-registration.js';

export interface RegisterFormalizationOptions {}

export interface FormalizationRegistration {
  executor: GenericFlowExecutor;
  baselineRepository: SqliteFormalizationBaselineRepository;
  solutionContractRepository: SqliteFormalizationSolutionContractRepository;
}

export function registerFormalization(
  registries: ModuleRegistries,
  sharedDeps: ModuleSharedDeps,
  _options?: RegisterFormalizationOptions,
): FormalizationRegistration {
  const { db } = sharedDeps;
  const moduleRef =
    `${formalizationProcessModule.identity.name}@${formalizationProcessModule.identity.version}`;
  const revisionModuleRef =
    `${formalizationRevisionProcessModule.identity.name}@${formalizationRevisionProcessModule.identity.version}`;
  const baselineRepository = new SqliteFormalizationBaselineRepository(db);
  const solutionContractRepository =
    new SqliteFormalizationSolutionContractRepository(db);
  const graph = new SqliteFormalizationArtifactGraph(db);

  // Revision continuation: the parent run's accepted acceptance-cell head, for
  // suffixes that did not re-run acceptance (exact prefix authority).
  const parentAcceptedHeadFor = (processRunId: number): string | null => {
    const request = readRunRevisionRequest(db, processRunId);
    if (!request) return null;
    const parentRun = db.prepare(
      `SELECT process_run_id FROM factory_stage_runs
        WHERE lifecycle_run_id=? AND stage_id='solution-formalization'
        ORDER BY attempt DESC, id DESC LIMIT 1`,
    ).get(request.parentLifecycleRunId) as { process_run_id: number | null } | undefined;
    if (!parentRun?.process_run_id) return null;
    const head = db.prepare(
      `SELECT accepted_author_candidate_set_ref
         FROM factory_accepted_authority_head
        WHERE workplace_ref=?`,
    ).get(serializeWorkplaceRef({
      processRunId: parentRun.process_run_id,
      moduleRef,
      productionCellId: 'formalization-acceptance-contract',
      workKey: 'singleton',
    })) as { accepted_author_candidate_set_ref: string } | undefined;
    return head?.accepted_author_candidate_set_ref ?? null;
  };

  // One factory-wide quality registry. Formalization contributes providers by
  // opaque id; ProductionCellNodeExecutor never learns workshop vocabulary.
  const readArtifactContent = (artifactId: number) => readExactArtifactContent(db, artifactId);
  registerFormalizationCheckProviders({
    db,
    candidateSets: sharedDeps.candidateSetRepo,
    readArtifactContent,
  });
  // The composition-review hook: the reviewed subject's own sealed outcome
  // map (use-case / acceptance cells) or the exact accepted acceptance-cell
  // map (architecture cell).
  const outcomeDecisions = createFormalizationOutcomeDecisionsHook({
      readReviewMap: (candidateSetRef, workplace) => {
        if (workplace.moduleRef !== moduleRef && workplace.moduleRef !== revisionModuleRef) {
          throw new Error('FORMALIZATION_REVIEW_MODULE_FOREIGN');
        }
        return readReviewOutcomeMap(
          { db, candidateSets: sharedDeps.candidateSetRepo, readArtifactContent },
          { candidateSetRef, workplace },
        );
      },
      readAcceptedArchitectureMap: workplace => {
        if (workplace.moduleRef !== moduleRef && workplace.moduleRef !== revisionModuleRef) return null;
        const headAt = (runId: number, moduleRefCandidate: string): ReturnType<typeof readAcceptedOutcomeMapArtifact> | null => {
          const head = db.prepare(
            `SELECT accepted_author_candidate_set_ref FROM factory_accepted_authority_head
             WHERE workplace_ref=?`,
          ).get(serializeWorkplaceRef({
            processRunId: runId, moduleRef: moduleRefCandidate,
            productionCellId: 'formalization-acceptance-contract', workKey: 'singleton',
          })) as { accepted_author_candidate_set_ref: string } | undefined;
          if (!head) return null;
          const scope = {
            processRunId: runId, moduleRef: moduleRefCandidate,
            productionCellId: 'formalization-acceptance-contract', workKey: 'singleton',
          };
          return readAcceptedOutcomeMapArtifact(
            { db, candidateSets: sharedDeps.candidateSetRepo, readArtifactContent },
            { candidateSetRef: head.accepted_author_candidate_set_ref, processRunId: runId,
              moduleRef: moduleRefCandidate, productionCellId: scope.productionCellId },
          );
        };
        return headAt(workplace.processRunId, workplace.moduleRef)
          ?? (workplace.moduleRef !== moduleRef ? headAt(workplace.processRunId, moduleRef) : null)
          ?? (() => {
            const ref = parentAcceptedHeadFor(workplace.processRunId);
            if (!ref) return null;
            const candidate = sharedDeps.candidateSetRepo.read(ref);
            if (!candidate || candidate.workplaceRef.moduleRef !== moduleRef) return null;
            // Resolve the parent through the revision request, then verify the exact head.
            const request = readRunRevisionRequest(db, workplace.processRunId);
            if (!request) return null;
            const parent = db.prepare(
              `SELECT process_run_id FROM factory_stage_runs WHERE lifecycle_run_id=?
               AND stage_id='solution-formalization' ORDER BY attempt DESC,id DESC LIMIT 1`,
            ).get(request.parentLifecycleRunId) as { process_run_id: number } | undefined;
            return parent ? headAt(parent.process_run_id, moduleRef) : null;
          })();
      },
  });
  registerWorkshopCheckProvider(createOutcomeAvailabilityCheckProvider({
    candidateSets: sharedDeps.candidateSetRepo, outcomeDecisions,
  }));
  registerWorkshopCheckProvider(createReviewVerdictCheckProvider({
    db, candidateSets: sharedDeps.candidateSetRepo, outcomeDecisions,
  }));
  registerWorkshopPostAcceptanceEffect(
    createFormalizationAcceptProductsEffect(db, {
      assertPersisted: authority => assertPersistedAcceptedCandidateAuthority(db, authority),
      readSealedProduct: ref => new SqliteSealedProductMaterialRepository(db).readExact(ref),
    }),
  );

  registries.kernelHandlers.registerAll(
    createFormalizationProductionCellKernelHandlers({
      graph,
      baselineRepository,
      solutionContractRepository,
      settlementPolicy: new ReferenceFormalizationSettlementPolicy(),
      certificateRepository: sharedDeps.certificateRepo,
      readArtifactContent,
      readAcceptedSrsRevision: input => readAcceptedSrsRevision(sharedDeps, input),
      // The accepted map of the acceptance cell, resolved through its exact
      // accepted CandidateSet (readAcceptedSrsRevision precedent). The base
      // module AND the revision module's cells both land here.
      readAcceptedOutcomeMap: ({ candidateSetRef, processRunId }) => {
        let lastError: unknown;
        for (const candidateModuleRef of [moduleRef, revisionModuleRef]) {
          try {
            return readAcceptedOutcomeMapArtifact(
              { db, candidateSets: sharedDeps.candidateSetRepo, readArtifactContent },
              {
                candidateSetRef,
                processRunId,
                moduleRef: candidateModuleRef,
                productionCellId: 'formalization-acceptance-contract',
              },
            );
          } catch (error) {
            lastError = error;
          }
        }
        throw lastError;
      },
      readAcceptedOutcomeMapFromParent: ({ parentLifecycleRunId }) => {
        // Revision continuation: the suffix did not re-run the acceptance
        // cell, so the accepted map is the PARENT run's exact accepted map.
        const parentRun = db.prepare(
          `SELECT process_run_id FROM factory_stage_runs
            WHERE lifecycle_run_id=? AND stage_id='solution-formalization'
            ORDER BY attempt DESC, id DESC LIMIT 1`,
        ).get(parentLifecycleRunId) as { process_run_id: number | null } | undefined;
        if (!parentRun?.process_run_id) {
          throw new Error(`FORMALIZATION_REVISION_PARENT_STAGE_RUN_MISSING: ${parentLifecycleRunId}`);
        }
        const head = db.prepare(
          `SELECT accepted_author_candidate_set_ref
             FROM factory_accepted_authority_head
            WHERE workplace_ref=?`,
        ).get(serializeWorkplaceRef({
          processRunId: parentRun.process_run_id,
          moduleRef,
          productionCellId: 'formalization-acceptance-contract',
          workKey: 'singleton',
        })) as { accepted_author_candidate_set_ref: string } | undefined;
        if (!head) {
          throw new Error(`FORMALIZATION_REVISION_SUBJECT_MISSING: define-acceptance-contract`);
        }
        return readAcceptedOutcomeMapArtifact(
          { db, candidateSets: sharedDeps.candidateSetRepo, readArtifactContent },
          {
            candidateSetRef: head.accepted_author_candidate_set_ref,
            processRunId: parentRun.process_run_id,
            moduleRef,
            productionCellId: 'formalization-acceptance-contract',
          },
        );
      },
      // Ledger boundary at freeze (technical cards §7).
      recordFreezeCorrectionFinding: createFreezeCorrectionFindingRecorder({ db }),
    }),
  );
  // Revision module capabilities: dispatch kernel node, the review-boundary
  // finding recorder, and the accept effect that resolves owned findings.
  // Flow node id ↔ base cell production id, read from the INSTALLED base
  // module definition: the Workplace is keyed by the production id
  // (`formalization-acceptance-contract`) while the revision's owner order and
  // the Development findings name the flow node (`define-acceptance-contract`).
  const productionCellIdByNodeId = new Map(
    formalizationProcessModule.flow.nodes
      .filter((node): node is import('../../process-modules/domain/process-module.js').ProductionCellFlowNodeDefinition =>
        node.kind === 'production-cell')
      .map(node => [node.id, node.cellDefinition!.id]),
  );
  const nodeIdByProductionCellId = new Map(
    [...productionCellIdByNodeId].map(([nodeId, cellId]) => [cellId, nodeId]),
  );
  registries.kernelHandlers.register(
    FORMALIZATION_REVISION_DISPATCH_HANDLER_ID,
    createRevisionDispatchHandler({
      db,
      candidateSets: sharedDeps.candidateSetRepo,
      productionCellIdOf: nodeId => {
        const cellId = productionCellIdByNodeId.get(nodeId);
        if (!cellId) throw new Error(`FORMALIZATION_REVISION_OWNER_CELL_UNKNOWN: ${nodeId}`);
        return cellId;
      },
    }),
  );
  registerWorkshopCheckProvider(createRevisionFindingRecorderProvider({
    db,
    candidateSets: sharedDeps.candidateSetRepo,
    ledger: correctionLedgerAdapter(),
  }));
  registerWorkshopPostAcceptanceEffect(
    createRevisionAcceptProductsEffect(db, {
      assertPersisted: authority => assertPersistedAcceptedCandidateAuthority(db, authority),
      readSealedProduct: ref => new SqliteSealedProductMaterialRepository(db).readExact(ref),
    }, correctionLedgerAdapter(), {
      ownerNodeIdOf: productionCellId => nodeIdByProductionCellId.get(productionCellId) ?? null,
    }),
  );

  // Submission validation: the revision module's author nodes run the SAME
  // node contracts as the base module (same flow node ids, same validators),
  // so they inherit the base module's registered submission policies. Without
  // this, the first revised desk fails at worker_done with
  // SUBMISSION_VALIDATION_POLICY_MISSING (every LM-node must declare one).
  const submissionPolicies = getSubmissionPolicyRegistry();
  if (submissionPolicies) {
    for (const nodeId of FORMALIZATION_REVISION_OWNER_NODE_ORDER) {
      const policy = submissionPolicies.resolve(moduleRef, nodeId);
      if (policy) submissionPolicies.register(revisionModuleRef, nodeId, policy);
    }
  }

  const executor = new GenericFlowExecutor({
    moduleRef: formalizationProcessModule.identity,
    processRunRepo: sharedDeps.processRunRepo,
    nodeRunRepo: sharedDeps.nodeRunRepo,
    certificateRepo: sharedDeps.certificateRepo,
    transitionObligations: sharedDeps.transitionObligations,
    nodeExecutors: sharedDeps.nodeExecutors,
    resolveNodeProducts: sharedDeps.resolveNodeProducts,
    resolveOutput: createFormalizationOutputResolver(solutionContractRepository),
    adoptedNodeResults: sharedDeps.adoptedNodeResults,
    v2: sharedDeps.executorV2Options,
  });

  registries.moduleRegistry.register(formalizationProcessModule);
  registries.installationRegistry.register({
    definition: formalizationProcessModule,
    executor,
  } as Parameters<typeof registries.installationRegistry.register>[0]);

  // The REVISION module runs the same shared kernel handlers, gates and
  // settlement — only the flow entry (dispatch) and the trackers differ.
  const revisionExecutor = new GenericFlowExecutor({
    moduleRef: formalizationRevisionProcessModule.identity,
    processRunRepo: sharedDeps.processRunRepo,
    nodeRunRepo: sharedDeps.nodeRunRepo,
    certificateRepo: sharedDeps.certificateRepo,
    transitionObligations: sharedDeps.transitionObligations,
    nodeExecutors: sharedDeps.nodeExecutors,
    resolveNodeProducts: sharedDeps.resolveNodeProducts,
    resolveOutput: createFormalizationOutputResolver(solutionContractRepository),
    adoptedNodeResults: sharedDeps.adoptedNodeResults,
    v2: sharedDeps.executorV2Options,
  });
  registries.moduleRegistry.register(formalizationRevisionProcessModule);
  registries.installationRegistry.register({
    definition: formalizationRevisionProcessModule,
    executor: revisionExecutor,
  } as Parameters<typeof registries.installationRegistry.register>[0]);

  return { executor, baselineRepository, solutionContractRepository };
}

export function readExactArtifactContent(
  db: ModuleSharedDeps['db'],
  artifactId: number,
): string {
  const row = db.prepare(
    `SELECT a.path,a.content_hash,r.local_path
       FROM artifacts a
       JOIN project_repositories r ON r.id=a.project_repository_id
      WHERE a.id=?`,
  ).get(artifactId) as {
    path: string;
    content_hash: string | null;
    local_path: string;
  } | undefined;
  if (!row || !row.content_hash || !row.local_path) {
    throw new Error(`FORMALIZATION_ARTIFACT_CONTENT_UNAVAILABLE: ${artifactId}`);
  }
  const root = realpathSync(row.local_path);
  const filePath = realpathSync(resolve(root, row.path.split('#')[0]!));
  const within = relative(root, filePath);
  if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) {
    throw new Error(`FORMALIZATION_ARTIFACT_PATH_FOREIGN: ${artifactId}`);
  }
  const content = readFileSync(filePath, 'utf8');
  const actual = createHash('sha256').update(content, 'utf8').digest('hex');
  if (actual !== row.content_hash) {
    throw new Error(`FORMALIZATION_ARTIFACT_CONTENT_DRIFT: ${artifactId}`);
  }
  return content;
}
