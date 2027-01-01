import type {
  KernelHandler,
  KernelHandlerContext,
} from '../../../process-modules/application/kernel-handler-registry.js';
import { acceptedSingletonExecutionReceipt } from '../../../process-modules/application/production-cell-output.js';
import { DEVELOPMENT_PROCESS_MODULE_REF } from '../../../process-modules/lifecycles/product-delivery-module-contracts.js';
import { DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA } from '../domain/development-schemas.js';
import { DEVELOPMENT_KERNEL_HANDLER_IDS } from '../domain/development-kernel-ports.js';
import type { DevelopmentModuleInstallationDependencies } from '../domain/development-kernel-ports.js';
import {
  createDevelopmentKernelHandlers as createLegacyKernelHandlers,
  createDevelopmentOutputPayloadResolver,
  createDevelopmentOutputResolver,
  readAcceptedDevelopmentSubmission,
} from './development-installation.js';

export { createDevelopmentOutputPayloadResolver, createDevelopmentOutputResolver };

/**
 * Target Production Cell adapter for Development kernel operations.
 *
 * The planner is no longer a physical `lm` Flow node. Its accepted Cell
 * manifest is the only predecessor product. The existing canonicalizer still
 * consumes a NodeExecutionReceipt-shaped producer fence internally, so this
 * adapter derives that fence from the accepted CandidateSet manifest. No task
 * projection or standalone LM execution is authoritative.
 */
export function createDevelopmentKernelHandlers(
  deps: DevelopmentModuleInstallationDependencies,
): Record<string, KernelHandler> {
  const handlers = createLegacyKernelHandlers(deps);
  const canonicalize = handlers[DEVELOPMENT_KERNEL_HANDLER_IDS.resolveTaskGraph];
  if (!canonicalize) {
    throw new Error('DEVELOPMENT_TASK_GRAPH_CANONICALIZER_MISSING');
  }
  return {
    ...handlers,
    [DEVELOPMENT_KERNEL_HANDLER_IDS.resolveTaskGraph]: (
      ctx: KernelHandlerContext,
    ) => {
      const submission = readAcceptedDevelopmentSubmission(ctx, deps, DEVELOPMENT_PROCESS_MODULE_REF,
        'plan-task-graph', DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA);
      return canonicalize({
        ...ctx,
        input: acceptedSingletonExecutionReceipt(ctx.input, ctx.node.id),
        nodeProducts: { artifacts: ctx.nodeProducts?.artifacts ?? [], traces: ctx.nodeProducts?.traces ?? [], submission },
      });
    },
  };
}
