// tests/factory-e2e/adversarial-unit-probes.mjs
//
// Independent adversarial review (phase 5) — deterministic unit probes against
// the compiled dist modules. Each probe states one attack hypothesis and
// prints PASS-OF-ATTACK (the defect reproduces) or REFUTED (the guard holds).
// No product code is imported for mutation; everything is read-only.
//
//   node tests/factory-e2e/adversarial-unit-probes.mjs
//
// Probes:
//   P1 (V1 foundation)  — isRepositoryEntry's real decision surface: a
//                         root-level software entry parses as a repository
//                         path, so settlement's software classification is
//                         `entry.includes('/')` alone.
//   P2 (V4a)            — a readiness manifest with `journey: []` is refused
//                         at submission (never reaches a gate).
//   P3 (V5)             — whole-result evidence gate: empty transfers and
//                         wrong-key transfers are refused when the accepted
//                         outcome declares critical handoffs.
//   P4 (V6 mechanics)   — journeyResultsOf decodes ONLY exact `journey:<key>:
//                         <passed>:<digest>` refs, so a typo key cannot stand
//                         in for a declared key at the receipt level.
//   P5 (V1 settlement)  — the settlement policy, given declared outcomes whose
//                         entries have no '/', requires NO journey receipt:
//                         a direct settle() call with a fully forged but
//                         internally-consistent input returns `verified`.

import assert from 'node:assert/strict';
import { sha256Hex } from '../../dist/shared/canonical-json.js';
import { developmentReadinessManifestPayloadContract } from '../../dist/modules/development/application/development-check-providers.js';
import { createDevelopmentOutcomeEvidenceCheckProvider } from '../../dist/modules/development/application/development-check-providers.js';
import { journeyResultsOf } from '../../dist/modules/development/application/development-journey-check-provider.js';
import { isRepositoryEntryPath } from '../../dist/modules/development/domain/scenario-map.js';
import { ReferenceDevelopmentSettlementPolicy } from '../../dist/modules/development/domain/development-settlement-policy.js';
import {
  DEVELOPMENT_CASE_SCHEMA,
  DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA,
} from '../../dist/modules/development/domain/development-schemas.js';

let attacks = 0;
let refuted = 0;

function report(name, held, detail) {
  if (held) {
    attacks += 1;
    console.log(`CONFIRMED  ${name} — ${detail}`);
  } else {
    refuted += 1;
    console.log(`FAILED     ${name} — ${detail}`);
  }
}

// ---------------------------------------------------------------------------
// P1 (V1, post-fix regression): the ONE shared plan/settlement rule for
// "is this whole-result entry a repository path (software)".
// ---------------------------------------------------------------------------
{
  // The exact entry used by the accepted ORDER fixture of the existing
  // composition drive (tests/factory-e2e/composition-handlers.mjs:86) —
  // under the pre-fix rule (`includes('/')`) settlement classified this
  // root-level software entry as "research" while the plan scoped it as code.
  report('P1 root-level entry test.js IS software (shared rule)',
    isRepositoryEntryPath('test.js') === true,
    `isRepositoryEntryPath('test.js') -> ${isRepositoryEntryPath('test.js')}`);
  report('P1b slash entry and prose/URL entries classify exactly once',
    isRepositoryEntryPath('src/w9/shop.js') === true
      && isRepositoryEntryPath('check the segment report by hand') === false
      && isRepositoryEntryPath('npm test') === false
      && isRepositoryEntryPath('https://example.com/run-check') === false,
    `path=${isRepositoryEntryPath('src/w9/shop.js')}`
    + ` prose=${isRepositoryEntryPath('check the segment report by hand')}`
    + ` command=${isRepositoryEntryPath('npm test')}`
    + ` url=${isRepositoryEntryPath('https://example.com/run-check')}`);
}

// ---------------------------------------------------------------------------
// P2 (V4a): manifest with an empty journey section.
// ---------------------------------------------------------------------------
{
  const base = {
    schemaVersion: 'factory.development-readiness-manifest.v1',
    sourceCandidate: { schema: 'factory.integrated-source-candidate.v1', ref: 'development-integrated-source:1', hash: 'a'.repeat(64) },
    targets: [{
      key: 'primary',
      readiness: {
        kind: 'static',
        commands: { installCommand: null, testCommand: 'node tests/components.js' },
        journey: [],
      },
    }],
  };
  const errors = developmentReadinessManifestPayloadContract.validate(base);
  report('P2 journey: [] refused at submission', errors.length > 0,
    errors.length ? `errors: ${errors.join(' | ')}` : 'accepted — DEFECT');
}

// ---------------------------------------------------------------------------
// P3 (V5): whole-result evidence gate vs empty / wrong-key transfers.
// The provider is deterministic; its DB/CandidateSet ports are stubbed with
// the minimal shapes the provider reads (no engine, no real sqlite).
// ---------------------------------------------------------------------------
{
  const DIGEST = 'b'.repeat(64);
  const FROZEN = 'c'.repeat(64);
  const criticalHandoffs = ['normalized-order'];

  const metadata = JSON.stringify({
    cell_input_item: {
      key: 'verify-outcome-order-fulfilled',
      outcomeKey: 'order-fulfilled',
      outcomeCheck: { criticalHandoffs },
    },
    process_node_input: { upstream: { bindings: { candidate: { candidateHash: FROZEN } } } },
  });

  const evidenceOf = transfers => ({
    schemaVersion: DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA,
    verificationItemKey: 'verify-outcome-order-fulfilled',
    outcomeKey: 'order-fulfilled',
    candidateHash: FROZEN,
    outcome: 'passed',
    evidence: {
      summary: 'asserted whole result',
      startingInputs: ['order submitted'],
      actions: ['run the whole-result entry test.js'],
      transfers,
      finalObservation: 'fulfilment confirmation received',
      discrepancies: [],
      observations: ['ok'],
      limitations: [],
    },
  });

  const runProvider = payload => {
    const body = JSON.stringify(payload);
    const db = {
      prepare() {
        return {
          get: () => ({ payload_snapshot: body, content_hash: sha256Hex(payload), metadata }),
        };
      },
    };
    const candidateSets = {
      read: ref => ref === 'candidate-set/1/x' && ({
        role: 'author',
        workplaceRef: { processRunId: 7 },
        members: [{ productRef: { schemaId: DEVELOPMENT_OUTCOME_EVIDENCE_SCHEMA, ref: 'managed-node-submission:1', digest: sha256Hex(payload) } }],
      }),
    };
    const provider = createDevelopmentOutcomeEvidenceCheckProvider({ db, candidateSets });
    const result = provider.run({ subjectCandidateSetRef: 'candidate-set/1/x', parameters: { processRunId: 7 } });
    const outcome = typeof result === 'string' ? result : result.outcome;
    const refs = typeof result === 'string' ? [] : (result.evidenceRefs ?? []);
    const decoded = refs.flatMap(ref => {
      const token = String(ref).split('/').at(-1);
      try { return [JSON.parse(Buffer.from(token, 'base64url').toString('utf8'))]; } catch { return []; }
    });
    return { outcome, decoded };
  };

  const empty = runProvider(evidenceOf([]));
  report('P3a empty transfers refused when critical handoffs are declared',
    empty.outcome === 'failed' && empty.decoded.some(d => d.code === 'outcome-evidence-handoff-missing'),
    `outcome=${empty.outcome} codes=[${empty.decoded.map(d => d.code).join(', ')}]`);

  const wrongKey = runProvider(evidenceOf([{ handoffKey: 'some-other-handoff', observation: 'observed' }]));
  report('P3b wrong-key transfers refused',
    wrongKey.outcome === 'failed' && wrongKey.decoded.some(d => d.code === 'outcome-evidence-handoff-missing'),
    `outcome=${wrongKey.outcome} codes=[${wrongKey.decoded.map(d => d.code).join(', ')}]`);

  const exact = runProvider(evidenceOf([{ handoffKey: 'normalized-order', observation: 'observed' }]));
  report('P3c exact-handoff coverage passes the shape/lineage gate (by design; the verdict belongs to the journey)',
    exact.outcome === 'passed',
    `outcome=${exact.outcome}`);
}

// ---------------------------------------------------------------------------
// P4 (V6 mechanics): journeyResultsOf decodes exact keys only.
// ---------------------------------------------------------------------------
{
  const digest = 'd'.repeat(64);
  const refs = [`journey:order-fulfilled:passed:${digest}`, `journey:typo-key:passed:${digest}`];
  const results = journeyResultsOf(refs);
  const decoded = new Map(results.map(result => [result.outcomeKey, result.outcome]));
  report('P4 receipt decodes the exact key it was written for',
    decoded.get('order-fulfilled') === 'passed' && decoded.get('typo-key') === 'passed'
      && results.length === 2,
    `decoded keys=[${[...decoded.keys()].join(', ')}]`
    + ' — a typo key is a DISTINCT result: it cannot stand in for the declared key (settlement must require the declared one)');
}

// ---------------------------------------------------------------------------
// P5-P7 (settlement layer): direct settle() calls over one internally
// consistent, hash-consistent input; per probe only declaredOutcomes /
// outcomeEvidence / journeyReceipt vary.
// ---------------------------------------------------------------------------

/** Build a hash-consistent DevelopmentSettlementInput. */
async function buildSettlementInput() {
  // Minimal valid DevelopmentCase: every field invalidCase() reads.
  const developmentCase = {
    schemaVersion: DEVELOPMENT_CASE_SCHEMA,
    projectId: 1,
    epicId: 1,
    initiatedBy: 'operator',
    formalizationCertificate: { schema: 'factory.formalization-certificate.v1', ref: 'formalization-certificate:1', hash: 'e'.repeat(64), decision: 'formalized' },
    solutionContract: { schema: 'factory.solution-contract.v1', ref: 'formalization-solution-contract:1', hash: 'f'.repeat(64) },
    acceptanceBaselineHash: '1'.repeat(64),
    srs: { schema: 'artifact', ref: 'artifact:9', hash: '2'.repeat(64) },
    acceptanceCriteria: [{
      artifactId: 10, acceptedHash: '3'.repeat(64), implementationRequired: true,
    }],
    repositories: [{ projectRepositoryId: 1, integrationBranch: 'dev', expectedBaseCommit: '4'.repeat(40) }],
    policy: { id: 'development-policy', version: '1.0.0', requiredChangeScopes: [], contentHash: '' },
  };
  const { hashDevelopmentPolicy, hashDevelopmentTaskGraph, hashImplementationWorkset, hashIntegratedCandidate, hashAcceptanceVerification } =
    await import('../../dist/modules/development/domain/development-settlement-policy.js');
  developmentCase.policy.contentHash = hashDevelopmentPolicy(developmentCase.policy);

  // Canonical task graph with one implementation item (the assembly owner),
  // one verification.ac item and one verification.outcome item.
  const taskGraph = {
    schemaVersion: 'factory.development-task-graph.v1',
    epicId: 1,
    formalizationCertificateHash: 'e'.repeat(64),
    solutionContractHash: 'f'.repeat(64),
    acceptanceBaselineHash: '1'.repeat(64),
    srsHash: '2'.repeat(64),
    plannerSubmission: { schema: 'factory.development-task-graph-proposal.v1', ref: 'managed-node-submission:1', hash: '5'.repeat(64) },
    implementationItems: [{
      key: 'impl-10', kind: 'implementation', taskKind: 'development.code',
      executionSkill: 'saga-worker', executionMode: 'git_change', required: true,
      projectRepositoryId: 1, acceptanceCriterionIds: [10],
      dependsOnKeys: [], changeScopes: ['src/w9/shop.js'],
      assemblesOutcomeKeys: ['order-fulfilled'], suppliesHandoffKeys: [],
      criticality: 'blocker', objective: 'assemble',
    }],
    verificationItems: [
      {
        key: 'verify-10', kind: 'verification', taskKind: 'verification.ac',
        executionSkill: 'saga-worker', executionMode: 'read_only_evidence', required: true,
        projectRepositoryId: 1, acceptanceCriterionIds: [10],
        dependsOnKeys: [], changeScopes: [], criticality: 'blocker', objective: 'verify',
      },
      {
        key: 'verify-outcome-order-fulfilled', kind: 'verification', taskKind: 'verification.outcome',
        executionSkill: 'saga-verifier', executionMode: 'read_only_evidence', required: true,
        projectRepositoryId: 1, acceptanceCriterionIds: [10], outcomeKey: 'order-fulfilled',
        dependsOnKeys: [], changeScopes: [], criticality: 'blocker', objective: 'verify whole',
      },
    ],
    integrationTargets: [{
      projectRepositoryId: 1, sourceWorkItemKeys: ['impl-10'],
      targetBranch: 'dev', expectedBaseCommit: '4'.repeat(40),
    }],
  };
  taskGraph.graphHash = hashDevelopmentTaskGraph(taskGraph);

  const workset = {
    schemaVersion: 'factory.development-implementation-workset.v1',
    taskGraphHash: taskGraph.graphHash,
    results: [{
      key: 'impl-10', status: 'succeeded', taskId: 1,
      reviewedSourceCommit: '4'.repeat(40),
      result: { schema: 'factory.development-implementation-result.v1', ref: 'managed-node-submission:2', hash: '6'.repeat(64) },
      reasonCodes: [],
    }],
    complete: true, blockingItemKeys: [],
  };
  workset.worksetHash = hashImplementationWorkset(workset);

  const candidate = {
    schemaVersion: 'factory.integrated-release-candidate.v1',
    taskGraphHash: taskGraph.graphHash,
    implementationWorksetHash: workset.worksetHash,
    repositories: [{ projectRepositoryId: 1, branch: 'dev', commitSha: '7'.repeat(40), treeHash: '8'.repeat(40) }],
    buildProducts: [{ kind: 'source-tree', ref: 'project-repository:1:' + '7'.repeat(40), digest: '8'.repeat(40) }],
    integrationIntentRefs: ['receipt:1:commit:' + '7'.repeat(40)],
    frozen: true,
  };
  candidate.candidateHash = hashIntegratedCandidate(candidate);

  const verification = {
    schemaVersion: 'factory.acceptance-verification-workset.v1',
    acceptanceBaselineHash: '1'.repeat(64),
    candidateHash: candidate.candidateHash,
    evidence: [{
      verificationItemKey: 'verify-10', taskId: 2, acceptanceCriterionId: 10,
      acceptedCriterionHash: '3'.repeat(64), candidateHash: candidate.candidateHash,
      outcome: 'passed',
      evidence: { schema: 'factory.check-receipt.v1', ref: 'check-receipt:1', hash: '9'.repeat(64) },
      provider: { providerId: 1, name: 'development.verification-product-contract.v2', version: '2.0.0', category: 'deterministic_evidence', trusted: true },
    }],
    complete: true,
  };
  verification.verificationHash = hashAcceptanceVerification(verification);

  const candidateHash = candidate.candidateHash;
  return {
    overrides({ declaredOutcomes = null, outcomeEvidence = null, journeyReceipt = null, baselineError = null } = {}) {
      return {
        schemaVersion: 'factory.development-settlement-input.v1',
        developmentCase,
        taskGraph,
        implementationWorkset: workset,
        integratedCandidate: candidate,
        observedCandidateHash: candidateHash,
        acceptanceVerification: verification,
        productReferences: {
          taskGraph: { schema: 'factory.development-task-graph.v1', ref: 'development-task-graph:1', hash: taskGraph.graphHash },
          implementationWorkset: { schema: 'factory.development-implementation-workset.v1', ref: 'development-implementation-workset:1', hash: workset.worksetHash },
          integratedCandidate: { schema: 'factory.integrated-release-candidate.v1', ref: 'development-integrated-candidate:1', hash: candidateHash },
          acceptanceVerification: { schema: 'factory.acceptance-verification-workset.v1', ref: 'development-acceptance-verification:1', hash: verification.verificationHash },
        },
        openHumanGateIds: [],
        localReadinessReceipt: { candidateHash, outcome: 'passed', evidenceRefs: [] },
        outcomeEvidence: outcomeEvidence ?? [{
          verificationItemKey: 'verify-outcome-order-fulfilled',
          outcomeKey: 'order-fulfilled',
          candidateHash,
          outcome: 'passed', taskId: 3,
          evidenceRef: 'factory.development-outcome-evidence.v1:managed-node-submission:3#' + 'a'.repeat(64),
          firstUnsupportedLink: null,
        }],
        declaredOutcomes,
        baselineError,
        readinessFailure: null,
        failedEvidenceLinks: null,
        journeyReceipt,
      };
    },
    candidateHash,
  };
}

const settlement = new ReferenceDevelopmentSettlementPolicy();
const builder = await buildSettlementInput();

// P5 (design statement after the V1 fix): settlement TRUSTS the declared
// `softwareEntry` flag — a research/validation outcome is decided by the
// verifier's observed evidence alone, with no journey receipt. The flag's
// DERIVATION is pinned to the shared rule by P1: plan and settlement can no
// longer disagree about which entries are software.
{
  const input = builder.overrides({
    declaredOutcomes: [{ outcomeKey: 'order-fulfilled', softwareEntry: false }],
    journeyReceipt: null, // NO executed journey exists at all.
  });
  const outcome = settlement.settle(input);
  report('P5 a research-classified outcome is decided by the verifier evidence alone (by design; derivation pinned by P1)',
    outcome.decision === 'verified',
    `decision=${outcome.decision} reasons=[${outcome.reasonCodes.join(', ')}]`
    + ` rationale="${outcome.rationale.slice(0, 160)}"`);
}

// P6 (V1 counterpart): the SAME input with the entry classified as software
// (a slash path) — the gate must hold: blocked / outcome-journey-missing.
{
  const input = builder.overrides({
    declaredOutcomes: [{ outcomeKey: 'order-fulfilled', softwareEntry: true }],
    journeyReceipt: null,
  });
  const outcome = settlement.settle(input);
  report('P6 a slash-entry (software) outcome cannot be verified without an executed journey receipt',
    outcome.decision === 'blocked' && outcome.reasonCodes.includes('outcome-journey-missing'),
    `decision=${outcome.decision} reasons=[${outcome.reasonCodes.join(', ')}]`);
}

// P7 (V3 second line): a declared outcome with NO whole-result evidence at
// all — settlement must block naming the outcome (never verified).
{
  const input = builder.overrides({
    declaredOutcomes: [
      { outcomeKey: 'order-fulfilled', softwareEntry: true },
      { outcomeKey: 'second-outcome', softwareEntry: true },
    ],
    journeyReceipt: null,
  });
  const outcome = settlement.settle(input);
  report('P7 a declared outcome without whole-result evidence blocks by name',
    outcome.decision === 'blocked' && outcome.reasonCodes.includes('outcome-check-missing')
      && outcome.rationale.includes('second-outcome'),
    `decision=${outcome.decision} reasons=[${outcome.reasonCodes.join(', ')}]`
    + ` rationale="${outcome.rationale.slice(0, 160)}"`);
}
// P8 (V2 fix regression): an accepted baseline unreadable at settlement must
// block by name — never fall back to the plan's own items.
{
  const input = builder.overrides({
    declaredOutcomes: null,
    baselineError: 'formalization-baseline: outcome map unreadable 12',
  });
  const outcome = settlement.settle(input);
  report('P8 a baseline unreadable at settlement blocks with the named reason and the reader error',
    outcome.decision === 'blocked'
      && outcome.reasonCodes.includes('formalization-baseline-unreadable')
      && outcome.rationale.includes('outcome map unreadable 12')
      && outcome.rationale.includes('formalization-baseline'),
    `decision=${outcome.decision} reasons=[${outcome.reasonCodes.join(', ')}]`
    + ` rationale="${outcome.rationale.slice(0, 220)}"`);
}

console.log(`\nadversarial-unit-probes: ${attacks} confirmed, ${refuted} failed`);
