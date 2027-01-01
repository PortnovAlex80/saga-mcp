import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

// T16 — package version pinning. A new order must see the 1.8.0 cards
// (whole-result verification, executed journey, specific-source scenario
// rules, composition review), and a store with a prior pinned order must stay
// reproducible: the previous contract generations remain exactly resolvable,
// and a 1.7.0-pinned run meeting the 1.8.0 package stops explicitly through
// the resume-compatibility policy instead of silently resuming.

import { installWorkshopPayloadContracts, WORKSHOP_PAYLOAD_CONTRACTS } from '../../dist/process-modules/application/workshop-capability-manifest.js';
import { scenarioMapPayloadContract, scenarioMapPayloadContractV1, developmentReviewVerdictPayloadContract, developmentReviewVerdictPayloadContractV1_1 } from '../../dist/modules/development/application/development-check-providers.js';
import { developmentPackageManifest } from '../../dist/process-modules/modules/development/package/manifest.js';
import { developmentProcessModule } from '../../dist/process-modules/modules/development/development-process-module.js';
import { DEVELOPMENT_PROCESS_MODULE_REF } from '../../dist/process-modules/lifecycles/product-delivery-module-contracts.js';
import {
  classifyResumeCompatibility,
  extractContractSurface,
} from '../../dist/process-modules/installation/domain/resume-compatibility-policy.js';

installWorkshopPayloadContracts();

const RESOURCE_ROOT = 'src/process-modules/modules/development/package/resources';
const readResource = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('a new order installs solution-development@1.8.0 with the whole-result cards', () => {
  assert.equal(developmentPackageManifest.definition.identity.version, '1.8.0');
  assert.equal(DEVELOPMENT_PROCESS_MODULE_REF.version, '1.8.0');
  // The frozen flow carries the whole-result fan-out and the executed journey
  // authority on the readiness gate.
  const nodeIds = developmentProcessModule.flow.nodes.map(node => node.id);
  assert.ok(nodeIds.includes('verify-outcomes'), 'verify-outcomes cell must be pinned');
  const readinessCell = developmentProcessModule.flow.nodes
    .find(node => node.id === 'certify-product-readiness').cellDefinition;
  const planChecks = readinessCell.authorGate.checkPlan.entries.map(entry => entry.check.providerId);
  assert.ok(planChecks.includes('factory.local-runnability.v1'));
  assert.ok(planChecks.includes('factory.development-journey.v1'), 'journey provider must be pinned');
  const outcomeCell = developmentProcessModule.flow.nodes
    .find(node => node.id === 'verify-outcomes').cellDefinition;
  assert.equal(outcomeCell.productContracts[0].schemaRef, 'factory.development-outcome-evidence.v1');
  assert.equal(outcomeCell.author.skillRef, 'development-outcome-verifier');
  // The materialized resources exist and carry the new professional content.
  const pinnedPaths = developmentPackageManifest.resourceIndex.map(entry => entry.path);
  for (const path of pinnedPaths) assert.ok(readResource(path).length > 0, path);
  assert.ok(pinnedPaths.includes(`${RESOURCE_ROOT}/skills/saga-outcome-verifier/SKILL.md`));
  assert.match(readResource(`${RESOURCE_ROOT}/skills/saga-planner/SKILL.md`), /assemblesOutcomeKeys/);
  assert.match(readResource(`${RESOURCE_ROOT}/skills/saga-scenario-analyst/SKILL.md`), /outcomeKey/);
  assert.match(readResource(`${RESOURCE_ROOT}/skills/saga-planning-reviewer/SKILL.md`), /outcome_decisions/);
  assert.match(readResource(`${RESOURCE_ROOT}/skills/saga-readiness-certifier/SKILL.md`), /journey/);
  assert.match(readResource(`${RESOURCE_ROOT}/skills/saga-outcome-verifier/SKILL.md`), /critical handoff/);
});

test('the pinned scenario-map contract resolves exactly for both generations', () => {
  assert.equal(scenarioMapPayloadContract.version, '1.1.0');
  assert.equal(scenarioMapPayloadContractV1.version, '1.0.0');
  const newStyle = {
    schemaVersion: 'factory.scenario-map.v1',
    steps: [{ key: 'k', scenario: 's', action: 'a', expected: 'e', participants: ['u'],
      acceptanceCriterionIds: [1], outcomeKey: 'result-a', handoffKeys: ['h-1'] }],
  };
  const legacy = {
    schemaVersion: 'factory.scenario-map.v1',
    steps: [{ key: 'k', scenario: 's', action: 'a', expected: 'e', participants: ['u'],
      acceptanceCriterionIds: [1] }],
  };
  const pinned = (contract, payload) => contract.validate(payload);
  // Both generations remain registered under their exact pinned identities in
  // the workshop contract set.
  for (const contract of [scenarioMapPayloadContract, scenarioMapPayloadContractV1]) {
    assert.ok(WORKSHOP_PAYLOAD_CONTRACTS.some(entry =>
      entry.contractId === contract.contractId
      && entry.version === contract.version
      && entry.contractDigest === contract.contractDigest), contract.version);
  }
  assert.deepEqual(pinned(scenarioMapPayloadContract, newStyle), []);
  assert.deepEqual(pinned(scenarioMapPayloadContractV1, legacy), []);
  // The new fields are optional: a legacy payload stays valid under 1.1.0 too,
  // so a replayed old product decodes against the new package.
  assert.deepEqual(pinned(scenarioMapPayloadContract, legacy), []);
});

test('the prior development verdict contract stays registered so a pinned 1.7.0 order is reproducible', () => {
  assert.equal(developmentReviewVerdictPayloadContract.version, '1.2.0');
  assert.equal(developmentReviewVerdictPayloadContractV1_1.version, '1.1.0');
  const verdict = {
    subject_candidate_set_ref: 'candidate-set/author',
    verdict: 'approved',
    findings: [],
  };
  assert.deepEqual(developmentReviewVerdictPayloadContractV1_1.validate(verdict), []);
  assert.deepEqual(developmentReviewVerdictPayloadContract.validate(verdict), []);
  // The 1.2.0 extension validates the composition-review decisions.
  assert.deepEqual(developmentReviewVerdictPayloadContract.validate({
    ...verdict,
    outcome_decisions: [{ outcome_key: 'result-a', decision: 'reconstructable', grounds: 'g' }],
  }), []);
  assert.ok(developmentReviewVerdictPayloadContract.validate({
    ...verdict,
    outcome_decisions: [{ outcome_key: 'result-a' }],
  }).length > 0);
});

test('a prior pinned 1.7.0 order stops explicitly against the 1.8.0 package', () => {
  const fresh = extractContractSurface(developmentPackageManifest);
  assert.equal(fresh.moduleVersion, '1.8.0');
  const pinnedRecord = {
    name: 'solution-development',
    version: '1.7.0',
    manifestSnapshot: {
      inputContractRef: { schemaId: 'factory.development-case.v1' },
      outputContractRef: { schemaId: 'factory.verified-integration-bundle.v1' },
      handlerRefs: developmentPackageManifest.handlerRefs.map(ref => ({ logicalId: ref.logicalId })),
    },
  };
  const verdict = classifyResumeCompatibility(
    pinnedRecord,
    'new-package-digest',
    developmentPackageManifest,
  );
  // The module version is part of the contract surface: a 1.7.0-pinned run
  // never silently resumes on the 1.8.0 package — the operator decision is
  // explicit.
  assert.equal(verdict.outcome, 'incompatible');
  assert.match(verdict.reason, /1\.7\.0|version|contract/i);
});
