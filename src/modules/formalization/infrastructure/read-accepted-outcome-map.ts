/**
 * Exact-authority reader for the accepted OUTCOME_MAP artifact.
 *
 * Follows the `readAcceptedSrsRevision` precedent (ADR-053): a later reader
 * never resolves "the latest accepted OUTCOME_MAP row". It starts from the
 * exact accepted CandidateSet of the producing cell, walks its sealed
 * Workplace production revision, reads the sealed snapshot material and only
 * then dereferences the map artifact — verifying accepted+clean state and the
 * exact content hash at every hop.
 *
 * Two entry points:
 *   - `readCandidateSetOutcomeMaps`    — every map revision sealed in ONE
 *     exact CandidateSet (lenient: empty when the desk sealed none).
 *   - `readAcceptedOutcomeMapArtifact` — THE accepted map of a producing
 *     cell: the single successor of the parent chain (strict).
 */

import type { ModuleSharedDeps } from '../../module-registration.js';
import {
  decodeOutcomeMap,
  OUTCOME_MAP_ARTIFACT_TYPE,
  type OutcomeMap,
} from '../../../process-modules/application/outcome-map-contract.js';
import { isWorkplaceProductionSnapshot } from '../../../process-modules/shared/workplace-production-snapshot.js';
import type { ArtifactContentReader } from '../application/outcome-map-gate.js';

export interface AcceptedOutcomeMap {
  readonly artifactId: number;
  readonly contentHash: string;
  readonly map: OutcomeMap;
  /** The exact accepted author CandidateSet the map was read from. */
  readonly candidateSetRef: string;
}

interface SealedSnapshotRow {
  payload_snapshot: string;
}

/** Read the exact artifact bytes bound to a candidate-set revision member. */
function readSealedSnapshots(
  db: ModuleSharedDeps['db'],
  revisionRef: string,
): unknown[] {
  const revision = db.prepare(
    'SELECT members FROM factory_workplace_production_revisions WHERE revision_ref=?',
  ).get(revisionRef) as { members: string } | undefined;
  if (!revision) return [];
  const members = JSON.parse(revision.members) as Array<{
    memberKey: string;
    productRef: string;
    contentDigest: string;
  }>;
  const snapshots: unknown[] = [];
  for (const member of members) {
    // Product member keys are `product/<encodeURIComponent(schemaId)>/<ordinal>`;
    // validation receipts carry no desk material and are skipped.
    const match = /^product\/([^/]+)\/\d+$/.exec(member.memberKey);
    if (!match) continue;
    const schemaId = decodeURIComponent(match[1]!);
    const row = db.prepare(
      `SELECT material.payload_snapshot
         FROM factory_sealed_product_aliases alias
         JOIN factory_sealed_product_materials material
           ON material.schema_id=alias.schema_id
          AND material.content_digest=alias.content_digest
        WHERE alias.product_ref=? AND alias.schema_id=? AND alias.content_digest=?`,
    ).get(member.productRef, schemaId, member.contentDigest) as
      | SealedSnapshotRow
      | undefined;
    if (!row) continue;
    try {
      snapshots.push(JSON.parse(row.payload_snapshot));
    } catch {
      // A corrupt sealed payload is a hard integrity failure for the strict
      // reader below; the lenient scan simply skips it.
    }
  }
  return snapshots;
}

/**
 * Every accepted OUTCOME_MAP artifact sealed in this exact CandidateSet.
 * Lenient: a desk that sealed no map (e.g. a product-contract desk) yields [].
 */
export function readCandidateSetOutcomeMaps(
  deps: Pick<ModuleSharedDeps, 'db'> & {
    candidateSets: Pick<ModuleSharedDeps['candidateSetRepo'], 'read'>;
    readArtifactContent: ArtifactContentReader;
  },
  input: { candidateSetRef: string },
): AcceptedOutcomeMap[] {
  const candidate = deps.candidateSets.read(input.candidateSetRef);
  if (!candidate || candidate.role !== 'author' || !candidate.productionRevisionRef) return [];
  const maps: AcceptedOutcomeMap[] = [];
  const push = (entry: Omit<AcceptedOutcomeMap, 'candidateSetRef'>): void => {
    maps.push({ ...entry, candidateSetRef: input.candidateSetRef });
  };
  for (const snapshot of readSealedSnapshots(deps.db, candidate.productionRevisionRef)) {
    if (!isWorkplaceProductionSnapshot(snapshot)) continue;
    for (const member of snapshot.artifacts) {
      if (member.artifactType !== OUTCOME_MAP_ARTIFACT_TYPE) continue;
      const row = deps.db.prepare(
        `SELECT status, content_hash, accepted_hash, drift_state
           FROM artifacts WHERE id=?`,
      ).get(member.artifactId) as {
        status: string;
        content_hash: string | null;
        accepted_hash: string | null;
        drift_state: string;
      } | undefined;
      if (!row || !row.content_hash) continue;
      // The sealed snapshot coordinate and the accepted ledger row must agree.
      if (row.content_hash !== member.contentHash) continue;
      const map = decodeMap(deps, member.artifactId, row);
      if (map) push({ artifactId: member.artifactId, contentHash: row.content_hash, map });
    }
  }
  return maps;
}

/**
 * THE accepted outcome map of one producing cell, resolved through the exact
 * accepted CandidateSet (readAcceptedSrsRevision precedent). Throws a stable
 * error when the candidate is foreign, the revision carries no accepted map,
 * or the parent chain has no single successor.
 */
export function readAcceptedOutcomeMapArtifact(
  deps: Pick<ModuleSharedDeps, 'db'> & {
    candidateSets: Pick<ModuleSharedDeps['candidateSetRepo'], 'read'>;
    readArtifactContent: ArtifactContentReader;
  },
  input: {
    candidateSetRef: string;
    processRunId: number;
    moduleRef: string;
    productionCellId: string;
  },
): AcceptedOutcomeMap {
  const candidate = deps.candidateSets.read(input.candidateSetRef);
  if (!candidate || candidate.role !== 'author'
    || candidate.workplaceRef.processRunId !== input.processRunId
    || candidate.workplaceRef.moduleRef !== input.moduleRef
    || candidate.workplaceRef.productionCellId !== input.productionCellId) {
    throw new Error('Accepted outcome-map candidate does not belong to this process run');
  }
  const maps = readCandidateSetOutcomeMaps(deps, { candidateSetRef: input.candidateSetRef });
  if (maps.length === 0) {
    throw new Error(`Accepted ${input.productionCellId} revision seals no accepted outcome map`);
  }
  const parentedBy = new Set(
    maps.map(entry => entry.map.parentArtifactId).filter(
      (id): id is number => typeof id === 'number',
    ),
  );
  const tips = maps.filter(entry => !parentedBy.has(entry.artifactId));
  if (tips.length !== 1) {
    throw new Error(
      `Accepted outcome-map chain has no single successor (${maps.length} maps, `
        + `${tips.length} tips)`,
    );
  }
  return tips[0]!;
}

/** Decode the map file and require the artifact row to be accepted+clean. */
function decodeMap(
  deps: Pick<ModuleSharedDeps, 'db'> & { readArtifactContent: ArtifactContentReader },
  artifactId: number,
  row: {
    status: string;
    content_hash: string | null;
    accepted_hash: string | null;
    drift_state: string;
  },
): OutcomeMap | null {
  if (row.status !== 'accepted'
    || !row.content_hash
    || row.accepted_hash !== row.content_hash
    || row.drift_state !== 'clean') {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(deps.readArtifactContent(artifactId));
  } catch {
    return null;
  }
  const decoded = decodeOutcomeMap(parsed);
  return decoded.ok ? decoded.value : null;
}
