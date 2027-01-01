/**
 * Development package manifest — mirrors the Wave 8 formalization / Wave 9
 * discovery manifest pattern for the Solution Development Process Module.
 *
 * This is the CENTRAL manifest for the Solution Development Process Module
 * package. It wraps the existing pure {@link developmentProcessModule}
 * definition and declares the pinned resources, handlers and contracts the
 * module depends on, so the content-addressed installer (Wave 2) can persist
 * + content-hash it verbatim and the workspace materializer (W5-A1
 * buildWorkspaceProjection) can resolve every resource through the pinned
 * installation instead of a global workspace-root lookup.
 *
 * Purity (plan §3.5): the manifest is PURE DATA — no functions, no factories,
 * no class instances. Every field is canonically serializable so the Wave 2
 * content-addressed installer can persist + content-hash it verbatim. The
 * manifest is validated by `validateProcessModuleManifest` at module load; a
 * structural regression throws synchronously and fails the build.
 *
 * Resource ownership (W13-A2-complete): development-owned resources
 * (process-module-stage-tracker, task-graph-planner-checklist,
 * task-graph-submit-call-template, saga-planner + saga-worker skills) live
 * under `src/process-modules/modules/development/package/resources/`. Shared
 * PLATFORM skills (saga-process-module-worker-protocol, saga-planning-reviewer,
 * saga-verifier) stay as single canonical copies under the repo-root `skills/`
 * dir — they are referenced by multiple modules / are platform-level concerns,
 * so duplicating them into each package would violate single-ownership. The
 * manifest pins them by repo-root-relative path; cross-package / cross-root
 * references are valid (the manifest validator checks only that `path` is a
 * non-empty string; the workspace materializer resolves each from the pinned
 * `storeLocation` after the installer content-addresses the package-owned
 * subset).
 *
 * Digests: resource entries keep the documented `PENDING_DIGEST` sentinel
 * (`'pending@wave-2'`) — the content-addressed package store (Wave 2) stamps
 * each with `sha256Hex` of the resource's real bytes at install time. Handler
 * refs are content-addressed at module load (ADR-066 item 3 / plan item 15):
 * each `digest` is the real sha256 of the compiled handler installation
 * module, so editing handler code changes the manifest identity and a run
 * can prove which handler bytes it executed.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  ProcessModuleManifest,
  ResourceIndexEntry,
  HandlerRef,
} from '../../../domain/spi/module-manifest.js';
import {
  PENDING_DIGEST,
  validateProcessModuleManifest,
} from '../../../domain/spi/module-manifest.js';
import type { ContractRef } from '../../../domain/spi/contract-ref.js';
import { CONTRACT_REF_PENDING_DIGEST } from '../../../domain/spi/contract-ref.js';
import { developmentProcessModule } from '../development-process-module.js';
import { DEVELOPMENT_AGENT_ASSISTANCE } from './assistance.js';
import { DEVELOPMENT_KERNEL_HANDLER_IDS } from '../../../../modules/development/domain/development-kernel-ports.js';
import {
  DEVELOPMENT_CASE_SCHEMA,
  VERIFIED_INTEGRATION_BUNDLE_SCHEMA,
} from '../../../../modules/development/domain/development-schemas.js';

// ---------------------------------------------------------------------------
// Manifest format + runtime identity.
// ---------------------------------------------------------------------------

/**
 * Format version of this manifest envelope. Version `1` requires a complete
 * ProcessModuleDefinition with explicit `resourceIndex` and `handlerRefs`.
 */
export const DEVELOPMENT_MANIFEST_FORMAT_VERSION = '1';

/**
 * Runtime API compatibility range this package requires. Development was
 * migrated against the saga 3.x process-module SPI; the package is valid for
 * any 3.x runtime.
 */
export const DEVELOPMENT_RUNTIME_COMPATIBILITY_RANGE = '^3.0.0';

/**
 * Canonical `name@version` identity for the development module. Re-exported so
 * manifest consumers have the module key on the same surface.
 */
export const DEVELOPMENT_MODULE_KEY = `${developmentProcessModule.identity.name}@${developmentProcessModule.identity.version}`;

// ---------------------------------------------------------------------------
// Resource index.
//
// Every skill, template, call-template and checklist the development execution
// profiles (planning) reference is declared here. Paths are module-RELATIVE
// POSIX paths rooted at the repository root — the Wave 2 installer resolves
// each under the package root and rejects absolute / traversal paths.
// `logicalId` is the stable, module-namespaced identifier the runtime pins
// against so it never falls back to global resource lookup.
// ---------------------------------------------------------------------------

/**
 * Repository-root-relative POSIX paths to the resources development pins.
 * Development-owned resources live under
 * `src/process-modules/modules/development/package/resources/` (W13-A2-complete
 * global root). Shared platform skills (saga-process-module-worker-protocol,
 * saga-planning-reviewer, saga-verifier) stay at the repo-root `skills/` dir.
 */
const DEVELOPMENT_PACKAGE_RESOURCE_ROOT =
  'src/process-modules/modules/development/package/resources';
const RESOURCE_PATHS = {
  architectureBaseSrs: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/architecture-base-srs-template.md`,
  amendmentCall: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/architecture-amendment-submit-call-template.json`,
  amendmentAuthor: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/skills/saga-development-architecture-author/SKILL.md`,
  amendmentReviewer: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/skills/saga-development-architecture-reviewer/SKILL.md`,
  scenarioCall: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/scenario-map-submit-call-template.json`,
  planningReviewContext: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/planning-review-context-template.json`,
  scenarioAnalystSkill: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/skills/saga-scenario-analyst/SKILL.md`,
  scenarioTracker: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/scenario-analysis-tracker.md`,
  planningReviewTracker: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/planning-review-tracker.md`,
  // Execution-profile skills (development-owned, migrated into the package).
  plannerExecutionSkill: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/skills/saga-planner/SKILL.md`,
  workerExecutionSkill: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/skills/saga-worker/SKILL.md`,
  implementationReviewerSkill: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/skills/saga-development-code-reviewer/SKILL.md`,
  readinessCertifierSkill: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/skills/saga-readiness-certifier/SKILL.md`,
  outcomeVerifierSkill: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/skills/saga-outcome-verifier/SKILL.md`,
  // Planning reviewer skill — reviews the planner's task graph proposal.
  // Owned by the development package (mirrors formalization's reviewer skills).
  planningReviewerSkill: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/skills/saga-planning-reviewer/SKILL.md`,
  // Shared protocol skill pinned by every development execution profile.
  // PLATFORM resource: stays at the repo-root skills/ dir (shared by all
  // process modules); not duplicated into the package.
  processProtocolSkill: 'skills/saga-process-module-worker-protocol/SKILL.md',
  // Reviewer skills: saga-verifier is a real platform skill (exists at
  // skills/saga-verifier/SKILL.md) — pinned by path.
  verifierReviewerSkill: 'skills/saga-verifier/SKILL.md',
  // Call template materialized by the planning LM node.
  taskGraphSubmitCallTemplate: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/task-graph-submit-call-template.json`,
  // Per-node checklist + stage tracker pinned by the planning execution profile.
  taskGraphPlannerChecklist: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/task-graph-planner-checklist.md`,
  stageTracker: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/process-module-stage-tracker.md`,
  implementationTracker: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/implementation-task-tracker.md`,
  implementationChecklist: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/implementation-worker-checklist.md`,
  readinessChecklist: `${DEVELOPMENT_PACKAGE_RESOURCE_ROOT}/readiness-certification-checklist.md`,
} as const;

/**
 * The full resource index for the development package. Pinned by `logicalId`
 * (module-namespaced, unique within this manifest) so the runtime resolves
 * every resource through the package and never through global lookup.
 */
export const DEVELOPMENT_RESOURCE_INDEX: readonly ResourceIndexEntry[] = [
  { logicalId: 'development.template.architecture-base-srs', path: RESOURCE_PATHS.architectureBaseSrs, kind: 'template', digest: PENDING_DIGEST },
  { logicalId: 'development.template.architecture-amendment', path: RESOURCE_PATHS.amendmentCall, kind: 'mcp-call-template', digest: PENDING_DIGEST },
  { logicalId: 'development.skill.architecture-author', path: RESOURCE_PATHS.amendmentAuthor, kind: 'skill', digest: PENDING_DIGEST },
  { logicalId: 'development.skill.architecture-reviewer', path: RESOURCE_PATHS.amendmentReviewer, kind: 'reviewer-skill', digest: PENDING_DIGEST },
  { logicalId: 'development.template.scenario-map-call', path: RESOURCE_PATHS.scenarioCall, kind: 'mcp-call-template', digest: PENDING_DIGEST },
  { logicalId: 'development.template.planning-review-context', path: RESOURCE_PATHS.planningReviewContext, kind: 'template', digest: PENDING_DIGEST },
  { logicalId: 'development.skill.scenario-analyst', path: RESOURCE_PATHS.scenarioAnalystSkill, kind: 'skill', digest: PENDING_DIGEST },
  { logicalId: 'development.tracker.scenario-analysis', path: RESOURCE_PATHS.scenarioTracker, kind: 'template', digest: PENDING_DIGEST },
  { logicalId: 'development.tracker.planning-review', path: RESOURCE_PATHS.planningReviewTracker, kind: 'template', digest: PENDING_DIGEST },
  // --- Execution skills (drive the LM nodes) -----------------------------
  {
    logicalId: 'development.skill.planner-execution',
    path: RESOURCE_PATHS.plannerExecutionSkill,
    kind: 'skill',
    digest: PENDING_DIGEST,
  },
  {
    logicalId: 'development.skill.worker-execution',
    path: RESOURCE_PATHS.workerExecutionSkill,
    kind: 'skill',
    digest: PENDING_DIGEST,
  },
  {
    logicalId: 'development.skill.implementation-reviewer',
    path: RESOURCE_PATHS.implementationReviewerSkill,
    kind: 'reviewer-skill',
    digest: PENDING_DIGEST,
  },
  {
    logicalId: 'development.skill.readiness-certifier',
    path: RESOURCE_PATHS.readinessCertifierSkill,
    kind: 'skill',
    digest: PENDING_DIGEST,
  },
  {
    logicalId: 'development.skill.outcome-verifier',
    path: RESOURCE_PATHS.outcomeVerifierSkill,
    kind: 'skill',
    digest: PENDING_DIGEST,
  },
  // --- Shared protocol skill ---------------------------------------------
  {
    logicalId: 'development.skill.process-protocol',
    path: RESOURCE_PATHS.processProtocolSkill,
    kind: 'instruction',
    digest: PENDING_DIGEST,
  },
  // --- Reviewer skills (PLATFORM — pinned by path, not duplicated) -------
  {
    logicalId: 'development.skill.planning-reviewer',
    path: RESOURCE_PATHS.planningReviewerSkill,
    kind: 'reviewer-skill',
    digest: PENDING_DIGEST,
  },
  {
    logicalId: 'development.skill.verifier',
    path: RESOURCE_PATHS.verifierReviewerSkill,
    kind: 'reviewer-skill',
    digest: PENDING_DIGEST,
  },
  // --- Call templates (materialized MCP calls) ---------------------------
  {
    logicalId: 'development.template.task-graph-submit-call',
    path: RESOURCE_PATHS.taskGraphSubmitCallTemplate,
    kind: 'mcp-call-template',
    digest: PENDING_DIGEST,
  },
  // --- Checklists + stage tracker ----------------------------------------
  {
    logicalId: 'development.checklist.task-graph-planner',
    path: RESOURCE_PATHS.taskGraphPlannerChecklist,
    kind: 'checklist',
    digest: PENDING_DIGEST,
  },
  {
    logicalId: 'development.tracker.stage',
    path: RESOURCE_PATHS.stageTracker,
    kind: 'template',
    digest: PENDING_DIGEST,
  },
  {
    logicalId: 'development.tracker.implementation',
    path: RESOURCE_PATHS.implementationTracker,
    kind: 'template',
    digest: PENDING_DIGEST,
  },
  {
    logicalId: 'development.checklist.implementation',
    path: RESOURCE_PATHS.implementationChecklist,
    kind: 'checklist',
    digest: PENDING_DIGEST,
  },
  {
    logicalId: 'development.checklist.readiness-certification',
    path: RESOURCE_PATHS.readinessChecklist,
    kind: 'checklist',
    digest: PENDING_DIGEST,
  },
];

// ---------------------------------------------------------------------------
// Handler refs.
//
// Stable, content-addressed references to the kernel handlers the development
// flow wires up. Handlers are NOT shipped in the manifest — only stable
// references. The adapter registry resolves each `logicalId` to the concrete
// `KernelHandler` by name.
//
// ADR-066 item 3 (plan item 15): every `digest` is the REAL sha256 of the
// handler installation module, computed at manifest load (the same pattern as
// `modules-ext/external-seo/manifest.mjs`). A placeholder here made
// composition unprovable — binding receipts compared a constant, so a handler
// edit during a live run was invisible. Now editing the installation module
// changes every handlerRef digest → changes the packageDigest → forces an
// explicit resume-compatibility decision instead of a trivially-passing
// placeholder comparison.
// ---------------------------------------------------------------------------

/** Shared handler version (matches the module version's minor). */
const HANDLER_VERSION = '1.0.0';

/** Directory of THIS manifest module (mirrored by tsc into dist/). */
const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * sha256 of a handler implementation module's raw bytes (same formula as
 * `computeResourceDigest` in package-store.ts — raw bytes via crypto, NOT
 * canonical-json `sha256Hex`). `relImportSpecifier` uses a relative `.js`
 * specifier resolved against the compiled output, so the digest covers the
 * EXACT module the runtime imports and executes. A missing file fails module
 * load — the manifest must never load un-provably (same fail-closed contract
 * as `validateProcessModuleManifest` throwing at load).
 */
function handlerImplementationDigest(relImportSpecifier: string): string {
  const implPath = path.join(HERE, relImportSpecifier);
  try {
    return createHash('sha256').update(readFileSync(implPath)).digest('hex');
  } catch (e) {
    throw new Error(
      `cannot content-address development handler implementation `
      + `'${relImportSpecifier}' (resolved: ${implPath}): ${(e as Error).message}`,
    );
  }
}

/**
 * Content address of `createDevelopmentKernelHandlers` — the module the
 * composition root calls to register every handler pinned below. All four
 * handlers are created by this single installation module, so they share its
 * digest; editing ANY of them changes it.
 */
const DEVELOPMENT_HANDLER_IMPLEMENTATION_DIGEST = handlerImplementationDigest(
  '../../../../modules/development/application/development-installation.js',
);

function developmentHandlerRef(logicalId: string): HandlerRef {
  return {
    logicalId,
    version: HANDLER_VERSION,
    digest: DEVELOPMENT_HANDLER_IMPLEMENTATION_DIGEST,
  };
}

/**
 * The complete set of kernel handler references for the development package.
 * Each `logicalId` matches the `handler:` field declared on the corresponding
 * kernel node in `development-process-module.ts` and the key registered in
 * `DEVELOPMENT_KERNEL_HANDLER_IDS` (`development-kernel-ports.ts`). The
 * runtime-provided `process-outcome-emitter` is intentionally omitted — it is
 * platform-owned and registered globally, not module-owned.
 */
export const DEVELOPMENT_HANDLER_REFS: readonly HandlerRef[] = [
  developmentHandlerRef(DEVELOPMENT_KERNEL_HANDLER_IDS.bindCorrectionChain),
  developmentHandlerRef(DEVELOPMENT_KERNEL_HANDLER_IDS.routePlanningReview),
  developmentHandlerRef(DEVELOPMENT_KERNEL_HANDLER_IDS.stopForArchitectureReview),
  developmentHandlerRef(DEVELOPMENT_KERNEL_HANDLER_IDS.bindArchitectureAmendment),
  developmentHandlerRef(DEVELOPMENT_KERNEL_HANDLER_IDS.bindScenarioPlan),
  developmentHandlerRef(DEVELOPMENT_KERNEL_HANDLER_IDS.resolveTaskGraph),
  developmentHandlerRef(DEVELOPMENT_KERNEL_HANDLER_IDS.freezeIntegratedCandidate),
  developmentHandlerRef(DEVELOPMENT_KERNEL_HANDLER_IDS.bindRunnableCandidate),
  developmentHandlerRef(DEVELOPMENT_KERNEL_HANDLER_IDS.settle),
];

// ---------------------------------------------------------------------------
// Contract refs.
//
// The input/output contracts of the development package. `schemaId` matches
// the `inputContract.id` / `outputContract.id` on the wrapped definition.
// ---------------------------------------------------------------------------

/**
 * Build a ContractRef for a development schema id. Uses the documented
 * `CONTRACT_REF_PENDING_DIGEST` placeholder.
 */
function developmentContractRef(schemaId: string): ContractRef {
  return {
    schemaId,
    version: '1.0.0',
    digest: CONTRACT_REF_PENDING_DIGEST,
  };
}

/** Input contract: one DevelopmentCase bound to a solution contract. */
export const DEVELOPMENT_INPUT_CONTRACT_REF: ContractRef = developmentContractRef(
  DEVELOPMENT_CASE_SCHEMA,
);

/** Output contract: the authoritative VerifiedIntegrationBundle. */
export const DEVELOPMENT_OUTPUT_CONTRACT_REF: ContractRef = developmentContractRef(
  VERIFIED_INTEGRATION_BUNDLE_SCHEMA,
);

// ---------------------------------------------------------------------------
// Central manifest.
// ---------------------------------------------------------------------------

/**
 * The central, validated ProcessModuleManifest for the Solution Development
 * package.
 *
 * The manifest is validated at module load by
 * {@link validateProcessModuleManifest}, which enforces both canonical
 * serializability and structural completeness (required fields present,
 * `logicalId`s unique, `resourceIndex` kinds known). A regression throws
 * synchronously and fails the build — the manifest is the load-bearing seam
 * between the pure definition and the content-addressed package, so it must
 * never load in an invalid state.
 */
export const developmentPackageManifest: ProcessModuleManifest = (() => {
  const manifest: ProcessModuleManifest = {
    manifestFormatVersion: DEVELOPMENT_MANIFEST_FORMAT_VERSION,
    definition: developmentProcessModule,
    resourceIndex: DEVELOPMENT_RESOURCE_INDEX,
    handlerRefs: DEVELOPMENT_HANDLER_REFS,
    inputContractRef: DEVELOPMENT_INPUT_CONTRACT_REF,
    outputContractRef: DEVELOPMENT_OUTPUT_CONTRACT_REF,
    runtimeCompatibilityRange: DEVELOPMENT_RUNTIME_COMPATIBILITY_RANGE,
    assistance: DEVELOPMENT_AGENT_ASSISTANCE,
  };
  const validation = validateProcessModuleManifest(manifest);
  if (!validation.ok) {
    const rendered = validation.errors
      .map((e) => `  at ${e.path}: [${e.code}] ${e.message}`)
      .join('\n');
    throw new Error(
      `development package manifest failed validation:\n${rendered}`,
    );
  }
  return manifest;
})();
