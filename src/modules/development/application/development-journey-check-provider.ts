import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CandidateSetReaderPort } from '../../../application/ports/candidate-set-reader.js';
import type { SqlDatabasePort } from '../../../application/ports/sql-database.js';
import type {
  CheckProvider,
  CheckProviderResult,
} from '../../../process-modules/domain/workplace/gate.js';
import { encodeCheckDiagnostic } from '../../../process-modules/domain/workplace/check-diagnostic.js';
import { sha256Hex } from '../../../shared/canonical-json.js';
import {
  DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST,
  DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID,
  DEVELOPMENT_JOURNEY_CHECK_PROVIDER_VERSION,
} from './candidate-check-contracts.js';
import {
  DEVELOPMENT_READINESS_MANIFEST_SCHEMA,
  INTEGRATED_SOURCE_CANDIDATE_SCHEMA,
} from '../domain/development-schemas.js';

/**
 * Executed whole-result authority for the accepted outcomes (§6.7).
 *
 * The accepted readiness manifest may declare an optional journey section —
 * one command per outcome key. This provider runs each declared command
 * against the EXACT frozen integrated tree (content-addressed commit read by
 * identity, never a moving ref or a working checkout) and records a
 * per-outcome pass/fail result in its durable receipt:
 *
 *   journey:<outcomeKey>:<passed|failed>:<sha256(observation)>
 *
 * An absent or malformed journey section is an explicitly blocked check
 * ('failed' with journey-unavailable), never a silent pass: settlement treats
 * a missing receipt as `outcome-journey-missing` and never substitutes the
 * producer's assertion or a sum of per-AC passes. The receipt is replayed
 * verbatim for the same subject (the sealed CandidateSet is immutable), so a
 * GateRun replay never re-executes the commands.
 */
export function createDevelopmentJourneyCheckProvider(input: {
  db: SqlDatabasePort;
  candidateSets: CandidateSetReaderPort;
}): CheckProvider {
  return {
    providerId: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID,
    version: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_VERSION,
    providerDigest: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST,
    run({ subjectCandidateSetRef }) {
      const replayed = readPersistedJourneyReceipt(input.db, subjectCandidateSetRef);
      if (replayed) return replayed;
      let subject;
      try {
        subject = resolveSubject(input, subjectCandidateSetRef);
      } catch (error) {
        return journeyFailure(subjectCandidateSetRef, 'journey-subject-error', errorMessage(error));
      }
      const journey = readJourneySection(subject.manifest);
      if (!journey.ok) {
        return journeyFailure(subjectCandidateSetRef, 'journey-unavailable', journey.reason);
      }
      // No journey section declared: nothing to execute. The receipt passes
      // with an explicit note — settlement still requires the receipt to
      // COVER every outcome the frozen plan declares, so a plan with
      // whole-result items and no journey section blocks as
      // `outcome-journey-missing` instead of passing on assertion.
      if (journey.entries.length === 0) {
        return {
          outcome: 'passed',
          evidenceRefs: [encodeCheckDiagnostic({
            code: 'journey-section-absent',
            message: 'the accepted readiness manifest declares no journey section;'
              + ' no whole-result command was executed',
          })],
        };
      }
      const directory = mkdtempSync(join(tmpdir(), 'saga-development-journey-'));
      try {
        const tar = execFileSync('git', [
          '-C', subject.repositoryPath, 'archive', '--format=tar', subject.commitSha,
        ], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
        writeFileSync(join(directory, 'candidate.tar'), tar);
        execFileSync('tar', ['-xf', 'candidate.tar'], {
          cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
        });
        const results: { outcomeKey: string; outcome: 'passed' | 'failed' }[] = [];
        const evidenceRefs: string[] = [];
        for (const entry of journey.entries) {
          let passed = true;
          let observation = '';
          try {
            observation = execFileSync(entry.command, {
              cwd: directory,
              env: { ...process.env, CI: '1' },
              stdio: ['ignore', 'pipe', 'pipe'],
              timeout: 600_000,
              maxBuffer: 16 * 1024 * 1024,
              windowsHide: true,
              shell: true,
            }).toString();
          } catch (error) {
            passed = false;
            observation = errorMessage(error).slice(0, 4000);
          }
          results.push({ outcomeKey: entry.outcomeKey, outcome: passed ? 'passed' : 'failed' });
          evidenceRefs.push(`journey:${entry.outcomeKey}:${passed ? 'passed' : 'failed'}:`
            + sha256Hex({ providerDigest: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST, observation }));
        }
        const outcome = results.every(result => result.outcome === 'passed') ? 'passed' : 'failed';
        if (outcome === 'failed') {
          evidenceRefs.push(encodeCheckDiagnostic({
            code: 'journey-outcome-failed',
            message: 'journey command failed for: '
              + results.filter(result => result.outcome === 'failed')
                .map(result => result.outcomeKey).join(', '),
          }));
        }
        return { outcome, evidenceRefs };
      } catch (error) {
        return journeyFailure(subjectCandidateSetRef, 'journey-execution-error', errorMessage(error));
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  };
}

interface JourneySubject {
  repositoryPath: string;
  commitSha: string;
  treeHash: string;
  manifest: unknown;
}

interface JourneyEntry {
  outcomeKey: string;
  command: string;
}

function readPersistedJourneyReceipt(
  db: SqlDatabasePort,
  subjectCandidateSetRef: string,
): CheckProviderResult | null {
  let rows: Array<{ outcome: string; evidence_refs: string }>;
  try {
    rows = db.prepare(
      `SELECT outcome, evidence_refs
         FROM factory_check_receipts
        WHERE subject_candidate_set_ref=?
          AND provider_id=?
          AND provider_digest=?
          AND outcome IN ('passed','failed')
        ORDER BY check_receipt_ref`,
    ).all(
      subjectCandidateSetRef,
      DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID,
      DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST,
    ) as Array<{ outcome: string; evidence_refs: string }>;
  } catch {
    return null;
  }
  if (rows.length === 0) return null;
  const canonical = new Set(rows.map(row => JSON.stringify({
    outcome: row.outcome,
    evidenceRefs: JSON.parse(row.evidence_refs) as string[],
  })));
  if (canonical.size !== 1) {
    return journeyFailure(subjectCandidateSetRef, 'journey-receipt-conflict',
      `Conflicting immutable journey receipts exist for ${subjectCandidateSetRef}`);
  }
  return { outcome: rows[0]!.outcome as 'passed' | 'failed', evidenceRefs: JSON.parse(rows[0]!.evidence_refs) };
}

/** Resolve the exact frozen integrated source behind the certification
 *  candidate set: the readiness-manifest member names the sourceCandidate
 *  ProductRef; the process product row carries the sealed commit/tree. */
function resolveSubject(
  input: { db: SqlDatabasePort; candidateSets: CandidateSetReaderPort },
  candidateSetRef: string,
): JourneySubject {
  const set = input.candidateSets.read(candidateSetRef);
  if (!set || set.role !== 'author') throw new Error('journey subject is not an accepted author candidate set');
  const manifestMember = set.members.find(
    member => member.productRef.schemaId === DEVELOPMENT_READINESS_MANIFEST_SCHEMA);
  if (!manifestMember?.productRef.ref.startsWith('managed-node-submission:')) {
    throw new Error('journey subject carries no readiness manifest member');
  }
  const submissionId = Number(manifestMember.productRef.ref.slice('managed-node-submission:'.length));
  if (!Number.isSafeInteger(submissionId) || submissionId < 1) {
    throw new Error('journey subject manifest reference is malformed');
  }
  const submission = input.db.prepare(
    `SELECT payload_snapshot FROM factory_managed_node_submissions
      WHERE id=? AND process_run_id=? AND schema_version=? AND content_hash=?`,
  ).get(
    submissionId,
    set.workplaceRef.processRunId,
    DEVELOPMENT_READINESS_MANIFEST_SCHEMA,
    manifestMember.productRef.digest,
  ) as { payload_snapshot: string } | undefined;
  if (!submission) throw new Error('journey subject manifest submission is missing');
  const manifest = JSON.parse(submission.payload_snapshot) as {
    sourceCandidate?: { schema?: unknown; ref?: unknown; hash?: unknown };
  };
  const source = manifest.sourceCandidate;
  if (!source || source.schema !== INTEGRATED_SOURCE_CANDIDATE_SCHEMA
    || typeof source.ref !== 'string' || typeof source.hash !== 'string') {
    throw new Error('journey subject manifest does not bind the exact integrated source');
  }
  const product = input.db.prepare(
    `SELECT payload_snapshot
       FROM factory_process_products
      WHERE process_run_id=? AND schema_id=? AND artifact_ref=? AND product_hash=?`,
  ).get(set.workplaceRef.processRunId, INTEGRATED_SOURCE_CANDIDATE_SCHEMA, source.ref, source.hash) as
    { payload_snapshot: string } | undefined;
  if (!product) throw new Error('journey subject integrated source product is missing');
  const candidate = JSON.parse(product.payload_snapshot) as {
    repositories?: Array<{ projectRepositoryId?: unknown; commitSha?: unknown; treeHash?: unknown }>;
  };
  const repository = candidate.repositories?.[0];
  if (!repository
    || !Number.isSafeInteger(repository.projectRepositoryId)
    || typeof repository.commitSha !== 'string'
    || typeof repository.treeHash !== 'string') {
    throw new Error('journey subject candidate repository snapshot is invalid');
  }
  const binding = input.db.prepare(
    'SELECT local_path FROM project_repositories WHERE id=?',
  ).get(repository.projectRepositoryId) as { local_path: string | null } | undefined;
  if (!binding?.local_path) throw new Error('journey subject repository is not provisioned');
  verifyExactObjectAuthority(binding.local_path, repository.commitSha, repository.treeHash);
  return {
    repositoryPath: binding.local_path,
    commitSha: repository.commitSha,
    treeHash: repository.treeHash,
    manifest,
  };
}

function readJourneySection(manifest: unknown):
  { ok: true; entries: JourneyEntry[] } | { ok: false; reason: string } {
  const targets = (manifest as { targets?: unknown }).targets;
  const readiness = Array.isArray(targets) && targets.length === 1
    ? (targets[0] as { readiness?: unknown })?.readiness
    : undefined;
  const journey = (readiness as { journey?: unknown } | undefined)?.journey;
  if (journey === undefined) return { ok: true, entries: [] };
  if (!Array.isArray(journey) || journey.length === 0
    || !journey.every(entry => entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      && typeof (entry as { outcomeKey?: unknown }).outcomeKey === 'string'
      && (entry as { outcomeKey?: string }).outcomeKey!.trim() !== ''
      && typeof (entry as { command?: unknown }).command === 'string'
      && (entry as { command?: string }).command!.trim() !== '')) {
    return { ok: false, reason: 'the accepted readiness manifest journey section must be an array of { outcomeKey, command }' };
  }
  const seen = new Set<string>();
  const entries: JourneyEntry[] = [];
  for (const entry of journey as Array<{ outcomeKey: string; command: string }>) {
    if (seen.has(entry.outcomeKey)) {
      return { ok: false, reason: `the journey section repeats outcome ${entry.outcomeKey}` };
    }
    seen.add(entry.outcomeKey);
    entries.push({ outcomeKey: entry.outcomeKey, command: entry.command });
  }
  return { ok: true, entries };
}

function journeyFailure(subjectRef: string, code: string, reason: string): CheckProviderResult {
  return {
    outcome: 'failed',
    evidenceRefs: [encodeCheckDiagnostic({ code, message: reason.slice(0, 4000), subjectRef })],
  };
}

/** ADR-053 / LR-02 discipline: the proof binds to the immutable commit+tree
 *  object ids sealed in the candidate — never a ref, tip or working tree. */
function verifyExactObjectAuthority(repositoryPath: string, commitSha: string, treeHash: string): void {
  const OBJECT_ID = /^[a-f0-9]{40}$/u;
  if (!OBJECT_ID.test(commitSha) || !OBJECT_ID.test(treeHash)) {
    throw new Error('journey authority is not content-addressed');
  }
  const commitType = gitType(repositoryPath, commitSha);
  if (commitType !== 'commit') throw new Error('journey commit object is missing or not a commit');
  const treeType = gitType(repositoryPath, treeHash);
  if (treeType !== 'tree') throw new Error('journey tree object is missing or not a tree');
  const observedTree = git(repositoryPath, ['rev-parse', `${commitSha}^{tree}`]);
  if (observedTree !== treeHash) throw new Error('journey commit does not bind the sealed tree');
}

function gitType(repositoryPath: string, objectSha: string): string | null {
  try {
    return git(repositoryPath, ['cat-file', '-t', objectSha]);
  } catch {
    return null;
  }
}

function git(repositoryPath: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', repositoryPath, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Parse the per-outcome results encoded in a journey receipt's evidence refs. */
export function journeyResultsOf(evidenceRefs: readonly string[]): {
  outcomeKey: string;
  outcome: 'passed' | 'failed';
}[] {
  return evidenceRefs.flatMap(ref => {
    const match = /^journey:([^:]+):(passed|failed):[a-f0-9]{64}$/.exec(ref);
    return match ? [{ outcomeKey: match[1]!, outcome: match[2] as 'passed' | 'failed' }] : [];
  });
}
