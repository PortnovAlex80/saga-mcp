import {
  acceptanceCriterionIdentity,
  type DevelopmentCase,
  type DevelopmentTaskGraphProposal,
} from './development-schemas.js';
import {
  parseRepositoryFilePath,
  parseRepositoryScope,
  repositoryScopeContainsPath,
} from '../../../shared/repository-scope.js';

export const SCENARIO_MAP_SCHEMA = 'factory.scenario-map.v1';

export type ScenarioMap = {
  schemaVersion: typeof SCENARIO_MAP_SCHEMA;
  steps: {
    key: string;
    scenario: string;
    action: string;
    expected: string;
    participants: string[];
    acceptanceCriterionIds: number[];
    sourceRefs?: string[];
    /** The accepted outcome (accepted-outcome map key) this step advances. */
    outcomeKey?: string;
    /** Outcome handoff ids this step makes usable for its consumer. */
    handoffKeys?: string[];
  }[];
};

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

export function decodeScenarioMap(payload: unknown):
  { ok: true; value: ScenarioMap } | { ok: false; errors: string[] } {
  if (!record(payload)) return { ok: false, errors: ['scenario map must be an object'] };
  const errors: string[] = [];
  if (payload.schemaVersion !== SCENARIO_MAP_SCHEMA) errors.push(`schemaVersion must be ${SCENARIO_MAP_SCHEMA}`);
  if (!Array.isArray(payload.steps)) return { ok: false, errors: [...errors, 'steps must be an array'] };
  if (payload.steps.length === 0) errors.push('steps must not be empty');
  const steps: ScenarioMap['steps'] = [];
  const keys = new Set<string>();
  payload.steps.forEach((step, index) => {
    const path = `steps[${index}]`;
    if (!record(step)) { errors.push(`${path} must be an object`); return; }
    for (const field of ['key', 'scenario', 'action', 'expected']) {
      if (!nonempty(step[field])) errors.push(`${path}.${field} must be a non-empty string`);
    }
    if (nonempty(step.key)) {
      if (keys.has(step.key)) errors.push(`${path}.key must be unique`);
      keys.add(step.key);
    }
    if (!Array.isArray(step.participants) || step.participants.length === 0 || !step.participants.every(nonempty)) {
      errors.push(`${path}.participants must be a non-empty array of non-empty strings`);
    }
    if (!Array.isArray(step.acceptanceCriterionIds) || step.acceptanceCriterionIds.length === 0 || !step.acceptanceCriterionIds.every(Number.isInteger)) {
      errors.push(`${path}.acceptanceCriterionIds must be a non-empty integer array`);
    }
    if (step.outcomeKey !== undefined && !nonempty(step.outcomeKey)) {
      errors.push(`${path}.outcomeKey must be a non-empty string when present`);
    }
    if (step.handoffKeys !== undefined
      && (!Array.isArray(step.handoffKeys) || !step.handoffKeys.every(nonempty))) {
      errors.push(`${path}.handoffKeys must be an array of non-empty strings when present`);
    }
    if (nonempty(step.key) && nonempty(step.scenario) && nonempty(step.action) && nonempty(step.expected)
      && Array.isArray(step.participants) && step.participants.every(nonempty)
      && Array.isArray(step.acceptanceCriterionIds) && step.acceptanceCriterionIds.every(Number.isInteger)) {
      steps.push({ key: step.key, scenario: step.scenario, action: step.action, expected: step.expected,
        participants: [...step.participants], acceptanceCriterionIds: [...step.acceptanceCriterionIds],
        ...(Array.isArray(step.sourceRefs) && step.sourceRefs.every(nonempty) ? { sourceRefs: [...step.sourceRefs] } : {}),
        ...(nonempty(step.outcomeKey) ? { outcomeKey: step.outcomeKey } : {}),
        ...(Array.isArray(step.handoffKeys) && step.handoffKeys.every(nonempty) ? { handoffKeys: [...step.handoffKeys] } : {}) });
    }
  });
  return errors.length ? { ok: false, errors } : { ok: true, value: { schemaVersion: SCENARIO_MAP_SCHEMA, steps } };
}

/**
 * Specific-source coverage: a step clears a source obligation only through the
 * accepted outcome that specifically references that source. A source with no
 * outcome of its own is a reportable formalization-baseline finding — broad
 * intersection with the document's AC pool never clears it, and the step must
 * never be remapped to unrelated criteria.
 */
export function validateAcceptedCoverage(map: ScenarioMap, coverage: import('../application/development-accepted-coverage.js').AcceptedCoverage): string[] {
  const errors: string[] = [];
  const sources = new Map(coverage.sources.map(source => [source.key, source]));
  const outcomes = new Map((coverage.outcomeMap?.outcomes ?? []).map(outcome => [outcome.key, outcome]));
  const covered = new Set<string>();
  for (const step of map.steps) for (const ref of step.sourceRefs ?? []) {
    const source = sources.get(ref);
    if (!source) { errors.push(`Unknown accepted source ${ref} in ${step.key}`); continue; }
    if (source.outcomeKeys.length > 0) {
      const named = step.outcomeKey ? outcomes.get(step.outcomeKey) : undefined;
      if (!named || !source.outcomeKeys.includes(named.key)) {
        errors.push(`scenario-map:${ref}: step ${step.key} must name one of the accepted outcomes of this source`
          + ` (${source.outcomeKeys.join(', ')}) in outcomeKey`);
        continue;
      }
      if (!named.atomicCriterionIds.some(id => step.acceptanceCriterionIds.includes(id))) {
        errors.push(`formalization-baseline:${ref}: step ${step.key} names outcome ${named.key}`
          + ' but exercises none of its accepted atomic criteria');
        continue;
      }
      covered.add(ref);
    } else if (coverage.outcomeMap) {
      errors.push(`formalization-baseline:${ref}: no accepted outcome references this accepted ${source.kind};`
        + ' formalization-baseline review required (broad criterion intersection cannot clear it)');
    } else if (!source.acceptanceCriterionIds.some(id => step.acceptanceCriterionIds.includes(id))) {
      errors.push(`formalization-baseline:${ref}: no linked acceptance criterion for ${step.key}`);
      continue;
    } else {
      covered.add(ref);
    }
  }
  for (const source of coverage.sources) if (!covered.has(source.key))
    errors.push(`scenario-map:${source.key}: accepted ${source.kind} has no verified step or linked criterion`);
  return errors;
}

export function validateScenarioBaseline(map: ScenarioMap, developmentCase: DevelopmentCase): string[] {
  const known = new Set(developmentCase.acceptanceCriteria.map(acceptanceCriterionIdentity));
  const covered = new Set<number>();
  const errors: string[] = [];
  for (const step of map.steps) for (const id of step.acceptanceCriterionIds) {
    if (!known.has(id)) errors.push(`step ${step.key} references unknown acceptance criterion ${id}`);
    else covered.add(id);
  }
  for (const id of known) if (!covered.has(id)) errors.push(`acceptance criterion ${id} has no scenario step`);
  return errors;
}

type OutcomeMapLike = import('../../../process-modules/application/outcome-map-contract.js').OutcomeMap;

/**
 * Plan-level composition rules over the accepted outcome map.
 *
 * `outcomeMap` is the map decoded from the case's accepted solution contract.
 * When it is absent (legacy baseline without an OUTCOME_MAP artifact) the
 * outcome-derived rules cannot resolve and are skipped; the per-step one-owner
 * and atomic-verification rules always apply.
 */
export function validateScenarioAssignments(map: ScenarioMap, graph: DevelopmentTaskGraphProposal, outcomeMap?: OutcomeMapLike | null): string[] {
  const errors: string[] = [];
  const known = new Set(map.steps.map(step => step.key));
  for (const item of [...graph.implementationItems, ...graph.verificationItems]) {
    if (!Array.isArray(item.scenarioStepKeys)) errors.push(`item ${item.key} requires scenarioStepKeys (use [] when unassigned)`);
    if (!nonempty(item.objective)) errors.push(`item ${item.key} requires objective`);
    for (const key of item.scenarioStepKeys ?? []) {
      if (!known.has(key)) errors.push(`item ${item.key} references unknown scenario step ${key}`);
    }
  }
  // Step-level handoff keys must name handoffs of the outcome the step advances.
  const outcomeKeys = new Set((outcomeMap?.outcomes ?? []).map(outcome => outcome.key));
  const handoffIds = new Set((outcomeMap?.handoffs ?? []).map(handoff => handoff.id));
  for (const step of map.steps) {
    if (step.outcomeKey !== undefined && outcomeMap && !outcomeKeys.has(step.outcomeKey)) {
      errors.push(`scenario step ${step.key} names unknown accepted outcome ${step.outcomeKey}`);
    }
    for (const handoffKey of step.handoffKeys ?? []) {
      if (outcomeMap && !handoffIds.has(handoffKey)) {
        errors.push(`scenario step ${step.key} names unknown handoff ${handoffKey}`);
      }
    }
  }
  for (const item of graph.verificationItems) {
    if (item.taskKind === 'verification.outcome') {
      if (!nonempty(item.outcomeKey)) errors.push(`verification item ${item.key} requires outcomeKey`);
      else if (outcomeMap && !outcomeKeys.has(item.outcomeKey)) {
        errors.push(`verification item ${item.key} names unknown accepted outcome ${item.outcomeKey}`);
      }
      continue;
    }
    if (nonempty(item.outcomeKey) && outcomeMap && !outcomeKeys.has(item.outcomeKey)) {
      errors.push(`verification item ${item.key} names unknown accepted outcome ${item.outcomeKey}`);
    }
    if (!nonempty(item.checkPlan)) errors.push(`verification item ${item.key} requires checkPlan`);
    for (const id of item.acceptanceCriterionIds) {
      const steps = map.steps.filter(step => step.acceptanceCriterionIds.includes(id));
      if (steps.length === 0) {
        errors.push(`verification item ${item.key} requires a scenario step for acceptance criterion ${id}`);
      }
      for (const step of steps) if (!item.scenarioStepKeys?.includes(step.key)) {
        errors.push(`verification item ${item.key} must include scenario step ${step.key} for acceptance criterion ${id}`);
      }
    }
    for (const key of item.scenarioStepKeys ?? []) {
      const step = map.steps.find(candidate => candidate.key === key);
      if (step && !step.acceptanceCriterionIds.some(id => item.acceptanceCriterionIds.includes(id))) {
        errors.push(`verification item ${item.key} references scenario step ${key} outside its acceptance criteria`);
      }
    }
  }
  for (const step of map.steps) {
    const owners = graph.implementationItems.filter(item => item.required && item.scenarioStepKeys?.includes(step.key));
    if (owners.length !== 1) {
      errors.push(`step ${step.key} requires exactly one required implementation owner`);
      continue;
    }
    const owner = owners[0]!;
    if (!nonempty(owner.objective)) errors.push(`owner ${owner.key} requires objective`);
    if (!owner.acceptanceCriterionIds.some(id => step.acceptanceCriterionIds.includes(id))) {
      errors.push(`owner ${owner.key} must share an acceptance criterion with step ${step.key}`);
    }
  }
  if (outcomeMap) errors.push(...validateOutcomeAssembly(graph, outcomeMap));
  return errors;
}

/**
 * Whole-result assembly: for every accepted outcome exactly one required
 * assembly owner exists, every critical handoff has exactly one required
 * supplier, and the owner (transitively) depends on every supplier of its
 * outcome's handoffs — an early bootstrap item cannot implicitly own the
 * integration of later outputs it never sees.
 */
function validateOutcomeAssembly(
  graph: DevelopmentTaskGraphProposal,
  outcomeMap: OutcomeMapLike,
): string[] {
  const errors: string[] = [];
  const requiredImplementation = graph.implementationItems.filter(item => item.required);
  const suppliersOf = new Map<string, string[]>();
  for (const item of requiredImplementation) {
    for (const handoffKey of item.suppliesHandoffKeys ?? []) {
      suppliersOf.set(handoffKey, [...suppliersOf.get(handoffKey) ?? [], item.key]);
    }
  }
  const ownersOf = new Map<string, string[]>();
  for (const item of requiredImplementation) {
    for (const outcomeKey of item.assemblesOutcomeKeys ?? []) {
      ownersOf.set(outcomeKey, [...ownersOf.get(outcomeKey) ?? [], item.key]);
    }
  }
  const byKey = new Map(graph.implementationItems.map(item => [item.key, item]));
  const dependsTransitively = (from: string, to: string): boolean => {
    const pending = [...byKey.get(from)?.dependsOnKeys ?? []];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const key = pending.pop()!;
      if (key === to) return true;
      if (seen.has(key)) continue;
      seen.add(key);
      pending.push(...(byKey.get(key)?.dependsOnKeys ?? []));
    }
    return false;
  };
  for (const outcome of outcomeMap.outcomes) {
    const owners = ownersOf.get(outcome.key) ?? [];
    if (owners.length !== 1) {
      errors.push(`outcome ${outcome.key} requires exactly one required implementation assembly owner (assemblesOutcomeKeys), got ${owners.length}`);
    } else {
      const owner = byKey.get(owners[0]!)!;
      const entry = outcome.wholeResultCheck.entry;
      if (!entryCoveredByScopes(entry, owner.changeScopes)) {
        errors.push(`assembly owner ${owner.key} of outcome ${outcome.key} must cover the whole-result entry '${entry}' in its changeScopes`);
      }
      for (const handoffId of outcome.wholeResultCheck.criticalHandoffs) {
        for (const supplier of suppliersOf.get(handoffId) ?? []) {
          if (supplier !== owner.key && !dependsTransitively(owner.key, supplier)) {
            errors.push(`assembly owner ${owner.key} of outcome ${outcome.key} must depend on ${supplier},`
              + ` the required supplier of critical handoff ${handoffId}`);
          }
        }
      }
    }
    for (const handoffId of outcome.wholeResultCheck.criticalHandoffs) {
      const suppliers = suppliersOf.get(handoffId) ?? [];
      if (suppliers.length !== 1) {
        errors.push(`critical handoff ${handoffId} of outcome ${outcome.key} requires exactly one required implementation supplier (suppliesHandoffKeys), got ${suppliers.length}`);
      }
    }
    const verifiers = graph.verificationItems.filter(item =>
      item.required && item.taskKind === 'verification.outcome' && item.outcomeKey === outcome.key);
    if (verifiers.length !== 1) {
      errors.push(`outcome ${outcome.key} requires exactly one required whole-result verification item (taskKind verification.outcome), got ${verifiers.length}`);
    }
    for (const verifier of verifiers) {
      const outside = verifier.acceptanceCriterionIds
        .filter(id => !outcome.atomicCriterionIds.includes(id));
      if (outside.length > 0) {
        errors.push(`whole-result verification ${verifier.key} of outcome ${outcome.key} carries criteria [${outside.join(', ')}] outside its accepted atomic criteria`);
      }
    }
  }
  return errors;
}

/**
 * ONE rule, shared by the plan gate and by settlement: an accepted outcome's
 * whole-result entry is a REPOSITORY PATH (a software product's entry — the
 * executed-journey obligation applies) exactly when it is whitespace-free and
 * parses as a repository file path. Prose (a sentence), a command line
 * ("npm test") and unreadable shapes (URLs with a scheme) are research or
 * validation entries decided by the verifier's observed evidence alone.
 * Plan and settlement MUST classify an entry identically: a plan that scopes
 * an entry as code may never settle as "research".
 */
export function repositoryEntryPath(entry: string): string | null {
  if (/\s/u.test(entry)) return null;
  try {
    return parseRepositoryFilePath(entry);
  } catch {
    return null;
  }
}

export function isRepositoryEntryPath(entry: string): boolean {
  return repositoryEntryPath(entry) !== null;
}

/** Path containment identical to the change-scope rule; a non-path entry
 *  (research journeys) is left to the independent planning reviewer. */
function entryCoveredByScopes(entry: string, scopes: readonly string[]): boolean {
  const candidatePath = repositoryEntryPath(entry);
  if (candidatePath === null) return true;
  return scopes.some(scope => {
    try {
      return repositoryScopeContainsPath(parseRepositoryScope(scope), candidatePath);
    } catch {
      return false;
    }
  });
}
