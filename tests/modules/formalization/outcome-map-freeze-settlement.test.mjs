// Accepted-outcome-map authority: freeze gap routing, settlement binding,
// the exact-authority reader and the composition-review hook.
//
// The map is accepted material of the acceptance cell. Later readers (freeze,
// settlement, architecture review) must read it through the EXACT accepted
// CandidateSet of the producing cell — never "the latest accepted row".

import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';

const {
  createFormalizationProductionCellKernelHandlers,
} = await import(
  '../../../dist/modules/formalization/application/formalization-production-cell-installation.js'
);
const {
  readAcceptedOutcomeMapArtifact,
  readCandidateSetOutcomeMaps,
} = await import(
  '../../../dist/modules/formalization/infrastructure/read-accepted-outcome-map.js'
);
const {
  createFormalizationOutcomeDecisionsHook,
} = await import(
  '../../../dist/modules/formalization/application/outcome-decisions-hook.js'
);
const {
  FORMALIZATION_KERNEL_HANDLER_IDS,
} = await import(
  '../../../dist/modules/formalization/application/formalization-production-cell-installation.js'
);
const { sha256Hex } = await import('../../../dist/shared/canonical-json.js');

const MODULE_REF = 'solution-formalization@1.1.0';
const MAP_SCHEMA = 'factory.outcome-map.v1';

function intactMap(parentArtifactId = 2) {
  return {
    schemaVersion: MAP_SCHEMA,
    parentArtifactId,
    outcomes: [{
      key: 'checkout',
      source: { artifactId: 2, anchor: 'PRD-1:success-1', statement: 'A buyer completes checkout.' },
      beneficiary: 'buyer',
      start: { trigger: 'cart opened', authorizedInputs: ['signed-in buyer', 'cart non-empty'], assumptions: [] },
      progress: [
        {
          key: 'pay', useCaseCode: 'UC-1', actor: 'buyer',
          requires: [{ condition: 'cart non-empty', origin: 'authorized' }],
          produces: ['completed transaction'],
        },
      ],
      finish: { observable: 'receipt shown', falsifiers: ['receipt lists another cart'] },
      wholeResultCheck: {
        entry: 'cart', setup: ['signed-in buyer'], criticalHandoffs: [], expectedEnd: 'receipt',
      },
      atomicCriterionIds: [30],
    }],
    handoffs: [],
    unresolvedGaps: [],
  };
}

function mapWithGaps() {
  const map = intactMap();
  map.unresolvedGaps = [
    {
      key: 'g-human',
      outcomeKey: 'checkout',
      missing: 'legal status of the payment provider',
      owner: 'human',
      question: 'Is the provider licensed in the target market?',
    },
  ];
  return map;
}

function mapWithDeskGap() {
  const map = intactMap();
  map.outcomes[0].atomicCriterionIds = [];
  return map;
}

// ---------------------------------------------------------------------------
// Freeze.
// ---------------------------------------------------------------------------

function freezeFixture({ map, mapError } = {}) {
  const frozenPayloads = [];
  const handlers = createFormalizationProductionCellKernelHandlers({
    graph: {
      readAcceptedArtifacts: () => ({
        prd: 2, frs: [10], nfrs: [], rules: [], ucs: [20], acs: [30], srs: null,
        outcomeMaps: [9],
      }),
      readArtifactsByIds: ids => ids.map(id => ({
        id, projectId: 1, epicId: 100,
        type: id === 30 ? 'AC' : id === 20 ? 'UC' : 'OTHER',
        code: id === 30 ? 'AC-1' : id === 20 ? 'UC-1' : `X-${id}`,
        status: 'accepted', contentHash: `hash-${id}`, acceptedHash: `hash-${id}`,
        driftState: 'clean', tags: [], metadata: {},
      })),
      readAcceptanceBaselineHash: () => ({ hash: 'baseline', clean: true, dirty: [] }),
    },
    baselineRepository: {
      freeze: payload => {
        frozenPayloads.push(payload);
        return {
          record: {
            artifactRef: 'baseline:1', snapshotHash: 'snap', baselineHash: payload.baselineHash,
            payload,
          },
          replayed: false,
        };
      },
    },
    solutionContractRepository: {},
    settlementPolicy: {},
    certificateRepository: {},
    readArtifactContent: id => JSON.stringify(map ?? intactMap()),
    readAcceptedSrsRevision: () => {
      throw new Error('not used by freeze');
    },
    readAcceptedOutcomeMap: ({ candidateSetRef }) => {
      if (mapError) throw new Error(mapError);
      return { artifactId: 9, contentHash: 'map-hash', map };
    },
  });
  const freeze = handlers[FORMALIZATION_KERNEL_HANDLER_IDS.freezeBaseline];
  const ctx = {
    projectId: 1,
    epicId: 100,
    processRunId: 5,
    input: { artifactRef: 'reconciliation:1', contentHash: 'c'.repeat(64) },
    frame: {
      runInput: {},
      productions: {
        'define-acceptance-contract': {
          schema: 'factory.production-cell-output-manifest.v1',
          artifactRef: 'cell:1', contentHash: 'h', bindings: {
            final: true,
            items: [{ accepted: true, id: 'i', workKey: 'singleton',
              workplaceRef: 'workplace/5/x/y', candidateSetRef: 'candidate-set/acc',
              execution: { intentId: 1, taskId: 1, executionRef: 'exec-1' }, products: [] }],
          },
        },
      },
      receipts: {},
    },
    heartbeat: () => {},
    initiatedBy: 'test',
    nodeProducts: {},
  };
  return { freeze, ctx, frozenPayloads };
}

test('freeze seals the baseline with the accepted outcome map bound', () => {
  const { freeze, ctx, frozenPayloads } = freezeFixture({ map: intactMap() });
  const result = freeze(ctx);
  assert.equal(result.event, 'frozen');
  assert.equal(frozenPayloads.length, 1);
  assert.equal(frozenPayloads[0].outcomeMapArtifactId, 9);
  assert.equal(frozenPayloads[0].outcomeMapHash, 'map-hash');
  assert.equal(result.production.bindings.outcomeMapArtifactId, 9);
});

test('freeze pauses with the precise question for a human-owned gap', () => {
  const { freeze, ctx, frozenPayloads } = freezeFixture({ map: mapWithGaps() });
  const result = freeze(ctx);
  assert.equal(result.event, 'clarification-required');
  assert.equal(frozenPayloads.length, 0);
  const bindings = result.production.bindings;
  assert.equal(bindings.status, 'clarification-required');
  assert.equal(bindings.outcomeMapArtifactId, 9);
  assert.deepEqual(bindings.questions, [{
    key: 'g-human',
    outcomeKey: 'checkout',
    question: 'Is the provider licensed in the target market?',
  }]);
  assert.deepEqual(bindings.openGaps, [{
    key: 'g-human', outcomeKey: 'checkout',
    missing: 'legal status of the payment provider', owner: 'human',
  }]);
});

test('freeze fails closed naming the owner for a desk-owned gap', () => {
  const { freeze, ctx } = freezeFixture({ map: mapWithDeskGap() });
  const result = freeze(ctx);
  assert.equal(result.event, 'failed');
  assert.match(
    result.production.bindings.error,
    /no-atomic-criterion:checkout\(acceptance: outcome checkout owns no accepted atomic criterion\)/,
  );
});

test('freeze fails closed when the accepted map cannot be resolved', () => {
  const { freeze, ctx } = freezeFixture({ mapError: 'no accepted outcome map' });
  const result = freeze(ctx);
  assert.equal(result.event, 'failed');
  assert.match(result.production.bindings.error, /no accepted outcome map/);
});

// ---------------------------------------------------------------------------
// Settlement: the bundle claims exactly the accepted map set.
// ---------------------------------------------------------------------------

const { ReferenceFormalizationSettlementPolicy } = await import(
  '../../../dist/modules/formalization/infrastructure/sqlite-formalization-kernel.js'
);
const { canonicalJson } = await import('../../../dist/shared/canonical-json.js');
const { FORMALIZATION_SETTLEMENT_INPUT_SCHEMA } = await import(
  '../../../dist/modules/formalization/domain/formalization-schemas.js'
);

function bundleWith({ outcomeMapArtifactId, graphOutcomeMaps }) {
  const partial = {
    schemaVersion: 'factory.solution-contract-certificate.v1',
    formalizationEpicId: 100,
    prdArtifactId: 2, frArtifactIds: [10], nfrArtifactIds: [],
    ruleArtifactIds: [], ucArtifactIds: [20], acArtifactIds: [30],
    acceptanceBaselineHash: 'b'.repeat(64),
    srsArtifactId: 40,
    ...(outcomeMapArtifactId != null ? { outcomeMapArtifactId } : {}),
  };
  const bundle = { ...partial, bundleHash: sha256Hex(partial) };
  const graph = {
    readAcceptedArtifacts: () => ({
      prd: 2, frs: [10], nfrs: [], rules: [], ucs: [20], acs: [30], srs: 40,
      outcomeMaps: graphOutcomeMaps,
    }),
    readAcceptanceBaselineHash: () => ({ hash: 'b'.repeat(64), clean: true, dirty: [] }),
    findFirstTraceabilityGap: () => null,
    areTasksReady: () => ({ ready: true, blockingTaskIds: [] }),
    readOwningLifecycleRunId: () => 7,
  };
  const input = {
    schemaVersion: FORMALIZATION_SETTLEMENT_INPUT_SCHEMA,
    formalizationEpicId: 100,
    discoveryCertificateRef: 'certificate:1',
    discoveryCertificateHash: 'c'.repeat(64),
    bundle,
  };
  return { policy: new ReferenceFormalizationSettlementPolicy(), graph, input };
}

test('settlement formalizes when the bundle binds an accepted outcome map', () => {
  const { policy, graph, input } = bundleWith({
    outcomeMapArtifactId: 9,
    graphOutcomeMaps: [9],
  });
  const decision = policy.settle(graph, input, 7);
  assert.equal(decision.decision, 'formalized');
});

test('settlement rejects a bundle claiming an outcome map the graph does not accept', () => {
  const { policy, graph, input } = bundleWith({
    outcomeMapArtifactId: 99,
    graphOutcomeMaps: [9],
  });
  const decision = policy.settle(graph, input, 7);
  assert.equal(decision.decision, 'failed');
  assert.deepEqual(decision.reasonCodes, ['infrastructure-error']);
});

test('settlement rejects a bundle with no map claim while accepted maps exist', () => {
  const { policy, graph, input } = bundleWith({
    outcomeMapArtifactId: null,
    graphOutcomeMaps: [9],
  });
  const decision = policy.settle(graph, input, 7);
  assert.equal(decision.decision, 'failed');
});

// ---------------------------------------------------------------------------
// Exact-authority reader over a real SQLite fixture.
// ---------------------------------------------------------------------------

function readerFixture({ maps, candidate }) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE artifacts (
      id INTEGER PRIMARY KEY, project_id INTEGER, epic_id INTEGER, type TEXT,
      code TEXT, status TEXT, content_hash TEXT, accepted_hash TEXT,
      drift_state TEXT, tags TEXT, metadata TEXT
    );
    CREATE TABLE factory_workplace_production_revisions (
      revision_ref TEXT PRIMARY KEY, members TEXT
    );
    CREATE TABLE factory_sealed_product_materials (
      schema_id TEXT, content_digest TEXT, payload_snapshot TEXT, payload_hash TEXT,
      PRIMARY KEY (schema_id, content_digest)
    );
    CREATE TABLE factory_sealed_product_aliases (
      product_ref TEXT PRIMARY KEY, schema_id TEXT, content_digest TEXT
    );
  `);
  const mapArtifacts = maps ?? [{ id: 9, map: intactMap(), status: 'accepted' }];
  for (const entry of mapArtifacts) {
    db.prepare(
      `INSERT INTO artifacts
         (id, project_id, epic_id, type, code, status, content_hash,
          accepted_hash, drift_state, tags, metadata)
       VALUES (?, 1, 100, 'OUTCOME_MAP', ?, ?, ?, ?, 'clean', '', '')`,
    ).run(
      entry.id,
      `OUTCOME-MAP-${entry.id}`,
      entry.status,
      `map-hash-${entry.id}`,
      entry.status === 'accepted' ? `map-hash-${entry.id}` : null,
    );
  }
  // The acceptance desk snapshot: schema product member carrying the map
  // artifact rows.
  const snapshot = {
    schemaVersion: 'factory.workplace-production-snapshot.v3',
    workplaceRef: `workplace/5/${MODULE_REF}/formalization-acceptance-contract/singleton`,
    expectedSchemaRef: 'factory.formalization-acceptance-bundle.v1',
    artifacts: mapArtifacts.map(entry => ({
      artifactId: entry.id,
      artifactType: 'OUTCOME_MAP',
      artifactStatus: entry.status,
      contentHash: `map-hash-${entry.id}`,
    })),
    traces: [],
  };
  const schemaId = 'factory.formalization-acceptance-bundle.v1';
  const digest = sha256Hex(snapshot);
  db.prepare(
    'INSERT INTO factory_sealed_product_materials VALUES (?,?,?,?)',
  ).run(schemaId, digest, JSON.stringify(snapshot), digest);
  db.prepare(
    'INSERT INTO factory_sealed_product_aliases VALUES (?,?,?)',
  ).run('process-product:1', schemaId, digest);
  db.prepare(
    'INSERT INTO factory_workplace_production_revisions VALUES (?,?)',
  ).run('revision-1', JSON.stringify([{
    memberKey: `product/${encodeURIComponent(schemaId)}/0`,
    productRef: 'process-product:1',
    contentDigest: digest,
  }]));
  const deps = {
    db,
    candidateSets: { read: () => candidate ?? {
      role: 'author',
      productionRevisionRef: 'revision-1',
      workplaceRef: {
        processRunId: 5,
        moduleRef: MODULE_REF,
        productionCellId: 'formalization-acceptance-contract',
        workKey: 'singleton',
      },
    } },
    readArtifactContent: id => JSON.stringify(
      (mapArtifacts.find(entry => entry.id === id) ?? { map: {} }).map,
    ),
  };
  return { deps };
}

test('reader resolves the successor through the exact accepted candidate', () => {
  const { deps } = readerFixture({
    maps: [
      { id: 9, map: intactMap(2), status: 'accepted' },
      { id: 10, map: intactMap(9), status: 'accepted' },
    ],
  });
  const accepted = readAcceptedOutcomeMapArtifact(deps, {
    candidateSetRef: 'candidate-set/acc',
    processRunId: 5,
    moduleRef: MODULE_REF,
    productionCellId: 'formalization-acceptance-contract',
  });
  assert.equal(accepted.artifactId, 10);
  assert.equal(accepted.map.outcomes[0].key, 'checkout');
  // The lenient scan sees both revisions of the chain.
  assert.deepEqual(
    readCandidateSetOutcomeMaps(deps, { candidateSetRef: 'candidate-set/acc' })
      .map(entry => entry.artifactId),
    [9, 10],
  );
});

test('reader refuses a foreign cell, a non-accepted map and a broken chain', () => {
  const { deps } = readerFixture({
    maps: [{ id: 9, map: intactMap(), status: 'draft' }],
  });
  assert.throws(() => readAcceptedOutcomeMapArtifact(deps, {
    candidateSetRef: 'candidate-set/acc',
    processRunId: 5, moduleRef: MODULE_REF,
    productionCellId: 'formalization-acceptance-contract',
  }), /seals no accepted outcome map/);

  const foreign = readerFixture({});
  assert.throws(() => readAcceptedOutcomeMapArtifact(foreign.deps, {
    candidateSetRef: 'candidate-set/acc',
    processRunId: 6,
    moduleRef: MODULE_REF,
    productionCellId: 'formalization-acceptance-contract',
  }), /does not belong to this process run/);

  const ambiguous = readerFixture({
    maps: [
      { id: 9, map: intactMap(2), status: 'accepted' },
      { id: 10, map: intactMap(9), status: 'accepted' },
      { id: 11, map: intactMap(9), status: 'accepted' },
    ],
  });
  assert.throws(() => readAcceptedOutcomeMapArtifact(ambiguous.deps, {
    candidateSetRef: 'candidate-set/acc',
    processRunId: 5, moduleRef: MODULE_REF,
    productionCellId: 'formalization-acceptance-contract',
  }), /no single successor/);
});

// ---------------------------------------------------------------------------
// Composition-review hook.
// ---------------------------------------------------------------------------

test('hook resolves keys from the subject map, else the accepted acceptance cell', () => {
  const maps = [{ artifactId: 9, contentHash: 'h', map: intactMap() }];
  const hook = createFormalizationOutcomeDecisionsHook({
    readCandidateSetOutcomeMaps: ref =>
      ref === 'candidate-set/author' || ref === 'candidate-set/accepted' ? maps : [],
    findAcceptedAuthorCandidateSetRef: ({ processRunId, moduleRef }) =>
      processRunId === 5 && moduleRef === MODULE_REF
        ? 'candidate-set/accepted'
        : null,
  });
  // Use-case / acceptance cell: the subject's own map.
  assert.deepEqual(
    hook.expectedOutcomeKeys({
      workplaceRef: `workplace/5/${MODULE_REF}/formalization-use-cases/singleton`,
      subjectCandidateSetRef: 'candidate-set/author',
    }),
    ['checkout'],
  );
  // Architecture cell: the subject seals an SRS; keys come from the exact
  // accepted acceptance-cell head.
  assert.deepEqual(
    hook.expectedOutcomeKeys({
      workplaceRef: `workplace/5/${MODULE_REF}/formalization-architecture-contract/singleton`,
      subjectCandidateSetRef: 'candidate-set/architect',
    }),
    ['checkout'],
  );
  // Nothing available anywhere: honest indeterminacy.
  assert.equal(
    hook.expectedOutcomeKeys({
      workplaceRef: `workplace/9/${MODULE_REF}/formalization-architecture-contract/singleton`,
      subjectCandidateSetRef: 'candidate-set/architect',
    }),
    null,
  );
});

// Silence unused-symbol linting for helpers kept for readability.
void canonicalJson;
