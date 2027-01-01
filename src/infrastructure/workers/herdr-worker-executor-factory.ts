/**
 * Herdr worker executor factory (SAGA_WORKER_PROVIDER=herdr).
 *
 * Thin provider selection over the pinned factory: the SAME pinned-package
 * resolution, process workspace / Repository Desk provisioning, recovery
 * (spawn_failed / lost) policy and in-process capsule replay as the claude
 * provider — only the physical process host differs (`hc run` instead of a
 * claude child process). The executor refuses any card whose frozen
 * `executor_kind` is not `herdr-agent` (fail closed), exactly as the claude
 * executor refuses anything that is not `claude-cli`.
 */
import type { WorkerExecutorFactory } from '../../application/ports/worker-executor.js';
import {
  createPinnedClaudeWorkerExecutorFactory,
  type PinnedClaudeWorkerExecutorFactoryOptions,
} from './claude-worker-executor-factory.js';
import type { HerdrCli } from './herdr-cli.js';
import { createHerdrBoardRunner } from './herdr-worker-runner.js';
import { HERDR_EXECUTOR_KIND, type HerdrWorkerSettings } from '../../runtime/worker-provider.js';

export type HerdrWorkerExecutorFactoryOptions = PinnedClaudeWorkerExecutorFactoryOptions & {
  herdr: HerdrCli;
  settings: HerdrWorkerSettings;
};

export function createHerdrWorkerExecutorFactory(
  options: HerdrWorkerExecutorFactoryOptions,
): WorkerExecutorFactory {
  const { herdr, settings, ...pinned } = options;
  return createPinnedClaudeWorkerExecutorFactory({
    ...pinned,
    createRunner: runnerOptions => {
      if (!runnerOptions.resolveProfile || !runnerOptions.resolveLaunchSpec) {
        throw new Error(
          'HERDR_RUNNER_RESOLVERS_REQUIRED: the herdr process host needs the pinned '
          + 'execution-profile and launch-spec resolvers from the pinned factory',
        );
      }
      return createHerdrBoardRunner({
        ...runnerOptions,
        resolveProfile: runnerOptions.resolveProfile,
        resolveLaunchSpec: runnerOptions.resolveLaunchSpec,
        herdr,
        settings,
      });
    },
    executorKind: HERDR_EXECUTOR_KIND,
  });
}
