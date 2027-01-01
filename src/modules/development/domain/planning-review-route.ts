export const MAX_PLANNING_PASSES = 5;

/** A review can authorize materialization only after explicit approval. */
export function routePlanningVerdict(
  verdict: { verdict: string; findings: readonly (string | { subjectRef?: string })[] },
  workKey: string,
): 'approved' | 'scenario-revision' | 'architecture-revision-required' | 'baseline-review-required' | 'exhausted' {
  const match = /^pass-([1-9][0-9]*)$/.exec(workKey);
  const pass = match ? Number(match[1]) : NaN;
  if (!Number.isSafeInteger(pass) || pass > MAX_PLANNING_PASSES) {
    throw new Error('Invalid planning pass');
  }
  if (verdict.verdict === 'approved') return 'approved';
  // Baseline classes: frozen SRS contract defects plus lost use-case or product
  // obligations — accepted Formalization material, never planning-local repair.
  if (verdict.verdict === 'changes_requested' && verdict.findings.some(finding =>
    typeof finding !== 'string'
    && /^(srs-contract|requirements|acceptance|use-case|product)(:|$)/.test(finding.subjectRef ?? ''))) {
    // Baseline changes require an explicit stop even on the final pass.
    // This is an escalation, not authorization for another planning pass.
    return 'baseline-review-required';
  }
  if (verdict.verdict === 'changes_requested' && verdict.findings.some(finding =>
    typeof finding !== 'string' && (finding.subjectRef === 'architecture'
      || finding.subjectRef?.startsWith('architecture:')))) {
    return pass === MAX_PLANNING_PASSES ? 'exhausted' : 'architecture-revision-required';
  }
  if (verdict.verdict !== 'changes_requested' || !verdict.findings.some(finding =>
    typeof finding !== 'string' && (finding.subjectRef === 'scenario-map'
      || finding.subjectRef?.startsWith('scenario-map:')))) {
    throw new Error('Planning review does not authorize materialization or scenario revision');
  }
  return pass === MAX_PLANNING_PASSES ? 'exhausted' : 'scenario-revision';
}
