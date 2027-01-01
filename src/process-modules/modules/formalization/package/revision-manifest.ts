import type { ProcessModuleManifest } from '../../../domain/spi/module-manifest.js';
import {
  PENDING_DIGEST,
  validateProcessModuleManifest,
} from '../../../domain/spi/module-manifest.js';
import {
  FORMALIZATION_REVISION_DISPATCH_HANDLER_ID,
  formalizationRevisionProcessModule,
} from '../formalization-revision-process-module.js';
import { formalizationPackageManifest } from './manifest.js';
import { FORMALIZATION_KERNEL_HANDLER_IDS } from '../../../../modules/formalization/application/formalization-production-cell-installation.js';

/**
 * Revision package manifest — built like development's continuation manifest:
 * the formalization package manifest with the revision module's definition and
 * its additional resources (five per-node revision trackers). The kernel
 * handlers are the SHARED formalization freeze/settle handlers plus the
 * revision dispatch handler; check providers are registered by the formalization
 * module installation, so they are not duplicated here.
 */
export const formalizationRevisionPackageManifest: ProcessModuleManifest = (() => {
  const manifest: ProcessModuleManifest = {
    ...formalizationPackageManifest,
    definition: formalizationRevisionProcessModule,
    resourceIndex: [
      ...formalizationPackageManifest.resourceIndex,
      ...([
        'formalization-revision-product-tracker.md',
        'formalization-revision-use-cases-tracker.md',
        'formalization-revision-acceptance-tracker.md',
        'formalization-revision-reconciler-tracker.md',
        'formalization-revision-architect-tracker.md',
      ] as const).map(file => ({
        logicalId: `formalization.revision.tracker.${file.replace('formalization-revision-', '').replace('-tracker.md', '')}`,
        path: `src/process-modules/modules/formalization/package/resources/revision-trackers/${file}`,
        kind: 'template' as const,
        digest: PENDING_DIGEST,
      })),
    ],
    handlerRefs: [
      ...formalizationPackageManifest.handlerRefs,
      {
        logicalId: FORMALIZATION_REVISION_DISPATCH_HANDLER_ID,
        version: '1.0.0',
        digest: PENDING_DIGEST,
      },
    ],
  };
  const validation = validateProcessModuleManifest(manifest);
  if (!validation.ok) {
    throw new Error(
      `formalization revision package manifest invalid: `
      + validation.errors.map(error => `${error.path}:${error.code}`).join(', '),
    );
  }
  return manifest;
})();

// Re-exported so the composition route can pin the dispatch handler id from
// the same surface as the manifest.
export { FORMALIZATION_KERNEL_HANDLER_IDS };
