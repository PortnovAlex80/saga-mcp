import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import { requestFactoryLaunch } from '../infrastructure/factory/sqlite-factory-launch-repository.js';
import {
  SqliteLifecycleContinuationRepository,
  type LifecycleCorrectionEvidencePort,
} from '../process-modules/persistence/sqlite-lifecycle-continuation-repository.js';
import { SqliteLifecycleRunRepository } from '../process-modules/persistence/sqlite-lifecycle-run-repository.js';
import type { LifecycleMappingExpression } from '../process-modules/domain/lifecycle.js';
import {
  askHuman,
  earliestCorrection,
  ensureCorrectionChain,
  listCorrectionFindings,
  nextCorrectionPass,
  readCorrectionChain,
  recordSubstantivePass,
} from './correction-ledger.js';

/**
 * Revision continuation — the cross-workshop return (technical cards, §7).
 *
 * When an order stops with `clarification-required` and a durable finding
 * names an earlier stage as the owner of the first necessary correction, the
 * suffix restarts at that owner stage as a new linked lifecycle run: the
 * prefix (everything before the owner) is inherited, the owner revises its
 * material as an editable successor initialized from the previous accepted
 * revision, and the normal forward flow repeats from there. The original
 * order lineage is preserved; nothing is restarted from scratch.
 *
 * The engine stays generic. WHICH module the owner stage runs and which
 * inputs it receives is declared by the composition (`stageOverrides`); this
 * service only chooses the earliest necessary correction deterministically,
 * enforces the chain budget, pauses for a human decision when one is required,
 * and proves idempotency across redelivery and restart.
 */
export interface RevisionStageOverride {
  readonly stageId: string;
  readonly moduleRef: { readonly name: string; readonly version: string };
  readonly additiveInputMapping?: Readonly<Record<string, LifecycleMappingExpression>>;
}

export type RevisionContinuationOutcome =
  | { readonly kind: 'not-applicable'; readonly reason: string }
  | {
      readonly kind: 'paused-for-human';
      readonly questions: readonly { readonly questionRef: string; readonly findingRef: string; readonly question: string; readonly resumePoint: string }[];
    }
  | { readonly kind: 'exhausted'; readonly passLimit: number; readonly target: { readonly stageId: string; readonly nodeId: string }; readonly openFindings: number }
  | {
      readonly kind: 'continued';
      readonly authorizationRef: string;
      readonly childLifecycleRunId: number;
      readonly childIdempotencyKey: string;
      readonly resumeStageId: string;
      readonly ownerNodeId: string;
      readonly passNumber: number;
      readonly projectId: number;
      readonly epicId: number;
    };

/** The correction ledger seen from the persistence layer: owner stages with open findings. */
export function correctionEvidencePort(db: Database.Database): LifecycleCorrectionEvidencePort {
  return {
    openFindingStageIds(lifecycleRunId) {
      return [...new Set(listCorrectionFindings(db, { lifecycleRunId, status: 'open' }).map(finding => finding.owner_stage_id))];
    },
  };
}

function stageOrderOf(parent: { definitionSnapshot: string }): string[] {
  return (JSON.parse(parent.definitionSnapshot) as { stages: { id: string }[] }).stages.map(stage => stage.id);
}

function terminalStageOf(db: Database.Database, lifecycleRunId: number): string | null {
  const row = db.prepare(
    `SELECT stage_id FROM factory_stage_runs WHERE lifecycle_run_id=? ORDER BY ordinal DESC,attempt DESC LIMIT 1`,
  ).get(lifecycleRunId) as { stage_id: string } | undefined;
  return row?.stage_id ?? null;
}

export function prepareRevisionContinuation(db: Database.Database, input: {
  orderRef: string;
  parentLifecycleRunId: number;
  actorId: string;
  reason: string;
  stageOverrides: readonly RevisionStageOverride[];
}): RevisionContinuationOutcome {
  const lifecycleRuns = new SqliteLifecycleRunRepository(db);
  const continuations = new SqliteLifecycleContinuationRepository(db, lifecycleRuns, correctionEvidencePort(db));
  const parent = lifecycleRuns.read(input.parentLifecycleRunId);
  if (!parent || parent.status !== 'completed' || parent.currentStageId !== null) {
    return { kind: 'not-applicable', reason: 'parent run is not a completed terminal' };
  }

  // Redelivery and restart: an already authorized continuation for this parent
  // is consumed again (idempotent) and reported with its recorded pass.
  const prior = db.prepare(
    `SELECT authorization_ref FROM factory_continuation_authorizations WHERE parent_lifecycle_run_id=? ORDER BY rowid LIMIT 1`,
  ).get(parent.id) as { authorization_ref: string } | undefined;
  const order = db.prepare('SELECT project_id,epic_id,lifecycle_run_id FROM factory_orders WHERE order_ref=?')
    .get(input.orderRef) as { project_id: number; epic_id: number; lifecycle_run_id: number } | undefined;
  if (!order || order.project_id !== parent.projectId) throw new Error('REVISION_CONTINUATION_ORDER_MISMATCH');

  const open = listCorrectionFindings(db, { lifecycleRunId: parent.id, status: 'open' });
  if (open.length === 0) return { kind: 'not-applicable', reason: 'no open correction finding names an owner' };
  const stageOrder = stageOrderOf(parent);
  const earliest = earliestCorrection(open, stageOrder)!;

  // A finding that needs an authorized human decision pauses here with the
  // precise question and resume point; nothing is scheduled before the answer.
  const questions: Array<{ questionRef: string; findingRef: string; question: string; resumePoint: string }> = [];
  for (const finding of open.filter(candidate => candidate.requires_human === 1)) {
    const existing = db.prepare(
      'SELECT question_ref,question,resume_point,answer FROM factory_correction_questions WHERE finding_ref=?',
    ).get(finding.finding_ref) as { question_ref: string; question: string; resume_point: string; answer: string | null } | undefined;
    if (existing?.answer) continue;
    const resumePoint = `${finding.owner_stage_id}/${finding.owner_node_id}`;
    const questionRef = existing?.question_ref
      ?? askHuman(db, { findingRef: finding.finding_ref, lifecycleRunId: parent.id, question: finding.question ?? finding.requested_change, resumePoint });
    questions.push({ questionRef, findingRef: finding.finding_ref, question: existing?.question ?? finding.question ?? finding.requested_change, resumePoint });
  }
  if (questions.length > 0) return { kind: 'paused-for-human', questions };

  const chainId = ensureCorrectionChain(db, { orderRef: input.orderRef, rootLifecycleRunId: order.lifecycle_run_id });
  let passNumber: number;
  if (prior) {
    const recorded = db.prepare(
      `SELECT pass_number FROM factory_correction_passes WHERE chain_id=? AND lifecycle_run_id=? AND kind='revision' ORDER BY pass_number DESC LIMIT 1`,
    ).get(chainId, parent.id) as { pass_number: number } | undefined;
    passNumber = recorded?.pass_number ?? nextCorrectionPass(db, chainId) - 1;
  } else {
    passNumber = nextCorrectionPass(db, chainId);
    try {
      recordSubstantivePass(db, {
        chainId, passNumber, kind: 'revision', lifecycleRunId: parent.id, triggerFindingRef: earliest.finding_ref,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'CORRECTION_CHAIN_EXHAUSTED') {
        return { kind: 'exhausted', passLimit: readCorrectionChain(db, input.orderRef)?.passLimit ?? 0, target: { stageId: earliest.owner_stage_id, nodeId: earliest.owner_node_id }, openFindings: open.length };
      }
      throw error;
    }
  }

  const chain = readCorrectionChain(db, input.orderRef)!;
  const answers = db.prepare(
    `SELECT q.finding_ref,q.answer FROM factory_correction_questions q WHERE q.lifecycle_run_id=? AND q.answer IS NOT NULL`,
  ).all(parent.id) as { finding_ref: string; answer: string }[];
  const resumeIndex = stageOrder.indexOf(earliest.owner_stage_id);
  if (resumeIndex < 0) throw new Error(`REVISION_CONTINUATION_OWNER_STAGE_UNKNOWN: ${earliest.owner_stage_id}`);
  const suffix = new Set(stageOrder.slice(resumeIndex));
  const stageOverrides = input.stageOverrides
    .filter(override => suffix.has(override.stageId))
    .map(override => ({
      stageId: override.stageId,
      moduleRef: override.moduleRef,
      ...(override.additiveInputMapping ? { additiveInputMapping: override.additiveInputMapping } : {}),
    }));

  if (prior) {
    // The leaf moved to the child on the first delivery; consuming the existing
    // authorization again is the idempotent redelivery path.
    const consumedAgain = continuations.consume(prior.authorization_ref);
    const authorizationRow = db.prepare(
      'SELECT resume_stage_id FROM factory_continuation_authorizations WHERE authorization_ref=?',
    ).get(prior.authorization_ref) as { resume_stage_id: string };
    return {
      kind: 'continued',
      authorizationRef: prior.authorization_ref,
      childLifecycleRunId: consumedAgain.childLifecycleRunId,
      childIdempotencyKey: consumedAgain.childIdempotencyKey,
      resumeStageId: authorizationRow.resume_stage_id,
      ownerNodeId: earliest.owner_node_id,
      passNumber,
      projectId: parent.projectId ?? order.project_id,
      epicId: parent.epicId ?? order.epic_id,
    };
  }
  const authorization = continuations.authorize({
    orderRef: input.orderRef,
    parentLifecycleRunId: parent.id,
    resumeStageId: earliest.owner_stage_id,
    expectedParentError: parent.error ?? `TERMINAL_OUTCOME:${parent.terminalStatus ?? 'missing'}`,
    stageOverrides,
    externalBaselineSnapshot: {
      revision: {
        parentLifecycleRunId: parent.id,
        sourceStageId: terminalStageOf(db, parent.id),
        reason: input.reason,
        findings: open.map(finding => ({
          findingRef: finding.finding_ref, ownerStageId: finding.owner_stage_id, ownerNodeId: finding.owner_node_id,
          outcomeKey: finding.outcome_key, expected: finding.expected, observed: finding.observed,
          firstUnsupportedLink: finding.first_unsupported_link, requestedChange: finding.requested_change,
          subjectRef: (JSON.parse(finding.subject) as { subjectRef: string }).subjectRef,
        })),
        answers,
        correctionChain: { chainId, passNumber, passLimit: chain.passLimit },
      },
    },
    actorId: input.actorId,
    reason: input.reason,
  });
  const consumed = continuations.consume(authorization.authorizationRef);
  return {
    kind: 'continued',
    authorizationRef: authorization.authorizationRef,
    childLifecycleRunId: consumed.childLifecycleRunId,
    childIdempotencyKey: consumed.childIdempotencyKey,
    resumeStageId: earliest.owner_stage_id,
    ownerNodeId: earliest.owner_node_id,
    passNumber,
    projectId: parent.projectId ?? order.project_id,
    epicId: parent.epicId ?? order.epic_id,
  };
}

/** Spawns the engine process for a launch ref; returns its pid. Injectable for tests. */
export type RevisionEngineSpawner = (launchRef: string) => number | null;

/** The default spawner: a detached engine with its own log, exactly as an operator continuation. */
const spawnDetachedEngine: RevisionEngineSpawner = launchRef => {
  const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'orchestrate-cli.js');
  const engineLog = `${tmpdir()}/saga-engine-revision-${launchRef}-${Date.now()}.log`;
  const child = spawn(process.execPath, [cliPath, `--launch-ref=${launchRef}`], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, SAGA_ENGINE_LOG: engineLog },
  });
  const logStream = createWriteStream(engineLog, { flags: 'a' });
  child.stdout?.pipe(logStream);
  child.stderr?.pipe(logStream);
  child.unref();
  return child.pid ?? null;
};

/**
 * Hand the child run to a fresh engine. Called by an engine that has just
 * settled a terminal run: the current launch is finished by the caller, the
 * child gets its own resume launch and its own process, exactly as an
 * operator-initiated continuation does. Redelivery is safe: the launch is
 * keyed by the child's idempotency key, so the engine is published once.
 */
export function handOffRevisionContinuation(db: Database.Database, input: {
  orderRef: string;
  parentLifecycleRunId: number;
  actorId: string;
  reason: string;
  stageOverrides: readonly RevisionStageOverride[];
}, deps: { spawnEngine?: RevisionEngineSpawner } = {}): { outcome: RevisionContinuationOutcome; launchRef: string | null; enginePid: number | null } {
  const outcome = prepareRevisionContinuation(db, input);
  if (outcome.kind !== 'continued') return { outcome, launchRef: null, enginePid: null };
  const controls = db.prepare(
    'SELECT concurrency FROM lifecycle_execution_controls WHERE epic_id=?',
  ).get(outcome.epicId) as { concurrency: number } | undefined;
  // Publication is once per child: an existing launch for this key — after a
  // redelivery or a restart — is returned as is and no second engine starts.
  const launchKey = `${outcome.childIdempotencyKey}:launch`;
  const existing = db.prepare('SELECT launch_ref FROM factory_launch_requests WHERE idempotency_key=?').get(launchKey) as { launch_ref: string } | undefined;
  if (existing) return { outcome, launchRef: existing.launch_ref, enginePid: null };
  const launchRef = requestFactoryLaunch({
    orderRef: input.orderRef,
    mode: 'resume',
    projectId: outcome.projectId,
    epicId: outcome.epicId,
    lifecycleRunId: outcome.childLifecycleRunId,
    initiatedBy: input.actorId,
    idempotencyKey: launchKey,
    concurrency: controls?.concurrency ?? 1,
  }, db);
  return { outcome, launchRef, enginePid: (deps.spawnEngine ?? spawnDetachedEngine)(launchRef) };
}
