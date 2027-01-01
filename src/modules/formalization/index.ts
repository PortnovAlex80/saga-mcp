/** Formalization module registration on the target Production Cell runtime. */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { readAcceptedSrsRevision } from './infrastructure/read-accepted-srs-revision.js';
import {
  readAcceptedOutcomeMapArtifact,
  readCandidateSetOutcomeMaps,
} from './infrastructure/read-accepted-outcome-map.js';
import { SqliteSealedProductMaterialRepository } from '../../infrastructure/workplace/sqlite-sealed-product-material-repository.js';
import { assertPersistedAcceptedCandidateAuthority } from '../../infrastructure/workplace/sqlite-accepted-candidate-authority.js';
import { serializeWorkplaceRef } from '../../process-modules/domain/workplace/workplace-ref.js';
import { formalizationProcessModule } from '../../process-modules/modules/formalization/formalization-process-module.js';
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
  const baselineRepository = new SqliteFormalizationBaselineRepository(db);
  const solutionContractRepository =
    new SqliteFormalizationSolutionContractRepository(db);
  const graph = new SqliteFormalizationArtifactGraph(db);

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
  // map (architecture cell). Fail-closed: an unavailable map is `error`, and
  // the SAME subject is re-checked without regenerating the product.
  registerWorkshopCheckProvider(createReviewVerdictCheckProvider({
    db,
    candidateSets: sharedDeps.candidateSetRepo,
    outcomeDecisions: createFormalizationOutcomeDecisionsHook({
      readCandidateSetOutcomeMaps: candidateSetRef => readCandidateSetOutcomeMaps(
        { db, candidateSets: sharedDeps.candidateSetRepo, readArtifactContent },
        { candidateSetRef },
      ),
      findAcceptedAuthorCandidateSetRef: ({ processRunId, moduleRef: ref }) => {
        const head = db.prepare(
          `SELECT accepted_author_candidate_set_ref
             FROM factory_accepted_authority_head
            WHERE workplace_ref=?`,
        ).get(serializeWorkplaceRef({
          processRunId,
          moduleRef: ref,
          productionCellId: 'formalization-acceptance-contract',
          workKey: 'singleton',
        })) as { accepted_author_candidate_set_ref: string } | undefined;
        return head?.accepted_author_candidate_set_ref ?? null;
      },
    }),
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
      // accepted CandidateSet (readAcceptedSrsRevision precedent).
      readAcceptedOutcomeMap: ({ candidateSetRef, processRunId }) =>
        readAcceptedOutcomeMapArtifact(
          { db, candidateSets: sharedDeps.candidateSetRepo, readArtifactContent },
          {
            candidateSetRef,
            processRunId,
            moduleRef,
            productionCellId: 'formalization-acceptance-contract',
          },
        ),
    }),
  );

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

  return { executor, baselineRepository, solutionContractRepository };
}

function readExactArtifactContent(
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
  const filePath = join(row.local_path, row.path.split('#')[0]!);
  const content = readFileSync(filePath, 'utf8');
  const actual = createHash('sha256').update(content, 'utf8').digest('hex');
  if (actual !== row.content_hash) {
    throw new Error(`FORMALIZATION_ARTIFACT_CONTENT_DRIFT: ${artifactId}`);
  }
  return content;
}
