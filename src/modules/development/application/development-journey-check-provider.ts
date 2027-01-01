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
 * The operator's three verification cases stay distinct here (mirrors the
 * engine-level convention of local-runnability-check-provider):
 *
 *   1. executed + passed → the product is verified.
 *   2. executed and the PRODUCT failed (non-zero exit, killed on timeout) →
 *      a COMPLETED verification with a negative verdict: outcome 'failed'
 *      with a `journey:<key>:failed:<sha>` ref. Settlement routes it to the
 *      production owner (rework-required naming the assembly owner); the
 *      verifier/author is never re-dispatched to make a defective product
 *      pass.
 *   3. COULD NOT EXECUTE (subject unresolvable, malformed journey section,
 *      git archive / tar failure, command not spawnable, or the shell
 *      reporting the named program as NOT FOUND / NOT EXECUTABLE —
 *      exit 127/126 POSIX sh, 9009 cmd.exe where propagated) → outcome
 *      'error' with a technical diagnostic code — an indeterminate check.
 *      The gate yields repair_required for
 *      repairTargetRoleOnIndeterminate: 'author' (the readiness manifest
 *      author, or the substrate). Never a negative verdict against the
 *      product: nothing of the product was exercised.
 *
 * An absent journey section is NOT one of the three cases — there is nothing
 * to execute, so the receipt passes with an explicit note; settlement still
 * requires the receipt to COVER every outcome the frozen plan declares, so a
 * plan with whole-result items and no journey section blocks as
 * `outcome-journey-missing` instead of passing on assertion. The receipt is
 * replayed verbatim for the same subject only for DEFINITIVE outcomes
 * (passed/failed — a sealed CandidateSet is immutable, so a prior definitive
 * receipt IS the prior decision); an 'error' receipt is never replayed —
 * an indeterminate check may be retried.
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
        return journeyError(subjectCandidateSetRef, 'journey-subject-error', errorMessage(error));
      }
      const journey = readJourneySection(subject.manifest);
      if (!journey.ok) {
        return journeyError(subjectCandidateSetRef, 'journey-unavailable', journey.reason);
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
        const failedKeys: string[] = [];
        const timeoutKeys: string[] = [];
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
            const classification = classifyCommandError(error);
            if (classification.kind === 'not-executed') {
              // Case (3): the named program never started — either the spawn
              // itself failed (ENOENT-class, no `status`) or the shell
              // reported the program as not found / not executable
              // (exit 127/126 POSIX sh, 9009 cmd.exe where propagated).
              // Nothing of the product was exercised, so this is never a
              // verdict against the product; the readiness manifest author
              // owns the repair.
              return journeyError(subjectCandidateSetRef, 'journey-command-unavailable',
                `the journey command for outcome ${entry.outcomeKey} could not be executed`
                + ' (the named program did not run): ' + errorMessage(error));
            }
            // Case (2): the command RAN and the product failed it — a
            // completed verification with a negative verdict for this
            // outcome. Distinguish a non-zero exit from a timeout kill.
            passed = false;
            observation = (classification.kind === 'executed-timeout'
              ? `journey command for outcome ${entry.outcomeKey} was killed on timeout: `
              : `journey command for outcome ${entry.outcomeKey} exited non-zero: `)
              + errorMessage(error);
            (classification.kind === 'executed-timeout' ? timeoutKeys : failedKeys)
              .push(entry.outcomeKey);
          }
          results.push({ outcomeKey: entry.outcomeKey, outcome: passed ? 'passed' : 'failed' });
          evidenceRefs.push(`journey:${entry.outcomeKey}:${passed ? 'passed' : 'failed'}:`
            + sha256Hex({ providerDigest: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST, observation }));
        }
        const outcome = results.every(result => result.outcome === 'passed') ? 'passed' : 'failed';
        if (failedKeys.length > 0) {
          evidenceRefs.push(encodeCheckDiagnostic({
            code: 'journey-outcome-failed',
            message: 'journey command exited non-zero for: ' + failedKeys.join(', '),
          }));
        }
        if (timeoutKeys.length > 0) {
          evidenceRefs.push(encodeCheckDiagnostic({
            code: 'journey-outcome-timeout',
            message: 'journey command was killed on timeout for: ' + timeoutKeys.join(', '),
          }));
        }
        return { outcome, evidenceRefs };
      } catch (error) {
        // Case (3): the frozen tree itself could not be materialized
        // (git archive / tar failure) — an environment/substrate failure,
        // never an executed verdict against the product.
        return journeyError(subjectCandidateSetRef, 'journey-execution-error', errorMessage(error));
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  };
}

/** Exit codes the SHELL uses to report that the NAMED PROGRAM could not be
 *  run — case (3), nothing of the product was exercised:
 *   - 127 — POSIX sh convention: command not found;
 *   - 126 — POSIX sh convention: command found but not executable;
 *   - 9009 — cmd.exe ERRORLEVEL for "'x' is not recognized as an internal or
 *     external command" (visible as the process exit code when a wrapper
 *     propagates it, e.g. `exit /b 9009`).
 *  HOST EVIDENCE (measured, pinned by
 *  tests/modules/development/development-journey-check-provider.test.mjs
 *  'host evidence'): on this Windows host Node runs `shell: true` commands
 *  through `cmd.exe /d /s /c`, and an unrecognized command exits with
 *  process status 1 — cmd sets ERRORLEVEL 9009 but exits 1 — while
 *  `node missing.js` also exits 1 (from node itself). On Windows the
 *  code-level distinction between "tool absent" and "product failed" is
 *  therefore NOT achievable by exit code; the diagnostic message still
 *  carries the shell's own text. On POSIX sh hosts the 127/126 split is
 *  real. Every other numeric status remains an executed product failure
 *  (case 2). */
const SHELL_COMMAND_NOT_FOUND_STATUSES: ReadonlySet<number> = new Set([126, 127, 9009]);

/** How a thrown per-outcome command error maps onto the operator's three
 *  verification cases. Classification is by the error's SHAPE, not by
 *  guessing whether the command name exists:
 *   - numeric `status` other than the shell's not-found/not-executable
 *     codes → the process RAN and exited non-zero → case (2), an executed
 *     product failure (`journey-outcome-failed`);
 *   - `status` in SHELL_COMMAND_NOT_FOUND_STATUSES, or no status at all
 *     (e.g. `code === 'ENOENT'`, fork/spawn failure, invalid cwd) → the
 *     named program NEVER RAN → case (3), the check could not execute
 *     (`journey-command-unavailable`);
 *   - no status but `killed === true` or a `signal` → the process RAN and
 *     was killed (timeout kill sets killed+signal, status null) → case (2),
 *     an executed failure (`journey-outcome-timeout`). */
export type CommandErrorClassification =
  | { kind: 'executed-failed' }
  | { kind: 'executed-timeout' }
  | { kind: 'not-executed' };

export function classifyCommandError(error: unknown): CommandErrorClassification {
  const candidate = error as { status?: unknown; killed?: unknown; signal?: unknown } | null
    | undefined;
  if (candidate !== null && typeof candidate === 'object') {
    if (typeof candidate.status === 'number') {
      if (SHELL_COMMAND_NOT_FOUND_STATUSES.has(candidate.status)) return { kind: 'not-executed' };
      return { kind: 'executed-failed' };
    }
    if (candidate.killed === true || typeof candidate.signal === 'string') {
      return { kind: 'executed-timeout' };
    }
  }
  return { kind: 'not-executed' };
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
    // Conflicting immutable receipts are a substrate-integrity condition,
    // not a verdict on the product: indeterminate (case 3), and re-runnable
    // because error receipts are never replayed.
    return journeyError(subjectCandidateSetRef, 'journey-receipt-conflict',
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

/** Parse the manifest's optional journey section. `ok: false` is case (3) —
 *  a malformed section means the whole-result commands cannot be executed at
 *  all, so the check is indeterminate (the manifest author repairs); it is
 *  never a negative verdict against the product. */
export function readJourneySection(manifest: unknown):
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

/** Case (3): the check could not execute — an indeterminate outcome whose
 *  diagnostic names the technical cause. The gate routes this to
 *  repairTargetRoleOnIndeterminate (the readiness manifest author); it is
 *  never a negative verdict against the product and never replayed. */
function journeyError(subjectRef: string, code: string, reason: string): CheckProviderResult {
  return {
    outcome: 'error',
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
