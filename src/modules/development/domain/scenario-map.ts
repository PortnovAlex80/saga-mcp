import {
  acceptanceCriterionIdentity,
  type DevelopmentCase,
  type DevelopmentTaskGraphProposal,
} from './development-schemas.js';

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
    if (nonempty(step.key) && nonempty(step.scenario) && nonempty(step.action) && nonempty(step.expected)
      && Array.isArray(step.participants) && step.participants.every(nonempty)
      && Array.isArray(step.acceptanceCriterionIds) && step.acceptanceCriterionIds.every(Number.isInteger)) {
      steps.push({ key: step.key, scenario: step.scenario, action: step.action, expected: step.expected,
        participants: [...step.participants], acceptanceCriterionIds: [...step.acceptanceCriterionIds],
        ...(Array.isArray(step.sourceRefs) && step.sourceRefs.every(nonempty) ? { sourceRefs: [...step.sourceRefs] } : {}) });
    }
  });
  return errors.length ? { ok: false, errors } : { ok: true, value: { schemaVersion: SCENARIO_MAP_SCHEMA, steps } };
}

export function validateAcceptedCoverage(map: ScenarioMap, coverage: import('../application/development-accepted-coverage.js').AcceptedCoverage): string[] {
  const errors: string[] = [];
  const sources = new Map(coverage.sources.map(source => [source.key, source]));
  const covered = new Set<string>();
  for (const step of map.steps) for (const ref of step.sourceRefs ?? []) {
    const source = sources.get(ref);
    if (!source) { errors.push(`Unknown accepted source ${ref} in ${step.key}`); continue; }
    if (!source.acceptanceCriterionIds.some(id => step.acceptanceCriterionIds.includes(id))) {
      errors.push(`formalization-baseline:${ref}: no linked acceptance criterion for ${step.key}`);
      continue;
    }
    covered.add(ref);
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

export function validateScenarioAssignments(map: ScenarioMap, graph: DevelopmentTaskGraphProposal): string[] {
  const errors: string[] = [];
  const known = new Set(map.steps.map(step => step.key));
  for (const item of [...graph.implementationItems, ...graph.verificationItems]) {
    if (!Array.isArray(item.scenarioStepKeys)) errors.push(`item ${item.key} requires scenarioStepKeys (use [] when unassigned)`);
    if (!nonempty(item.objective)) errors.push(`item ${item.key} requires objective`);
    for (const key of item.scenarioStepKeys ?? []) {
      if (!known.has(key)) errors.push(`item ${item.key} references unknown scenario step ${key}`);
    }
  }
  for (const item of graph.verificationItems) {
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
  return errors;
}
