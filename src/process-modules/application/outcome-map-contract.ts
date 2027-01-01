import { sha256Hex } from '../../shared/canonical-json.js';
import {
  productPayloadContractDigest,
  type ProductPayloadContract,
} from './product-payload-contract.js';

/**
 * Accepted-outcome map — the smallest structured representation that keeps
 * the WHOLE result visible through decomposition.
 *
 * It is an accepted material of Formalization: an `OUTCOME_MAP` artifact whose
 * file is this JSON, produced at `model-use-cases` and completed by the
 * acceptance author (a successor artifact referencing `parentArtifactId`).
 * For each independent outcome the source authorizes it records where the
 * statement comes from, how the work starts, what every step requires and
 * produces — so a reader can tell whether a precondition is an authorized
 * starting fact or has a supplier — how the outcome finishes and would be
 * falsified, and which whole-result check decides it.
 *
 * Provenance (which source authorized this) stays served by artifact traces.
 * This contract adds composition (what makes the next step possible, who
 * supplies it). Realization is decided downstream by `wholeResultCheck`.
 *
 * `validateOutcomeMap` resolves REFERENCES and proves REACHABILITY only:
 * every supplier exists and produces what is awaited, every authorized
 * requirement is a listed starting fact, and every step can be entered from
 * those facts (a cycle is legitimate only with a first entry). Whether a
 * reconstruction is faithful is professional judgment and belongs to an
 * independent reviewer; it is never reduced to a string check.
 */
export const OUTCOME_MAP_SCHEMA = 'factory.outcome-map.v1';
export const OUTCOME_MAP_ARTIFACT_TYPE = 'OUTCOME_MAP';

export type OutcomeGapOwner =
  | 'use-case'
  | 'acceptance'
  | 'product'
  | 'architecture'
  | 'human';

export interface OutcomeRequirement {
  readonly condition: string;
  /**
   * `authorized` — a starting fact the source or environment guarantees.
   * `supplied` — obtained from a preceding step named by `supplierStepKey`.
   */
  readonly origin: 'authorized' | 'supplied';
  readonly supplierStepKey?: string;
}

export interface OutcomeStep {
  readonly key: string;
  /** Code of the accepted use case owning this step. Empty only for an
   *  explicitly authorized external prerequisite (`external: true`). */
  readonly useCaseCode: string;
  readonly actor: string;
  readonly requires: readonly OutcomeRequirement[];
  /** What this step transfers to its consumers (data, decision, state). */
  readonly produces: readonly string[];
  readonly alternativeOf?: string;
  readonly failure?: string;
  readonly external?: true;
}

export interface OutcomeWholeResultCheck {
  readonly entry: string;
  readonly setup: readonly string[];
  /** Handoffs that must be observed for the result to count as achieved. */
  readonly criticalHandoffs: readonly string[];
  readonly expectedEnd: string;
}

export interface AcceptedOutcome {
  readonly key: string;
  readonly source: {
    readonly artifactId: number;
    readonly anchor: string;
    readonly statement: string;
  };
  readonly beneficiary: string;
  readonly start: {
    readonly trigger: string;
    readonly authorizedInputs: readonly string[];
    readonly assumptions: readonly string[];
  };
  readonly progress: readonly OutcomeStep[];
  readonly finish: {
    readonly observable: string;
    readonly falsifiers: readonly string[];
  };
  readonly wholeResultCheck: OutcomeWholeResultCheck;
  /** Artifact ids of the atomic criteria that belong to THIS outcome
   *  (filled in by the acceptance author; empty at the use-case stage). */
  readonly atomicCriterionIds: readonly number[];
}

export interface OutcomeHandoff {
  readonly id: string;
  readonly fromStepKey: string;
  readonly toStepKey: string;
  readonly transfers: string;
  /** Identity, units, timing or authority conditions the consumer relies on. */
  readonly compatibility: string;
}

export interface OutcomeGap {
  readonly key: string;
  readonly outcomeKey: string;
  readonly missing: string;
  readonly owner: OutcomeGapOwner;
  /** Required when the owner is `human`: the precise question. */
  readonly question?: string;
}

export interface OutcomeMap {
  readonly schemaVersion: typeof OUTCOME_MAP_SCHEMA;
  /** Artifact id of the map this submission revises (acceptance-stage successor). */
  readonly parentArtifactId?: number;
  readonly outcomes: readonly AcceptedOutcome[];
  readonly handoffs: readonly OutcomeHandoff[];
  readonly unresolvedGaps: readonly OutcomeGap[];
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const stringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(nonempty);
const intList = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(item => Number.isSafeInteger(item) && item > 0);
const optionalNonempty = (value: unknown): boolean =>
  value === undefined || nonempty(value);

export function decodeOutcomeMap(payload: unknown):
  { ok: true; value: OutcomeMap } | { ok: false; errors: string[] } {
  if (!record(payload)) return { ok: false, errors: ['outcome map must be an object'] };
  const errors: string[] = [];
  if (payload.schemaVersion !== OUTCOME_MAP_SCHEMA) errors.push(`schemaVersion must be ${OUTCOME_MAP_SCHEMA}`);
  const parentArtifactId = payload.parentArtifactId as number | undefined;
  if (parentArtifactId !== undefined
    && !(Number.isSafeInteger(parentArtifactId) && parentArtifactId > 0)) {
    errors.push('parentArtifactId must be a positive integer');
  }
  if (!Array.isArray(payload.outcomes) || payload.outcomes.length === 0) errors.push('outcomes must be a non-empty array');
  if (!Array.isArray(payload.handoffs)) errors.push('handoffs must be an array');
  if (!Array.isArray(payload.unresolvedGaps)) errors.push('unresolvedGaps must be an array');

  const outcomes: AcceptedOutcome[] = [];
  (Array.isArray(payload.outcomes) ? payload.outcomes : []).forEach((raw, index) => {
    const path = `outcomes[${index}]`;
    if (!record(raw)) { errors.push(`${path} must be an object`); return; }
    const source = raw.source;
    if (!record(source) || !Number.isSafeInteger(source.artifactId) || (source.artifactId as number) < 1
      || !nonempty(source.anchor) || !nonempty(source.statement)) {
      errors.push(`${path}.source requires artifactId, anchor and statement`);
    }
    const start = raw.start;
    if (!record(start) || !nonempty(start.trigger)
      || !stringList(start.authorizedInputs) || !stringList(start.assumptions)) {
      errors.push(`${path}.start requires trigger, authorizedInputs and assumptions`);
    }
    const finish = raw.finish;
    if (!record(finish) || !nonempty(finish.observable) || !stringList(finish.falsifiers)) {
      errors.push(`${path}.finish requires observable and falsifiers`);
    }
    const check = raw.wholeResultCheck;
    if (!record(check) || !nonempty(check.entry) || !nonempty(check.expectedEnd)
      || !stringList(check.setup) || !stringList(check.criticalHandoffs)) {
      errors.push(`${path}.wholeResultCheck requires entry, setup, criticalHandoffs and expectedEnd`);
    }
    if (!intList(raw.atomicCriterionIds ?? [])) errors.push(`${path}.atomicCriterionIds must be positive integers`);
    if (!nonempty(raw.key)) { errors.push(`${path}.key must be a non-empty string`); return; }
    if (!nonempty(raw.beneficiary)) errors.push(`${path}.beneficiary must be a non-empty string`);
    const progress: OutcomeStep[] = [];
    if (!Array.isArray(raw.progress) || raw.progress.length === 0) errors.push(`${path}.progress must be a non-empty array`);
    (Array.isArray(raw.progress) ? raw.progress : []).forEach((step, stepIndex) => {
      const stepPath = `${path}.progress[${stepIndex}]`;
      if (!record(step)) { errors.push(`${stepPath} must be an object`); return; }
      for (const field of ['key', 'actor'] as const) if (!nonempty(step[field])) errors.push(`${stepPath}.${field} must be a non-empty string`);
      if (typeof step.useCaseCode !== 'string') errors.push(`${stepPath}.useCaseCode must be a string`);
      if (step.external !== undefined && step.external !== true) errors.push(`${stepPath}.external must be true when present`);
      if (nonempty(step.useCaseCode) && step.external === true) errors.push(`${stepPath}: an external prerequisite has no owning use case`);
      if (!step.external && !nonempty(step.useCaseCode)) errors.push(`${stepPath}.useCaseCode is required unless external is true`);
      if (!optionalNonempty(step.alternativeOf)) errors.push(`${stepPath}.alternativeOf must be a non-empty string when present`);
      if (!optionalNonempty(step.failure)) errors.push(`${stepPath}.failure must be a non-empty string when present`);
      if (!stringList(step.produces)) errors.push(`${stepPath}.produces must be an array of non-empty strings`);
      if (!Array.isArray(step.requires)) { errors.push(`${stepPath}.requires must be an array`); return; }
      const requires: OutcomeRequirement[] = [];
      for (const [requirementIndex, requirement] of step.requires.entries()) {
        const requirementPath = `${stepPath}.requires[${requirementIndex}]`;
        if (!record(requirement) || !nonempty(requirement.condition)) {
          errors.push(`${requirementPath} requires condition`);
          continue;
        }
        if ((requirement.origin === 'authorized' || requirement.origin === 'supplied')
          && optionalNonempty(requirement.supplierStepKey)) {
          requires.push({
            condition: requirement.condition,
            origin: requirement.origin,
            ...(requirement.supplierStepKey !== undefined ? { supplierStepKey: requirement.supplierStepKey as string } : {}),
          });
        } else {
          errors.push(`${requirementPath}.origin must be authorized or supplied`);
        }
      }
      if (nonempty(step.key) && typeof step.useCaseCode === 'string' && nonempty(step.actor) && stringList(step.produces)) {
        progress.push({
          key: step.key,
          useCaseCode: step.useCaseCode,
          actor: step.actor,
          requires,
          produces: [...step.produces],
          ...(step.external === true ? { external: true as const } : {}),
          ...(nonempty(step.alternativeOf) ? { alternativeOf: step.alternativeOf } : {}),
          ...(nonempty(step.failure) ? { failure: step.failure } : {}),
        });
      }
    });
    if (record(source) && record(start) && record(finish) && record(check)) {
      outcomes.push({
        key: raw.key as string,
        source: { artifactId: source.artifactId as number, anchor: source.anchor as string, statement: source.statement as string },
        beneficiary: raw.beneficiary as string,
        start: { trigger: start.trigger as string, authorizedInputs: [...(start.authorizedInputs as string[] ?? [])], assumptions: [...(start.assumptions as string[] ?? [])] },
        progress,
        finish: { observable: finish.observable as string, falsifiers: [...(finish.falsifiers as string[] ?? [])] },
        wholeResultCheck: {
          entry: check.entry as string,
          setup: [...(check.setup as string[] ?? [])],
          criticalHandoffs: [...(check.criticalHandoffs as string[] ?? [])],
          expectedEnd: check.expectedEnd as string,
        },
        atomicCriterionIds: [...(intList(raw.atomicCriterionIds) ? raw.atomicCriterionIds : [])],
      });
    }
  });

  const handoffs: OutcomeHandoff[] = [];
  (Array.isArray(payload.handoffs) ? payload.handoffs : []).forEach((raw, index) => {
    const path = `handoffs[${index}]`;
    if (!record(raw) || !nonempty(raw.id) || !nonempty(raw.fromStepKey) || !nonempty(raw.toStepKey)
      || !nonempty(raw.transfers) || !nonempty(raw.compatibility)) {
      errors.push(`${path} requires id, fromStepKey, toStepKey, transfers and compatibility`);
      return;
    }
    handoffs.push({
      id: raw.id, fromStepKey: raw.fromStepKey, toStepKey: raw.toStepKey,
      transfers: raw.transfers, compatibility: raw.compatibility,
    });
  });

  const unresolvedGaps: OutcomeGap[] = [];
  (Array.isArray(payload.unresolvedGaps) ? payload.unresolvedGaps : []).forEach((raw, index) => {
    const path = `unresolvedGaps[${index}]`;
    const ownerOk = raw && typeof raw === 'object' && ['use-case', 'acceptance', 'product', 'architecture', 'human'].includes((raw as OutcomeGap).owner);
    if (!record(raw) || !nonempty(raw.key) || !nonempty(raw.outcomeKey) || !nonempty(raw.missing) || !ownerOk) {
      errors.push(`${path} requires key, outcomeKey, missing and a known owner`);
      return;
    }
    if (raw.owner === 'human' && !nonempty(raw.question)) errors.push(`${path}: a human owner requires a question`);
    unresolvedGaps.push({
      key: raw.key, outcomeKey: raw.outcomeKey, missing: raw.missing, owner: raw.owner as OutcomeGapOwner,
      ...(nonempty(raw.question) ? { question: raw.question } : {}),
    });
  });

  if (errors.length) return { ok: false, errors };
  return { ok: true, value: {
    schemaVersion: OUTCOME_MAP_SCHEMA,
    ...(parentArtifactId !== undefined ? { parentArtifactId } : {}),
    outcomes, handoffs, unresolvedGaps,
  } };
}

export interface OutcomeMapValidationContext {
  /** Accepted use-case codes; a step may only name one of them when provided. */
  readonly acceptedUseCaseCodes?: ReadonlySet<string>;
  /** Accepted atomic criterion artifact ids; when provided, every outcome
   *  must own at least one of them (the acceptance stage is complete). */
  readonly acceptedCriterionIds?: ReadonlySet<number>;
}

export interface OutcomeMapValidation {
  /** Structural faults: the submission cannot be accepted as a map. */
  readonly errors: readonly string[];
  /** Actionable, representable gaps. They may exist before freeze; an open
   *  gap prevents freeze and names the desk (or human) who closes it. */
  readonly gaps: readonly OutcomeGap[];
}

/** Resolve every reference inside the map. No semantics are judged here. */
export function validateOutcomeMap(
  map: OutcomeMap,
  context: OutcomeMapValidationContext = {},
): OutcomeMapValidation {
  const errors: string[] = [];
  const stepIndex = new Map<string, AcceptedOutcome>();
  for (const outcome of map.outcomes) for (const step of outcome.progress) {
    if (stepIndex.has(step.key)) errors.push(`step ${step.key} is declared more than once`);
    stepIndex.set(step.key, outcome);
  }
  const outcomeKeys = new Set(map.outcomes.map(outcome => outcome.key));
  const outcomeKeyCounts = new Map<string, number>();
  for (const outcome of map.outcomes) outcomeKeyCounts.set(outcome.key, (outcomeKeyCounts.get(outcome.key) ?? 0) + 1);
  for (const [key, count] of outcomeKeyCounts) if (count > 1) errors.push(`outcome ${key} is declared more than once`);

  const gaps: OutcomeGap[] = [...map.unresolvedGaps];
  for (const gap of map.unresolvedGaps) {
    if (!outcomeKeys.has(gap.outcomeKey)) errors.push(`gap ${gap.key} names unknown outcome ${gap.outcomeKey}`);
  }
  const gapKeys = new Set<string>();
  for (const gap of gaps) {
    if (gapKeys.has(gap.key)) errors.push(`gap ${gap.key} is declared more than once`);
    gapKeys.add(gap.key);
  }

  for (const outcome of map.outcomes) {
    for (const step of outcome.progress) {
      if (!step.external && context.acceptedUseCaseCodes && !context.acceptedUseCaseCodes.has(step.useCaseCode)) {
        errors.push(`outcome ${outcome.key}: step ${step.key} names use case ${step.useCaseCode} that is not accepted`);
      }
      for (const requirement of step.requires) {
        if (requirement.origin === 'authorized') {
          if (requirement.supplierStepKey !== undefined) {
            errors.push(`outcome ${outcome.key}: step ${step.key} requirement "${requirement.condition}" is authorized and must not name a supplier`);
          }
          continue;
        }
        if (requirement.supplierStepKey === undefined) {
          errors.push(`outcome ${outcome.key}: step ${step.key} requires "${requirement.condition}" but names no supplier step`);
          continue;
        }
        if (!stepIndex.has(requirement.supplierStepKey)) {
          errors.push(`outcome ${outcome.key}: step ${step.key} requires "${requirement.condition}" but supplier step ${requirement.supplierStepKey} does not exist`);
        }
      }
      if (step.alternativeOf !== undefined && !stepIndex.has(step.alternativeOf)) {
        errors.push(`outcome ${outcome.key}: step ${step.key} is an alternative of unknown step ${step.alternativeOf}`);
      }
    }
    for (const handoffId of outcome.wholeResultCheck.criticalHandoffs) {
      if (!map.handoffs.some(handoff => handoff.id === handoffId)) {
        errors.push(`outcome ${outcome.key}: whole-result check names unknown handoff ${handoffId}`);
      }
    }
    for (const id of outcome.atomicCriterionIds) {
      if (context.acceptedCriterionIds && !context.acceptedCriterionIds.has(id)) {
        errors.push(`outcome ${outcome.key}: atomic criterion ${id} is not accepted`);
      }
    }
    if (context.acceptedCriterionIds && outcome.atomicCriterionIds.length === 0
      && !gaps.some(gap => gap.outcomeKey === outcome.key && gap.owner === 'acceptance')) {
      gaps.push({
        key: `no-atomic-criterion:${outcome.key}`,
        outcomeKey: outcome.key,
        missing: `outcome ${outcome.key} owns no accepted atomic criterion`,
        owner: 'acceptance',
      });
    }
  }

  const handoffIds = new Set<string>();
  for (const handoff of map.handoffs) {
    if (handoffIds.has(handoff.id)) errors.push(`handoff ${handoff.id} is declared more than once`);
    handoffIds.add(handoff.id);
    if (!stepIndex.has(handoff.fromStepKey)) errors.push(`handoff ${handoff.id} starts at unknown step ${handoff.fromStepKey}`);
    if (!stepIndex.has(handoff.toStepKey)) errors.push(`handoff ${handoff.id} ends at unknown step ${handoff.toStepKey}`);
  }

  // Reachability is judged only on a map whose references resolve: one defect,
  // one diagnostic. Existing suppliers are not yet proof that the work can
  // start — a step must also PRODUCE what its consumer waits for, an
  // authorized requirement must be a starting fact the outcome actually
  // lists, and every step must be enterable from those facts.
  if (errors.length === 0) errors.push(...reachabilityErrors(map));
  return { errors, gaps };
}

function reachabilityErrors(map: OutcomeMap): string[] {
  const errors: string[] = [];
  const steps = new Map<string, OutcomeStep>();
  for (const outcome of map.outcomes) for (const step of outcome.progress) steps.set(step.key, step);
  const startFacts = new Map(map.outcomes.map(outcome => [
    outcome.key, new Set([...outcome.start.authorizedInputs, ...outcome.start.assumptions]),
  ]));
  const running = new Set<string>();

  // Declared faults, each reported once: an authorized requirement must name a
  // starting fact the outcome lists; a supplier must produce what is awaited.
  for (const outcome of map.outcomes) {
    for (const step of outcome.progress) {
      for (const requirement of step.requires) {
        if (requirement.origin === 'authorized') {
          if (!startFacts.get(outcome.key)!.has(requirement.condition)) {
            errors.push(`outcome ${outcome.key}: step ${step.key} requires "${requirement.condition}" as an authorized fact, but the start of ${outcome.key} does not list it`);
          }
          continue;
        }
        const supplier = steps.get(requirement.supplierStepKey!)!;
        if (!supplier.produces.includes(requirement.condition)) {
          errors.push(`outcome ${outcome.key}: step ${step.key} requires "${requirement.condition}" from step ${supplier.key}, but ${supplier.key} does not produce it`);
        }
      }
    }
  }

  // Fixed point over the whole map: a step runs once every requirement is an
  // authorized starting fact or is produced by a step that already runs. A
  // repeatable cycle is entered through its first entry; a cycle without one
  // never starts, and neither does a step that supplies itself.
  const waiting = new Map<string, string[]>();
  for (let changed = true; changed;) {
    changed = false;
    for (const outcome of map.outcomes) {
      for (const step of outcome.progress) {
        if (running.has(step.key)) continue;
        const unsatisfied = step.requires
          .filter(requirement => requirement.origin === 'supplied' && !running.has(requirement.supplierStepKey!))
          .map(requirement => `"${requirement.condition}" from step ${requirement.supplierStepKey}`);
        if (unsatisfied.length === 0) { running.add(step.key); changed = true; }
        else waiting.set(step.key, unsatisfied);
      }
    }
  }
  for (const outcome of map.outcomes) {
    for (const step of outcome.progress) {
      if (!running.has(step.key)) {
        errors.push(`outcome ${outcome.key}: step ${step.key} can never start: it waits for ${waiting.get(step.key)!.join(', ')}, which never runs (a cycle without an entry)`);
      }
    }
  }
  return errors;
}

/** Stable keys of every outcome, in map order. */
export function outcomeKeysOf(map: OutcomeMap): string[] {
  return map.outcomes.map(outcome => outcome.key);
}

export const OUTCOME_MAP_PAYLOAD_CONTRACT_ID = 'factory.outcome-map-payload.v1';
export const OUTCOME_MAP_PAYLOAD_CONTRACT_VERSION = '1.0.0';
export const OUTCOME_MAP_PAYLOAD_CONTRACT_DEFINITION = {
  type: 'object',
  required: ['schemaVersion', 'outcomes', 'handoffs', 'unresolvedGaps'],
  schemaVersion: ['factory.outcome-map.v1'],
  parentArtifactId: 'optional-positive-integer',
  outcomes: 'non-empty-array-of-outcome-objects',
  handoffs: 'array-of-handoff-objects',
  unresolvedGaps: 'array-of-gap-objects',
} as const;
export const OUTCOME_MAP_PAYLOAD_CONTRACT_DIGEST = productPayloadContractDigest({
  schemaId: OUTCOME_MAP_SCHEMA,
  contractId: OUTCOME_MAP_PAYLOAD_CONTRACT_ID,
  version: OUTCOME_MAP_PAYLOAD_CONTRACT_VERSION,
  definition: OUTCOME_MAP_PAYLOAD_CONTRACT_DEFINITION,
});

export const outcomeMapPayloadContract: ProductPayloadContract = {
  schemaId: OUTCOME_MAP_SCHEMA,
  contractId: OUTCOME_MAP_PAYLOAD_CONTRACT_ID,
  version: OUTCOME_MAP_PAYLOAD_CONTRACT_VERSION,
  definition: OUTCOME_MAP_PAYLOAD_CONTRACT_DEFINITION,
  contractDigest: OUTCOME_MAP_PAYLOAD_CONTRACT_DIGEST,
  validate(payload) {
    const decoded = decodeOutcomeMap(payload);
    return decoded.ok ? [] : decoded.errors;
  },
};

/** Semantic digest of a decoded map: what the map MEANS, independent of
 *  formatting. Used to detect an unchanged successor. */
export function outcomeMapSemanticDigest(map: OutcomeMap): string {
  return sha256Hex({
    schemaVersion: map.schemaVersion,
    outcomes: map.outcomes,
    handoffs: [...map.handoffs].sort((a, b) => a.id.localeCompare(b.id)),
    unresolvedGaps: [...map.unresolvedGaps].sort((a, b) => a.key.localeCompare(b.key)),
  });
}
