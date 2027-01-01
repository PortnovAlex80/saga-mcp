import type { ContentAddressedReference } from './development-schemas.js';

export const ARCHITECTURE_AMENDMENT_SCHEMA = 'factory.architecture-amendment.v1';
export interface ArchitectureAmendment {
  schemaVersion: typeof ARCHITECTURE_AMENDMENT_SCHEMA;
  baseSrsHash: string;
  previousAmendmentHash: string | null;
  addressedFindings: string[];
  decisions: { key: string; detail: string; affectedRefs: string[] }[];
}
export interface AcceptedArchitectureAmendment {
  reference: ContentAddressedReference;
  content: ArchitectureAmendment;
}

export function decodeArchitectureAmendment(value: unknown):
  { ok: true; value: ArchitectureAmendment } | { ok: false; errors: string[] } {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
  if (!record(value)) return { ok: false, errors: ['Amendment must be an object'] };
  const errors: string[] = [];
  if (value.schemaVersion !== ARCHITECTURE_AMENDMENT_SCHEMA || !text(value.baseSrsHash)) errors.push('Invalid amendment schema or SRS hash');
  if (value.previousAmendmentHash !== null && !text(value.previousAmendmentHash)) errors.push('Invalid previous amendment hash');
  if (!Array.isArray(value.addressedFindings) || !value.addressedFindings.length || !value.addressedFindings.every(text)) errors.push('Addressed findings are required');
  if (!Array.isArray(value.decisions) || !value.decisions.length || value.decisions.some(d =>
    !record(d) || !text(d.key) || !text(d.detail) || !Array.isArray(d.affectedRefs) || !d.affectedRefs.length || !d.affectedRefs.every(text))) errors.push('Decisions require key, detail and affectedRefs');
  if (Array.isArray(value.decisions) && new Set(value.decisions.map(d => record(d) ? d.key : null)).size !== value.decisions.length) errors.push('Decision keys must be unique');
  return errors.length ? { ok: false, errors } : { ok: true, value: value as unknown as ArchitectureAmendment };
}
