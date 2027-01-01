import type { SqlDatabasePort } from '../../../application/ports/sql-database.js';
import { sha256Hex } from '../../../shared/canonical-json.js';
import type { AcceptedOutcome, OutcomeMap } from '../../../process-modules/application/outcome-map-contract.js';
import { decodeOutcomeMap, validateOutcomeMap } from '../../../process-modules/application/outcome-map-contract.js';
import type { DevelopmentCase } from '../domain/development-schemas.js';
import { readDevelopmentCaseSrsContent } from './development-srs-artifact-content.js';

export interface AcceptedCoverageSource {
  key: string;
  kind: 'use-case' | 'goal' | 'quality';
  artifactId: number;
  text: string;
  acceptanceCriterionIds: number[];
  /** Keys of accepted outcomes that specifically reference THIS source. */
  outcomeKeys: string[];
}
export interface AcceptedCoverage {
  solutionContract: DevelopmentCase['solutionContract'];
  sources: AcceptedCoverageSource[];
  /**
   * The accepted-outcome map of the exact solution contract, or null when the
   * contract predates `bundle.outcomeMapArtifactId` (legacy tolerance: source
   * coverage keeps the shared trace-reachable criterion pool).
   */
  outcomeMap: OutcomeMap | null;
}

/** Explicit PRD success/quality sections are the source of obligations. Unknown
 * formats require Formalization review rather than fabricated goal identifiers. */
export function extractPrdObligations(markdown: string): { kind: 'goal' | 'quality'; text: string }[] {
  const lines = markdown.split(/\r?\n/);
  let active = false;
  let sectionLevel = 0;
  const result: { kind: 'goal' | 'quality'; text: string }[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    const text = paragraph.join(' ').replace(/\s+/g, ' ').trim();
    paragraph = [];
    if (!text) return;
    const kind = /^(?:[-*]\s*)?(?:\*\*)?(?:quality|\u043a\u0430\u0447\u0435\u0441\u0442\u0432\u043e)/i.test(text) ? 'quality' : 'goal';
    for (const part of text.split(/;\s+/)) if (part.trim()) result.push({ kind, text: part.trim() });
  };
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      const relevant = /success|quality|goals?|objectives?|\u0443\u0441\u043f\u0435\u0445|\u043a\u0430\u0447\u0435\u0441\u0442\u0432\u043e|\u0446\u0435\u043b[\u0438\u044c\u044e\u0439]/i.test(heading[2]!);
      if (relevant) { active = true; sectionLevel = heading[1]!.length; }
      else if (heading[1]!.length <= sectionLevel) active = false;
      continue;
    }
    if (!active) continue;
    if (!line.trim()) { flush(); continue; }
    if (/^\s*(?:[-*]|\d+[.)])\s+/.test(line)) flush();
    paragraph.push(line.trim());
  }
  flush();
  return result;
}

/** Read the accepted OUTCOME_MAP artifact of the exact solution contract.
 *  Structural faults make the accepted baseline unavailable (the caller
 *  reports formalization-baseline review) — never a silent fallback.
 *
 *  Contract shape (Formalization settlement): `bundle.outcomeMapArtifactId`
 *  names the artifact among the bundle's ids and hashes; the payload's
 *  top-level `outcomeMap` carries its exact reference next to `srs`. A contract
 *  with only one of the two is a mismatch and is refused by name. A contract
 *  with neither is tolerated ONLY when Formalization itself predates the map
 *  (< 1.1.0); from 1.1.0 the map is mandatory material and its absence is a
 *  baseline fault, never a silent return to the shared criterion pool. */
function readAcceptedOutcomeMap(
  db: SqlDatabasePort,
  contract: {
    bundle: { outcomeMapArtifactId?: number | null };
    /** The accepted map is bound at the contract TOP LEVEL, next to the SRS
     *  (exactly what Formalization's settlement writes). */
    outcomeMap?: { schema?: unknown; ref?: unknown; hash?: unknown } | null;
    artifactHashes: Record<string, string>;
  },
  formalizationModuleVersion: string | null,
): OutcomeMap | null {
  const artifactId = contract.bundle.outcomeMapArtifactId ?? null;
  const reference = contract.outcomeMap ?? null;
  if (artifactId === null && !reference) {
    if (formalizationWritesOutcomeMap(formalizationModuleVersion)) {
      throw new Error('formalization-baseline: accepted outcome map required — the solution contract was'
        + ` written by solution-formalization@${formalizationModuleVersion} and carries no map`);
    }
    return null;
  }
  if (artifactId === null || !reference) {
    throw new Error('formalization-baseline: accepted outcome map reference mismatch '
      + `(bundle id ${artifactId ?? 'absent'}, reference ${reference ? 'present' : 'absent'})`);
  }
  const hash = contract.artifactHashes[String(artifactId)];
  if (!hash || reference.schema !== 'artifact'
    || reference.ref !== 'artifact:' + artifactId || reference.hash !== hash) {
    throw new Error('formalization-baseline: accepted outcome map reference mismatch ' + artifactId);
  }
  const content = readDevelopmentCaseSrsContent(db, { schema: 'artifact', ref: 'artifact:' + artifactId, hash });
  if (content.status !== 'read') throw new Error('formalization-baseline: outcome map unreadable ' + artifactId);
  let payload: unknown;
  try {
    payload = JSON.parse(content.content);
  } catch (error) {
    throw new Error('formalization-baseline: outcome map is not JSON: '
      + (error instanceof Error ? error.message : String(error)));
  }
  const decoded = decodeOutcomeMap(payload);
  if (!decoded.ok) {
    throw new Error('formalization-baseline: accepted outcome map invalid: ' + decoded.errors.join('; '));
  }
  const validation = validateOutcomeMap(decoded.value);
  if (validation.errors.length) {
    throw new Error('formalization-baseline: accepted outcome map unresolved: ' + validation.errors.join('; '));
  }
  return decoded.value;
}

/** Formalization writes an accepted outcome map from 1.1.0 on; before that the
 *  contract legitimately carries none. */
function formalizationWritesOutcomeMap(moduleVersion: string | null | undefined): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(moduleVersion ?? '');
  if (!match) return false;
  return Number(match[1]) > 1 || Number(match[2]) >= 1;
}

/**
 * An outcome specifically references a source when a step names the source's
 * use case, or the outcome's own source anchor IS the obligation. Anchors may
 * name the document by code with or without the artifact id segment
 * ('PRD:success-1' and 'PRD-2:success-1' both name PRD artifact 2's first
 * success obligation) — the obligation INDEX and the document must agree.
 */
function outcomeReferencesSource(outcome: AcceptedOutcome, source: AcceptedCoverageSource): boolean {
  if (source.kind === 'use-case') {
    return outcome.progress.some(step => step.useCaseCode === source.key);
  }
  if (outcome.source.artifactId !== source.artifactId) return false;
  if (outcome.source.anchor === source.key) return true;
  const anchorParts = /^(.*?):(.+)$/.exec(outcome.source.anchor);
  const keyParts = /^(.*?):(.+)$/.exec(source.key);
  if (!anchorParts || !keyParts) return false;
  const sameDocument = (a: string, b: string): boolean => {
    const normalize = (value: string): string => value.replace(/-\d+$/u, '').toLowerCase();
    return normalize(a) === normalize(b);
  };
  return sameDocument(anchorParts[1]!, keyParts[1]!) && anchorParts[2] === keyParts[2];
}

export function readAcceptedCoverage(db: SqlDatabasePort, c: DevelopmentCase): AcceptedCoverage {
  const match = /^formalization-solution-contract:(\d+)$/.exec(c.solutionContract.ref);
  if (!match) throw new Error('formalization-baseline: exact solution contract reference required');
  // The contract row is joined with its Formalization ProcessRun so the reader
  // knows whether the writing module was one that always produces a map.
  const row = db.prepare(
    `SELECT s.payload, s.content_hash, p.module_version AS formalization_module_version
       FROM factory_formalization_solution_contracts s
       JOIN factory_process_runs p ON p.id = s.process_run_id
      WHERE s.id = ?`,
  ).get(Number(match[1])) as { payload: string; content_hash: string; formalization_module_version: string | null } | undefined;
  if (!row || row.content_hash !== c.solutionContract.hash) throw new Error('formalization-baseline: solution contract unavailable');
  const contract = JSON.parse(row.payload) as {
    bundle: { prdArtifactId: number | null; ucArtifactIds: number[];
      outcomeMapArtifactId?: number | null };
    outcomeMap?: { schema?: unknown; ref?: unknown; hash?: unknown } | null;
    artifactHashes: Record<string,string>; traceIds: number[]; traceDigest: string;
  };
  if (sha256Hex(contract) !== row.content_hash || !contract.bundle.prdArtifactId || !contract.bundle.ucArtifactIds.length)
    throw new Error('formalization-baseline: accepted PRD and use cases required');
  const outcomeMap = readAcceptedOutcomeMap(db, contract, row.formalization_module_version);
  const ids = [contract.bundle.prdArtifactId, ...contract.bundle.ucArtifactIds];
  const traceRows = contract.traceIds.map(id => db.prepare(
    'SELECT id,source_id,target_id,target_type,link_type FROM artifact_traces WHERE id=?',
  ).get(id) as { id: number; source_id: number; target_id: number; target_type: string; link_type: string } | undefined);
  if (traceRows.some(t => !t)) throw new Error('formalization-baseline: accepted traces missing');
  const traces = traceRows.map(t => ({ id: t!.id, sourceArtifactId: t!.source_id,
    targetType: t!.target_type, targetId: t!.target_id, linkType: t!.link_type }));
  if (sha256Hex(traces) !== contract.traceDigest) throw new Error('formalization-baseline: accepted traces changed');
  const reaches = (from: number, to: number): boolean => {
    const seen = new Set<number>();
    const visit = (id: number): boolean => {
      if (id === to) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return traceRows.some(t => t?.target_type === 'artifact' && t.source_id === id && visit(t.target_id));
    };
    return visit(from);
  };
  const sources: AcceptedCoverageSource[] = [];
  for (const id of ids) {
    const hash = contract.artifactHashes[String(id)];
    if (!hash) throw new Error('formalization-baseline: missing accepted artifact hash ' + id);
    const row = db.prepare('SELECT code,status,drift_state,content_hash FROM artifacts WHERE id=?').get(id) as {
      code: string; status: string; drift_state: string; content_hash: string
    } | undefined;
    if (!row || row.status !== 'accepted' || row.drift_state !== 'clean' || row.content_hash !== hash)
      throw new Error('formalization-baseline: artifact drift ' + id);
    const content = readDevelopmentCaseSrsContent(db, { schema: 'artifact', ref: 'artifact:' + id, hash });
    if (content.status !== 'read') throw new Error('formalization-baseline: artifact unreadable ' + id);
    const linked = c.acceptanceCriteria.filter(ac => reaches(ac.artifactId, id)).map(ac => ac.artifactId);
    if (!linked.length) throw new Error('formalization-baseline: no accepted criterion linked to artifact ' + id);
    if (id === contract.bundle.prdArtifactId) {
      const obligations = extractPrdObligations(content.content);
      if (!obligations.length) throw new Error('formalization-baseline: PRD success or quality section missing');
      for (const [index, obligation] of obligations.entries()) sources.push({
        key: 'PRD-' + id + ':success-' + (index + 1), artifactId: id, ...obligation,
        acceptanceCriterionIds: linked, outcomeKeys: [],
      });
    } else {
      const code = row.code;
      const lines = content.content.split(/\r?\n/);
      const start = lines.findIndex(line => /^#{1,6}\s+/.test(line) && line.includes(code));
      if (start < 0) throw new Error('formalization-baseline: use case section missing ' + code);
      const level = /^#+/.exec(lines[start]!)![0].length;
      let end = start + 1;
      while (end < lines.length && !new RegExp('^#{1,' + level + '}\\s+').test(lines[end]!)) end++;
      sources.push({ key: code, kind: 'use-case', artifactId: id,
        text: lines.slice(start, end).join('\n'), acceptanceCriterionIds: linked, outcomeKeys: [] });
    }
  }
  if (outcomeMap) {
    for (const source of sources) {
      source.outcomeKeys = outcomeMap.outcomes
        .filter(outcome => outcomeReferencesSource(outcome, source))
        .map(outcome => outcome.key);
    }
  }
  return { solutionContract: c.solutionContract, sources, outcomeMap };
}
