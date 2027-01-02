/**
 * Managed contract scope of a Formalization submission validation.
 *
 * A revision continuation run INHERITS the accepted prefix: it re-produces
 * only the owner desk's material, while the rest of the contract (PRD, FR,
 * NFR, RULE, UC and their traces) stays the parent run's accepted production.
 * A validator that reads only the run's own managed artifacts would see a
 * PARTIAL contract and reject a correct revision (`FORMALIZATION_*_INCOMPLETE`
 * for edges whose targets were never re-produced). When the run carries a
 * `revisionRequest` (written by `prepareRevisionContinuation`, read back by
 * `readRevisionRequest` in formalization-revision-installation.ts — the
 * authority for the shape), the managed contract scope therefore includes the
 * parent Formalization stage run's managed artifacts as well.
 */

/**
 * Driver-neutral database handle alias (no-sqlite-in-modules architecture
 * test — same rationale as the validators).
 */
interface DbHandle {
  prepare(sql: string): { get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] };
}

/**
 * The process runs whose managed artifact productions a validation of this
 * run's contract must see: the run itself, plus — for a revision continuation
 * — the parent Formalization run whose accepted contract this run revises.
 */
export function managedContractRunIds(db: DbHandle, processRunId: number): readonly number[] {
  const row = db.prepare('SELECT input_snapshot FROM factory_process_runs WHERE id=?')
    .get(processRunId) as { input_snapshot: string | null } | undefined;
  if (row?.input_snapshot) {
    try {
      const input = JSON.parse(row.input_snapshot) as {
        revisionRequest?: { parentLifecycleRunId?: unknown };
      };
      const parentLifecycleRunId = input.revisionRequest?.parentLifecycleRunId;
      if (typeof parentLifecycleRunId === 'number'
        && Number.isSafeInteger(parentLifecycleRunId) && parentLifecycleRunId >= 1) {
        const parent = db.prepare(
          `SELECT process_run_id FROM factory_stage_runs
            WHERE lifecycle_run_id=? AND stage_id='solution-formalization'
            ORDER BY attempt DESC, id DESC LIMIT 1`,
        ).get(parentLifecycleRunId) as { process_run_id: number | null } | undefined;
        if (parent?.process_run_id) return [processRunId, parent.process_run_id];
      }
    } catch {
      // Malformed input snapshot: fall back to run-scoped validation.
    }
  }
  return [processRunId];
}
