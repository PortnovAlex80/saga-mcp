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
 *      git archive / tar failure, or the DECLARED COMMAND cannot run) →
 *      outcome 'error' with a technical diagnostic code — an indeterminate
 *      check. The declared command is checked BEFORE execution: the first
 *      token is probed through the same shell (`where <token>` on win32,
 *      `command -v <token>` elsewhere); a program that does not resolve is
 *      journey-command-unavailable — nothing of the product was exercised,
 *      the readiness manifest author (or the substrate) owns the repair,
 *      and the gate yields repair_required for
 *      repairTargetRoleOnIndeterminate: 'author'. The probe is FAIL-OPEN:
 *      it is skipped (and the command executed, classified afterwards by
 *      exit code — see classifyCommandError) whenever the command carries
 *      shell operators/expansions, names a shell builtin/keyword, or the
 *      probe itself cannot run; a missed detection then still surfaces as
 *      the shell's not-found exit (127/126 POSIX sh, 9009 cmd.exe where
 *      propagated). Never a negative verdict against the product.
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
        const executedFailures: {
          outcomeKey: string;
          command: string;
          timeout: boolean;
          excerpt: string;
        }[] = [];
        for (const entry of journey.entries) {
          // Case (3) BEFORE execution: a declared command whose named
          // program does not resolve in this environment (the certifier's
          // typo, a tool that is not installed) never runs — the fail-open
          // rules of planProgramProbe/programExists keep this from ever
          // blocking a command that could run.
          const probe = planProgramProbe(entry.command);
          if (probe.kind === 'probe' && !programExists(probe.program, directory)) {
            return journeyError(subjectCandidateSetRef, 'journey-command-unavailable',
              `the journey command for outcome ${entry.outcomeKey} names program '${probe.program}',`
              + ' which does not exist in this environment; nothing of the product was executed'
              + ` (command: ${entry.command.slice(0, 200)})`);
          }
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
              // Case (3) fallback (the probe was skipped fail-open, or the
              // program vanished between probe and execution): the shell
              // itself reported the program as not found / not executable
              // (exit 127/126 POSIX sh, 9009 cmd.exe where propagated), or
              // the spawn failed outright (ENOENT-class). Nothing of the
              // product was exercised, so this is never a verdict against
              // the product; the readiness manifest author owns the repair.
              return journeyError(subjectCandidateSetRef, 'journey-command-unavailable',
                `the journey command for outcome ${entry.outcomeKey} could not be executed`
                + ' (the named program did not run): ' + errorMessage(error));
            }
            // Case (2): the command RAN and the product failed it — a
            // completed verification with a negative verdict for this
            // outcome. The sha ref stays the content-addressed identity;
            // the diagnostic next to it carries the reason.
            passed = false;
            observation = (classification.kind === 'executed-timeout'
              ? `journey command for outcome ${entry.outcomeKey} was killed on timeout: `
              : `journey command for outcome ${entry.outcomeKey} exited non-zero: `)
              + errorMessage(error);
            executedFailures.push({
              outcomeKey: entry.outcomeKey,
              command: entry.command,
              timeout: classification.kind === 'executed-timeout',
              excerpt: outputExcerpt(error),
            });
          }
          results.push({ outcomeKey: entry.outcomeKey, outcome: passed ? 'passed' : 'failed' });
          evidenceRefs.push(`journey:${entry.outcomeKey}:${passed ? 'passed' : 'failed'}:`
            + sha256Hex({ providerDigest: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST, observation }));
        }
        const outcome = results.every(result => result.outcome === 'passed') ? 'passed' : 'failed';
        // One actionable diagnostic per executed failure: outcome key,
        // command and a bounded stdout+stderr excerpt — the rework desk
        // gets the reason, not just the hash.
        for (const failure of executedFailures) {
          const message = `outcome ${failure.outcomeKey}: the journey command `
            + (failure.timeout ? 'was killed on timeout' : 'exited non-zero')
            + ` (command: ${failure.command.slice(0, 200)}); output: ${failure.excerpt}`;
          evidenceRefs.push(encodeCheckDiagnostic({
            code: failure.timeout ? 'journey-outcome-timeout' : 'journey-outcome-failed',
            message: message.slice(0, 4000),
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

/** The named-program pre-resolution (case 3 BEFORE execution). Decides
 *  whether the first token of a journey command may be probed for existence:
 *   - probe — a plain program token: resolve it through the same shell
 *     (`programExists`) before executing anything;
 *   - skip — execute as today and classify by exit code. Fail-open by
 *     design: the probe must never create a false "unavailable", so any
 *     command carrying shell operators/expansions (`&`, `|`, `<`, `>`, `;`,
 *     `$`, backtick, `%` — compound commands, pipes, redirections,
 *     substitution) or naming a shell builtin/keyword in its first token
 *     bypasses the probe entirely. */
export type ProgramProbePlan =
  | { kind: 'probe'; program: string }
  | { kind: 'skip' };

const SHELL_META_CHARACTERS = /[&|<>;$`%]/u;

const SHELL_BUILTIN_KEYWORDS: ReadonlySet<string> = new Set([
  'cd', 'set', 'export', 'env', 'exit', 'echo', 'if', 'for', 'call', 'source', '.',
]);

export function planProgramProbe(command: string): ProgramProbePlan {
  const trimmed = command.trim();
  if (SHELL_META_CHARACTERS.test(trimmed)) return { kind: 'skip' };
  const program = trimmed.split(/\s+/u)[0] ?? '';
  if (program === '' || SHELL_BUILTIN_KEYWORDS.has(program.toLowerCase())) return { kind: 'skip' };
  return { kind: 'probe', program };
}

/** Resolve the named program the way the executed command would be: `where`
 *  on win32 (searches the command's working directory and PATH), the POSIX
 *  `command -v` builtin elsewhere. Returns true when the program resolved,
 *  or when the probe itself could not run (fail-open: an unavailable probe
 *  must never become an unavailable check) — only a probe that RAN and
 *  answered "not found" is authoritative (case 3). */
function programExists(program: string, workingDirectory: string): boolean {
  try {
    if (process.platform === 'win32') {
      execFileSync('where', [program], {
        cwd: workingDirectory,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: 15_000,
      });
      return true;
    }
    const quoted = `'${program.replace(/'/gu, `'\\''`)}'`;
    execFileSync('sh', ['-c', `command -v ${quoted}`], {
      cwd: workingDirectory,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15_000,
    });
    return true;
  } catch (error) {
    const candidate = error as { status?: unknown } | null | undefined;
    if (candidate !== null && typeof candidate === 'object'
      && typeof candidate.status === 'number') {
      return false;
    }
    return true;
  }
}

/** Exit codes a shell uses to report, AFTER an execution attempt, that the
 *  named program could not be run — the SECOND line of defense behind the
 *  planProgramProbe pre-resolution (the probe catches them before anything
 *  runs; they surface here only when the probe was skipped fail-open or the
 *  program vanished between probe and execution):
 *   - 127 — POSIX sh convention: command not found;
 *   - 126 — POSIX sh convention: command found but not executable;
 *   - 9009 — cmd.exe ERRORLEVEL for "'x' is not recognized as an internal
 *     or external command" (visible as the process exit code when a wrapper
 *     propagates it, e.g. `exit /b 9009`; cmd.exe itself exits 1 for
 *     unrecognized commands — measured and pinned by the suite's 'host
 *     evidence' test).
 *  Every other numeric status is an executed product failure (case 2). */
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

/** Bounded, human-readable excerpt of a failed command's stdout+stderr for
 *  the rework desk (the sha ref stays the content-addressed identity; this
 *  is the reason next to it). Whitespace collapsed, at most 1000 chars. */
function outputExcerpt(error: unknown, limit = 1000): string {
  const candidate = error as { stdout?: unknown; stderr?: unknown } | null | undefined;
  const collapsed = [candidate?.stdout, candidate?.stderr]
    .filter((value): value is Buffer | string => Buffer.isBuffer(value) || typeof value === 'string')
    .map(value => Buffer.isBuffer(value) ? value.toString('utf8') : value)
    .join('\n')
    .replace(/\s+/gu, ' ')
    .trim();
  if (collapsed === '') return '(no output captured)';
  return collapsed.length > limit ? `${collapsed.slice(0, limit)}…[truncated]` : collapsed;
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
