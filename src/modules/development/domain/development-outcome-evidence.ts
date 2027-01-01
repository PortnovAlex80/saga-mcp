import {
  DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA,
  type DevelopmentOutcomeEvidenceProduct,
  type VerificationOutcome,
} from './development-schemas.js';

const HASH = /^[a-f0-9]{64}$/;
const OUTCOMES = new Set<VerificationOutcome>([
  'passed', 'failed', 'unknown', 'error',
]);

export type DevelopmentOutcomeEvidenceDecode =
  | { readonly ok: true; readonly value: DevelopmentOutcomeEvidenceProduct }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * Runtime decoder for the whole-result (per accepted outcome) verification
 * product. The verifier records how the assembled candidate actually reaches
 * the outcome: the exact subject candidate, the inputs it started from, the
 * actions taken, the transfer observed at every critical handoff, the final
 * observation and any discrepancy. The enclosing immutable ProductRef is the
 * evidence reference; provider trust is never claimed in worker JSON.
 */
export function decodeDevelopmentOutcomeEvidenceProduct(
  payload: unknown,
): DevelopmentOutcomeEvidenceDecode {
  const errors: string[] = [];
  if (!record(payload)) {
    return { ok: false, errors: ['content must be an object'] };
  }
  const allowed = new Set([
    'schemaVersion',
    'verificationItemKey',
    'outcomeKey',
    'candidateHash',
    'outcome',
    'evidence',
    'firstUnsupportedLink',
  ]);
  const unknown = Object.keys(payload).filter(key => !allowed.has(key));
  if (unknown.length > 0) errors.push(`unknown fields: ${unknown.sort().join(', ')}`);
  if (payload.schemaVersion !== DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA) {
    errors.push(`schemaVersion must equal ${DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA}`);
  }
  if (!text(payload.verificationItemKey)) errors.push('verificationItemKey is required');
  if (!text(payload.outcomeKey)) errors.push('outcomeKey is required');
  if (!text(payload.candidateHash) || !HASH.test(String(payload.candidateHash))) {
    errors.push('candidateHash must be a lowercase SHA-256 hex digest');
  }
  if (typeof payload.outcome !== 'string'
      || !OUTCOMES.has(payload.outcome as VerificationOutcome)) {
    errors.push('outcome must be passed|failed|unknown|error');
  }
  if (payload.firstUnsupportedLink !== undefined && !text(payload.firstUnsupportedLink)) {
    errors.push('firstUnsupportedLink must be a non-empty string when present');
  }
  if (!record(payload.evidence)) {
    errors.push('evidence must be an object');
  } else {
    const evidenceAllowed = new Set([
      'summary', 'startingInputs', 'actions', 'transfers',
      'finalObservation', 'discrepancies', 'observations', 'limitations',
    ]);
    const evidenceUnknown = Object.keys(payload.evidence)
      .filter(key => !evidenceAllowed.has(key));
    if (evidenceUnknown.length > 0) {
      errors.push(`evidence unknown fields: ${evidenceUnknown.sort().join(', ')}`);
    }
    if (!text(payload.evidence.summary)) errors.push('evidence.summary is required');
    if (!stringArray(payload.evidence.startingInputs, true)) {
      errors.push('evidence.startingInputs must be a string array');
    }
    if (!stringArray(payload.evidence.actions, true)) {
      errors.push('evidence.actions must be a string array');
    }
    if (!Array.isArray(payload.evidence.transfers)) {
      errors.push('evidence.transfers must be an array');
    } else {
      payload.evidence.transfers.forEach((transfer, index) => {
        if (!record(transfer) || !text(transfer.handoffKey) || !text(transfer.observation)) {
          errors.push(`evidence.transfers[${index}] requires handoffKey and observation`);
        }
      });
    }
    if (!text(payload.evidence.finalObservation)) errors.push('evidence.finalObservation is required');
    if (!stringArray(payload.evidence.discrepancies, true)) {
      errors.push('evidence.discrepancies must be a string array');
    }
    if (!stringArray(payload.evidence.observations, true)) {
      errors.push('evidence.observations must be a string array');
    }
    if (!stringArray(payload.evidence.limitations, true)) {
      errors.push('evidence.limitations must be a string array');
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: payload as unknown as DevelopmentOutcomeEvidenceProduct };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function stringArray(value: unknown, emptyAllowed: boolean): value is string[] {
  return Array.isArray(value)
    && (emptyAllowed || value.length > 0)
    && value.every(text);
}
