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
import { SqliteSealedProductMaterialRepository } from '../../../infrastructure/workplace/sqlite-sealed-product-material-repository.js';
import { decodeProductRevisionMemberKey } from '../../../process-modules/domain/workplace/workplace-production-revision.js';
import { serializeWorkplaceRef, type WorkplaceRef } from '../../../process-modules/domain/workplace/workplace-ref.js';
import { FORMALIZATION_USE_CASE_BUNDLE_SCHEMA, FORMALIZATION_ACCEPTANCE_BUNDLE_SCHEMA } from '../domain/formalization-schemas.js';
import { readRunRevisionRequest } from '../application/formalization-revision-installation.js';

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
  strict = false,
): unknown[] {
  const revision = db.prepare(
    'SELECT members FROM factory_workplace_production_revisions WHERE revision_ref=?',
  ).get(revisionRef) as { members: string } | undefined;
  if (!revision) {
    if (strict) throw new Error('REVIEW_OUTCOME_ACCEPTED_REVISION_MISSING');
    return [];
  }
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
    if (strict) {
      snapshots.push(new SqliteSealedProductMaterialRepository(db).readExact({
        schemaId, ref: member.productRef, digest: member.contentDigest,
      }));
      continue;
    }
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
  const current = readSealedOutcomeMap(deps, {
    candidateSetRef: input.candidateSetRef,
    workplace: candidate.workplaceRef,
  });
  const row = deps.db.prepare(
    'SELECT status,content_hash,accepted_hash,drift_state FROM artifacts WHERE id=?',
  ).get(current.artifactId) as {
    status: string; content_hash: string | null; accepted_hash: string | null; drift_state: string;
  } | undefined;
  if (!row || !decodeMap(deps, current.artifactId, row)) {
    throw new Error(`Accepted ${input.productionCellId} revision seals no accepted outcome map`);
  }
  return current;
}

/**
 * Review-only authority for the exact author at the two map-producing desks.
 * A sealed draft is eligible for inspection only. This function never writes
 * artifact state. Downstream callers continue to use the accepted-only reader.
 */
export function readReviewOutcomeMap(
  deps: Parameters<typeof readSealedOutcomeMap>[0],
  input: Parameters<typeof readSealedOutcomeMap>[1],
): AcceptedOutcomeMap {
  const current = readSealedOutcomeMap(deps, input);
  // Status is not proposal identity: scripted authors may submit already
  // accepted material, and a valid review retry may inspect an accepted map.
  // But an exact map bound to another accepted desk is inherited input, not a
  // new proposal. An existing acceptance on this same desk permits unchanged
  // re-review. Never infer ownership from the last producing execution.
  let inherited = false;
  let acceptedHere = false;
  const workplaceRef = serializeWorkplaceRef(input.workplace);
  // Previous factory starts can legitimately replay the same semantic
  // artifacts. Only this run and its explicitly authorized revision prefix
  // supply inherited inputs to this review.
  const sourceRuns = [input.workplace.processRunId];
  const request = input.workplace.moduleRef.startsWith('solution-formalization-revision@')
    ? readRunRevisionRequest(deps.db, input.workplace.processRunId) : null;
  if (request) {
    const parent = deps.db.prepare(
      `SELECT process_run_id FROM factory_stage_runs WHERE lifecycle_run_id=?
       AND stage_id='solution-formalization' ORDER BY attempt DESC,id DESC LIMIT 1`,
    ).get(request.parentLifecycleRunId) as { process_run_id: number } | undefined;
    if (parent) sourceRuns.push(parent.process_run_id);
  }
  // The author-gate head is written BEFORE review. Only final acceptances
  // establish that material was already accepted by a producing desk.
  const heads = deps.db.prepare(
    `SELECT workplace_ref,candidate_set_ref FROM factory_cell_final_acceptances
     WHERE workplace_ref IN (SELECT workplace_ref FROM factory_workplaces
       WHERE process_run_id IN (${sourceRuns.map(() => '?').join(',')}))`,
  ).all(...sourceRuns) as Array<{ workplace_ref: string; candidate_set_ref: string }>;
  for (const head of heads) {
    const candidate = deps.candidateSets.read(head.candidate_set_ref);
    if (!candidate || candidate.role !== 'author' || !candidate.productionRevisionRef
      || serializeWorkplaceRef(candidate.workplaceRef) !== head.workplace_ref) continue;
    if (candidate.workplaceRef.productionCellId !== 'formalization-use-cases'
      && candidate.workplaceRef.productionCellId !== 'formalization-acceptance-contract') continue;
    for (const snapshot of readSealedSnapshots(deps.db, candidate.productionRevisionRef, true)) {
      if (!isWorkplaceProductionSnapshot(snapshot) || snapshot.workplaceRef !== head.workplace_ref) continue;
      if (!snapshot.artifacts.some(member => member.artifactId === current.artifactId
        && member.contentHash === current.contentHash)) continue;
      if (head.workplace_ref === workplaceRef) acceptedHere = true;
      else inherited = true;
    }
  }
  if (inherited && !acceptedHere) throw new Error('REVIEW_OUTCOME_PROPOSAL_MISSING');
  return current;
}

function readSealedOutcomeMap(
  deps: Pick<ModuleSharedDeps, 'db'> & {
    candidateSets: Pick<ModuleSharedDeps['candidateSetRepo'], 'read'>;
    readArtifactContent: ArtifactContentReader;
  },
  input: { candidateSetRef: string; workplace: WorkplaceRef },
): AcceptedOutcomeMap {
  const { workplace } = input;
  const schema = workplace.productionCellId === 'formalization-use-cases'
    ? FORMALIZATION_USE_CASE_BUNDLE_SCHEMA
    : workplace.productionCellId === 'formalization-acceptance-contract'
      ? FORMALIZATION_ACCEPTANCE_BUNDLE_SCHEMA : null;
  if (!schema) throw new Error('REVIEW_OUTCOME_DESK_INVALID');
  const candidate = deps.candidateSets.read(input.candidateSetRef);
  const workplaceRef = serializeWorkplaceRef(workplace);
  if (!candidate || candidate.candidateSetRef !== input.candidateSetRef
    || candidate.role !== 'author' || candidate.subjectCandidateSetRef !== null
    || serializeWorkplaceRef(candidate.workplaceRef) !== workplaceRef
    || !candidate.productionRevisionRef) throw new Error('REVIEW_OUTCOME_SUBJECT_FOREIGN');
  const revision = deps.db.prepare(
    'SELECT workplace_ref,members FROM factory_workplace_production_revisions WHERE revision_ref=?',
  ).get(candidate.productionRevisionRef) as { workplace_ref: string; members: string } | undefined;
  if (!revision || revision.workplace_ref !== workplaceRef) throw new Error('REVIEW_OUTCOME_REVISION_MISSING');
  const members = JSON.parse(revision.members) as Array<{
    memberKey: string; productRef: string; contentDigest: string;
  }>;
  const products = members.flatMap(member => {
    const key = decodeProductRevisionMemberKey(member.memberKey);
    return key ? [{ schemaId: key.schemaId, ref: member.productRef, digest: member.contentDigest }] : [];
  });
  const materialKeys = (refs: readonly { schemaId: string; digest: string }[]) =>
    refs.map(ref => JSON.stringify([ref.schemaId, ref.digest])).sort();
  if (JSON.stringify(materialKeys(products)) !== JSON.stringify(materialKeys(candidate.members.map(m => m.productRef)))) {
    throw new Error('REVIEW_OUTCOME_MEMBERSHIP_DRIFT');
  }
  const bundles = products.filter(product => product.schemaId === schema);
  if (bundles.length !== 1) throw new Error('REVIEW_OUTCOME_BUNDLE_AMBIGUOUS');
  const snapshot = new SqliteSealedProductMaterialRepository(deps.db).readExact(bundles[0]!);
  if (!isWorkplaceProductionSnapshot(snapshot) || snapshot.workplaceRef !== workplaceRef
    || snapshot.expectedSchemaRef !== schema) throw new Error('REVIEW_OUTCOME_SNAPSHOT_FOREIGN');
  const artifacts = snapshot.artifacts.filter(a => a.artifactType === OUTCOME_MAP_ARTIFACT_TYPE);
  const maps: AcceptedOutcomeMap[] = [];
  const seen = new Set<number>();
  for (const member of artifacts) {
    if (seen.has(member.artifactId)) throw new Error('REVIEW_OUTCOME_DUPLICATE_ARTIFACT');
    seen.add(member.artifactId);
    const row = deps.db.prepare(
      'SELECT type,status,content_hash,accepted_hash,drift_state FROM artifacts WHERE id=?',
    ).get(member.artifactId) as {
      type: string; status: string; content_hash: string | null;
      accepted_hash: string | null; drift_state: string;
    } | undefined;
    if (!row || row.type !== OUTCOME_MAP_ARTIFACT_TYPE || !row.content_hash
      || row.content_hash !== member.contentHash
      || row.drift_state === 'drifted'
      || !['draft', 'in_review', 'accepted'].includes(row.status)
      || (row.status === 'accepted' && (row.accepted_hash !== row.content_hash || row.drift_state !== 'clean'))) {
      throw new Error('REVIEW_OUTCOME_ARTIFACT_DRIFT');
    }
    // The production content reader checks the actual file bytes against the
    // ledger hash. The sealed snapshot independently binds that same hash.
    const decoded = decodeOutcomeMap(JSON.parse(deps.readArtifactContent(member.artifactId)));
    if (!decoded.ok) throw new Error('REVIEW_OUTCOME_INVALID');
    maps.push({ artifactId: member.artifactId, contentHash: row.content_hash,
      map: decoded.value, candidateSetRef: input.candidateSetRef });
  }
  return uniqueOutcomeMapTip(maps);
}

/** Require one connected, acyclic chain, allowing its root to reference an
 * upstream artifact outside this candidate. Array order carries no authority. */
export function uniqueOutcomeMapTip(maps: readonly AcceptedOutcomeMap[]): AcceptedOutcomeMap {
  const byId = new Map(maps.map(map => [map.artifactId, map]));
  if (!maps.length || byId.size !== maps.length) throw new Error('OUTCOME_MAP_CHAIN_INVALID');
  const parents = new Set(maps.map(map => map.map.parentArtifactId).filter((id): id is number => id !== undefined));
  const tips = maps.filter(map => !parents.has(map.artifactId));
  if (tips.length !== 1) throw new Error('OUTCOME_MAP_CHAIN_AMBIGUOUS');
  const visited = new Set<number>();
  let current: AcceptedOutcomeMap | undefined = tips[0];
  while (current) {
    if (visited.has(current.artifactId)) throw new Error('OUTCOME_MAP_CHAIN_CYCLE');
    visited.add(current.artifactId);
    current = current.map.parentArtifactId === undefined ? undefined : byId.get(current.map.parentArtifactId);
  }
  if (visited.size !== maps.length) throw new Error('OUTCOME_MAP_CHAIN_DISCONNECTED');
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
