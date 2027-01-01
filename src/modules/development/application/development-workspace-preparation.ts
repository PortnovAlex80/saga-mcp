import {
  acceptanceCriterionIdentity,
  DEVELOPMENT_CASE_SCHEMA,
  DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
  type DevelopmentCase,
} from '../domain/development-schemas.js';
import { decodeScenarioMap, type ScenarioMap } from '../domain/scenario-map.js';
import { ARCHITECTURE_AMENDMENT_SCHEMA, decodeArchitectureAmendment } from '../domain/architecture-amendment.js';
import type { SqlDatabasePort } from '../../../application/ports/sql-database.js';
import { readAcceptedCoverage } from './development-accepted-coverage.js';

interface WorkspacePreparationInput {
  readonly profile: { readonly id: string };
  readonly task: { readonly metadata?: string | Record<string, unknown> | null };
  readonly materializedName: string;
  readonly currentContent: string;
  readonly sourceContent: string;
  readonly isFresh?: boolean;
}

interface TaskGraphProductCall {
  readonly schema: typeof DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA;
  readonly content: {
    readonly schemaVersion: typeof DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA;
    readonly implementationItems: readonly Record<string, unknown>[];
    readonly verificationItems: readonly Record<string, unknown>[];
    readonly integrationTargets: readonly Record<string, unknown>[];
  };
}

function metadataRecord(
  value: WorkspacePreparationInput['task']['metadata'],
): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function developmentCaseFromTask(
  task: WorkspacePreparationInput['task'],
): DevelopmentCase | null {
  const value = metadataRecord(task.metadata).process_node_input;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const nodeInput = value as Record<string, unknown>;
  const bindings = nodeInput.bindings;
  const candidate = (bindings && typeof bindings === 'object' && !Array.isArray(bindings)
    ? (bindings as Record<string, unknown>).developmentCase
    : value) as Partial<DevelopmentCase> | undefined;
  if (
    !candidate || candidate.schemaVersion !== DEVELOPMENT_CASE_SCHEMA
    || !Array.isArray(candidate.acceptanceCriteria)
    || candidate.acceptanceCriteria.length === 0
    || !Array.isArray(candidate.repositories)
    || candidate.repositories.length === 0
  ) return null;
  if (
    candidate.acceptanceCriteria.some(criterion =>
      !Number.isInteger(criterion?.artifactId)
      || typeof criterion?.code !== 'string'
      || typeof criterion?.implementationRequired !== 'boolean')
    || candidate.repositories.some(repository =>
      !Number.isInteger(repository?.projectRepositoryId)
      || typeof repository?.integrationBranch !== 'string'
      || typeof repository?.expectedBaseCommit !== 'string')
  ) return null;
  return candidate as DevelopmentCase;
}

function keySuffix(code: string | null, artifactId: number): string {
  const normalized = (code ?? '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || `artifact-${artifactId}`;
}

/**
 * Machine-fill only immutable lineage scaffolding from the frozen
 * DevelopmentCase. Implementation decomposition remains planner-owned; AC
 * cardinality never silently becomes implementation task cardinality.
 * `outcomeMap` (from the accepted solution contract) adds one whole-result
 * verification item per accepted outcome with a structured check plan.
 */
export function buildDevelopmentTaskGraphSubmitCallFromCase(
  developmentCase: DevelopmentCase,
  scenarioMap?: ScenarioMap,
  outcomeMap?: import('../../../process-modules/application/outcome-map-contract.js').OutcomeMap | null,
): TaskGraphProductCall {
  const repositories = [...developmentCase.repositories]
    .sort((left, right) =>
      left.projectRepositoryId - right.projectRepositoryId);
  const criteria = [...developmentCase.acceptanceCriteria]
    .sort((left, right) => left.artifactId - right.artifactId);

  const implementationItems: Record<string, unknown>[] = [];
  const verificationItems: Record<string, unknown>[] = criteria.map(criterion => ({
    key: `verify-${keySuffix(criterion.code, acceptanceCriterionIdentity(criterion))}`,
    kind: 'verification',
    taskKind: 'verification.ac',
    executionSkill: 'saga-verifier',
    executionMode: 'read_only_evidence',
    projectRepositoryId: repositories.length === 1
      ? repositories[0]!.projectRepositoryId
      : 0,
    acceptanceCriterionIds: [acceptanceCriterionIdentity(criterion)],
    dependsOnKeys: [],
    changeScopes: [],
    objective: '',
    scenarioStepKeys: scenarioMap?.steps
      .filter(step => step.acceptanceCriterionIds.includes(acceptanceCriterionIdentity(criterion)))
      .map(step => step.key) ?? [],
    checkPlan: '',
    required: true,
    criticality: criterion.criticality,
  }));
  // One whole-result item per accepted outcome (§6.7). Outcomes without an
  // accepted atomic criterion are already a formalization-baseline finding and
  // get no machine verification scaffold.
  for (const outcome of outcomeMap?.outcomes ?? []) {
    if (!outcome.atomicCriterionIds.length) continue;
    verificationItems.push({
      key: `verify-outcome-${keySuffix(outcome.key, outcome.atomicCriterionIds[0]!)}`,
      kind: 'verification',
      taskKind: 'verification.outcome',
      executionSkill: 'saga-verifier',
      executionMode: 'read_only_evidence',
      projectRepositoryId: repositories.length === 1
        ? repositories[0]!.projectRepositoryId
        : 0,
      acceptanceCriterionIds: [outcome.atomicCriterionIds[0]!],
      dependsOnKeys: [],
      changeScopes: [],
      objective: `Verify the accepted whole result for outcome ${outcome.key}`,
      outcomeKey: outcome.key,
      scenarioStepKeys: scenarioMap?.steps
        .filter(step => step.outcomeKey === outcome.key)
        .map(step => step.key) ?? [],
      checkPlan: `Entry: ${outcome.wholeResultCheck.entry}\n`
        + `Setup: ${outcome.wholeResultCheck.setup.join('; ')}\n`
        + `Critical handoffs: ${outcome.wholeResultCheck.criticalHandoffs.join('; ')}\n`
        + `Expected end: ${outcome.wholeResultCheck.expectedEnd}\n`
        + `Observable finish: ${outcome.finish.observable}`,
      required: true,
      criticality: 'blocker',
    });
  }
  const integrationTargets = repositories.map(repository => ({
    projectRepositoryId: repository.projectRepositoryId,
    sourceWorkItemKeys: [],
    targetBranch: repository.integrationBranch,
    expectedBaseCommit: repository.expectedBaseCommit,
  }));

  return {
    schema: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
    content: {
      schemaVersion: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
      implementationItems,
      verificationItems,
      integrationTargets,
    },
  };
}

function numberSet(values: unknown): Set<number> | null {
  if (!Array.isArray(values) || !values.every(Number.isInteger)) return null;
  return new Set(values as number[]);
}

function sameSet<T>(left: Set<T>, right: Set<T>): boolean {
  return left.size === right.size && [...left].every(value => right.has(value));
}

export function isReusableDevelopmentTaskGraphCall(
  content: string,
  developmentCase: DevelopmentCase,
): boolean {
  let call: Record<string, unknown>;
  try {
    call = JSON.parse(content) as Record<string, unknown>;
  } catch {
    return false;
  }
  const body = call.content;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const product = body as Record<string, unknown>;
  if (
    call.schema !== DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA
    || product.schemaVersion !== DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA
    || !Array.isArray(product.implementationItems)
    || !Array.isArray(product.verificationItems)
    || !Array.isArray(product.integrationTargets)
  ) return false;

  const acceptedIds = new Set(
    developmentCase.acceptanceCriteria.map(acceptanceCriterionIdentity),
  );
  const implementationRequiredIds = new Set(
    developmentCase.acceptanceCriteria
      .filter(item => item.implementationRequired)
      .map(acceptanceCriterionIdentity),
  );
  const implementationIds = numberSet(
    product.implementationItems.flatMap(item =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? (item as Record<string, unknown>).acceptanceCriterionIds as unknown[] ?? []
        : []),
  );
  const verificationIds = numberSet(
    product.verificationItems.flatMap(item =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? (item as Record<string, unknown>).acceptanceCriterionIds as unknown[] ?? []
        : []),
  );
  const repositoryIds = numberSet(
    product.integrationTargets.map(item =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? (item as Record<string, unknown>).projectRepositoryId
        : null),
  );
  const expectedRepositoryIds = new Set(
    developmentCase.repositories.map(item => item.projectRepositoryId),
  );
  return implementationIds !== null
    && verificationIds !== null
    && repositoryIds !== null
    && [...implementationRequiredIds].every(id => implementationIds.has(id))
    && [...implementationIds].every(id => acceptedIds.has(id))
    && sameSet(verificationIds, acceptedIds)
    && sameSet(repositoryIds, expectedRepositoryIds);
}

export function prepareDevelopmentWorkspaceTemplate(
  context: WorkspacePreparationInput,
  db?: SqlDatabasePort,
): string | null {
  const input = metadataRecord(context.task.metadata).process_node_input;
  const bindings = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>).bindings : undefined;
  const values = bindings && typeof bindings === 'object' && !Array.isArray(bindings)
    ? bindings as Record<string, unknown> : {};
  if (context.materializedName === 'architecture-base-srs.md'
    && ['development-architecture-author', 'development-architecture-reviewer'].includes(context.profile.id)) {
    if (typeof values.baseSrsContent !== 'string' || !values.baseSrsContent) {
      throw new Error('Exact accepted SRS content is missing from the architecture desk');
    }
    return values.baseSrsContent;
  }
  if (context.profile.id === 'development-architecture-author'
    && context.materializedName === 'architecture-amendment-submit-call.json') {
    if (context.isFresh === false || !context.currentContent.includes('FILL_')) return null;
    const history = Array.isArray(values.architectureAmendments) ? values.architectureAmendments : [];
    const last = history.at(-1) as { reference?: { hash?: string }; content?: unknown } | undefined;
    const previous = decodeArchitectureAmendment(last?.content);
    const srs = values.srs as { hash?: string } | undefined;
    const findings = Array.isArray(values.reviewFeedback) ? values.reviewFeedback : [];
    const addressedFindings = findings.flatMap(f => f && typeof f === 'object'
      && typeof f.subjectRef === 'string' && (f.subjectRef === 'architecture' || f.subjectRef.startsWith('architecture:'))
      ? [f.subjectRef as string] : []);
    const template = JSON.parse(context.sourceContent) as { content: Record<string, unknown> };
    return `${JSON.stringify({ schema: ARCHITECTURE_AMENDMENT_SCHEMA, content: {
      ...template.content, baseSrsHash: srs?.hash ?? template.content.baseSrsHash,
      previousAmendmentHash: last?.reference?.hash ?? null,
      addressedFindings: addressedFindings.length ? addressedFindings : template.content.addressedFindings,
      decisions: previous.ok ? previous.value.decisions : template.content.decisions,
    } }, null, 2)}\n`;
  }
  if (context.materializedName === 'planning-review-context.json') {
    const developmentCase = developmentCaseFromTask(context.task);
    let coverage = values.acceptedCoverage;
    if (!coverage && db && developmentCase && context.profile.id === 'development-scenario-analyst') {
      try { coverage = readAcceptedCoverage(db, developmentCase); }
      catch (error) { coverage = { error: error instanceof Error ? error.message : String(error) }; }
    }
    return `${JSON.stringify({ planningPass: values.planningPass ?? 1,
      reviewFeedback: values.reviewFeedback ?? [], reviewProductRef: values.reviewProductRef ?? null,
      acceptedCoverage: coverage,
      architectureAmendments: values.architectureAmendments ?? [] }, null, 2)}\n`;
  }
  if (context.profile.id === 'development-scenario-analyst'
    && context.materializedName === 'scenario-map-submit-call.json') {
    const previous = decodeScenarioMap(values.previousScenarioMap);
    if (!previous.ok || metadataRecord(context.task.metadata).recovery_feedback
      || !context.currentContent.includes('FILL_')) return null;
    return `${JSON.stringify({ schema: 'factory.scenario-map.v1', content: previous.value }, null, 2)}\n`;
  }
  if (
    context.profile.id !== 'development-task-graph-planner'
    || context.materializedName !== 'task-graph-submit-call.json'
  ) return null;
  const developmentCase = developmentCaseFromTask(context.task);
  if (!developmentCase) return null;
  if (values.previousPlan && context.currentContent.includes('FILL_')) {
    const previous = values.previousPlan as Record<string, unknown>;
    if (previous.schemaVersion === DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA
      && Array.isArray(previous.implementationItems) && Array.isArray(previous.verificationItems)
      && Array.isArray(previous.integrationTargets)) {
      return `${JSON.stringify({ schema: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA, content: previous }, null, 2)}\n`;
    }
  }
  if (isReusableDevelopmentTaskGraphCall(context.currentContent, developmentCase)) {
    return null;
  }
  const map = bindings && typeof bindings === 'object' && !Array.isArray(bindings)
    ? decodeScenarioMap((bindings as Record<string, unknown>).scenarioMap) : null;
  // A rejected proposal is still the repair desk's draft. Preserve it even
  // when its coverage was the reason for rejection.
  if (map?.ok && metadataRecord(context.task.metadata).recovery_feedback
    && !context.currentContent.includes('FILL_')) {
    try {
      const call = JSON.parse(context.currentContent) as Record<string, unknown>;
      const source = JSON.parse(context.sourceContent) as unknown;
      const body = call.content as Record<string, unknown> | null;
      if (JSON.stringify(call) !== JSON.stringify(source)
        && call.schema === DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA
        && body?.schemaVersion === DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA
        && Array.isArray(body.implementationItems)
        && Array.isArray(body.verificationItems)
        && Array.isArray(body.integrationTargets)) return null;
    } catch { /* Rebuild an unreadable call from the frozen case. */ }
  }
  const acceptedCoverage = bindings && typeof bindings === 'object' && !Array.isArray(bindings)
    ? (bindings as Record<string, unknown>).acceptedCoverage : undefined;
  const outcomeMap = acceptedCoverage && typeof acceptedCoverage === 'object'
    && !Array.isArray(acceptedCoverage)
    ? (acceptedCoverage as { outcomeMap?: unknown }).outcomeMap : undefined;
  return `${JSON.stringify(
    buildDevelopmentTaskGraphSubmitCallFromCase(developmentCase,
      map?.ok ? map.value : undefined,
      (outcomeMap ?? null) as import('../../../process-modules/application/outcome-map-contract.js').OutcomeMap | null),
    null,
    2,
  )}\n`;
}
