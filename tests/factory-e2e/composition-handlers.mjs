// tests/factory-e2e/composition-handlers.mjs
//
// Whole-result composition handlers over the REAL lifecycle (Discovery →
// Formalization → Development). Only worker inference is scripted; every
// product is submitted through the same production tool handlers as the
// happy path, and the Development side derives its plan from the outcome map
// of the REAL Formalization certificate (never from a hand-made fixture).
//
// The fixture describes ONE outcome reached through TWO steps joined by a
// critical handoff, so two implementations that are indistinguishable by
// component checks can be told apart by the executed whole-result journey:
//
//   connected     — the consumer step receives the handoff; the journey passes.
//   disconnected  — every component is correct in isolation (component checks
//                   AND the readiness test pass), but the handoff is never
//                   made; the executed journey fails and the result is NOT
//                   verified, whatever the verifier asserts.
//
// Handler maps are built per mode so one file serves every composition proof.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { readAcceptedCoverage } from '../../dist/modules/development/application/development-accepted-coverage.js';
import {
  DEV, FRM, W9_HAPPY_HANDLERS,
  addTrace, artifactHash, done, findAcceptedArtifacts, findObject, git, sha256, taskScope, writeRepoFile,
} from './w9-happy-handlers.mjs';

export { DEV, FRM };

const FORMALIZATION_REVIEWED_NODES = [
  'define-product-contract', 'model-use-cases', 'define-acceptance-contract', 'reconcile-what', 'define-architecture-contract',
];

// ---------------------------------------------------------------------------
// Fixtures: professional content of one workshop chain.
// ---------------------------------------------------------------------------

/** A shop: the customer's order becomes a confirmation through one handoff. */
export const ORDER_FULFILMENT = Object.freeze({
  idea: 'A shop where a customer submits an order and receives a fulfilment confirmation',
  prd: '# Product Requirements\n\n## Success and quality\n\n'
    + '- Success: a customer submits an order and receives a fulfilment confirmation for every submitted item.\n',
  frs: [
    { code: 'FR-1', title: 'Accept order', body: '# FR-1 — Accept order\n\nThe shop accepts a submitted order and normalizes its items.\n' },
    { code: 'FR-2', title: 'Fulfil order', body: '# FR-2 — Fulfil order\n\nThe shop fulfils a normalized order and issues a confirmation.\n' },
  ],
  ucs: [
    { code: 'UC-1', title: 'Submit order', covers: 'FR-1',
      body: '# UC-1 — Submit order\n\nA customer submits an order; the shop normalizes it and holds the normalized order for fulfilment.\n' },
    { code: 'UC-2', title: 'Receive confirmation', covers: 'FR-2',
      body: '# UC-2 — Receive confirmation\n\nThe shop fulfils the normalized order and the customer receives a confirmation for every item.\n' },
  ],
  acs: [
    { code: 'AC-1', title: 'Order Normalized', fr: 'FR-1', ucs: ['UC-1'],
      invariant: 'A submitted order is normalized without losing an item' },
    // The accepted criterion is weaker than the outcome it must decide: it
    // never states that the confirmation lists EVERY submitted item, so the
    // outcome's falsifier has no atomic criterion. Formalization's gates are
    // structural and let it through; the Development planning reviewer's
    // reconstruction is the first desk that can see it (mode `baseline-defect`).
    { code: 'AC-2', title: 'Confirmation Issued', fr: 'FR-2', ucs: ['UC-2'],
      invariant: 'A normalized order yields a confirmation',
      repair: 'A normalized order yields a confirmation listing every submitted item' },
  ],
  outcome: {
    key: 'order-fulfilled',
    statement: 'Success: a customer submits an order and receives a fulfilment confirmation for every submitted item.',
    beneficiary: 'customer',
    start: { trigger: 'order submitted', authorizedInputs: ['order submitted'] },
    progress: [
      { key: 'accept-order', useCaseCode: 'UC-1', actor: 'customer',
        requires: [{ condition: 'order submitted', origin: 'authorized' }], produces: ['normalized order'] },
      { key: 'fulfil-order', useCaseCode: 'UC-2', actor: 'shop',
        requires: [{ condition: 'normalized order', origin: 'supplied', supplierStepKey: 'accept-order' }],
        produces: ['fulfilment confirmation'] },
    ],
    finish: {
      observable: 'fulfilment confirmation received',
      falsifiers: ['no confirmation is received', 'the confirmation omits a submitted item'],
    },
    wholeResultCheck: {
      entry: 'test.js', setup: ['order submitted'], criticalHandoffs: ['normalized-order'],
      expectedEnd: 'fulfilment confirmation received',
    },
    handoffs: [{
      id: 'normalized-order', fromStepKey: 'accept-order', toStepKey: 'fulfil-order',
      transfers: 'the normalized order (every submitted item with its quantity)',
      compatibility: 'item identity and quantity are preserved exactly',
    }],
  },
  /** The code desk's content per acceptance criterion; the assembly owner
   *  writes the whole-result entry and the component-level readiness test. */
  assembly: 'AC-2',
  readinessTestCommand: 'node tests/components.js',
  journeyCommand: 'node test.js',
  files: {
    'AC-1': () => ({
      'src/w9/order.js': [
        "// AC-1 — accept and normalize a submitted order (supplier of the handoff 'normalized-order')",
        "'use strict';",
        'function submit(rawOrder) {',
        '  return {',
        '    id: rawOrder.id,',
        "    items: rawOrder.items.map(item => ({ sku: String(item.sku).trim().toUpperCase(), qty: Number(item.qty) })),",
        '  };',
        '}',
        'module.exports = { submit };',
        '',
      ].join('\n'),
    }),
    'AC-2': mode => ({
      'src/w9/fulfil.js': [
        "// AC-2 — fulfil a normalized order and issue a confirmation (consumer of the handoff 'normalized-order')",
        "'use strict';",
        'function fulfil(normalizedOrder) {',
        '  return {',
        '    orderId: normalizedOrder.id,',
        "    status: 'confirmed',",
        "    items: normalizedOrder.items.map(item => item.sku + ' x' + item.qty),",
        '  };',
        '}',
        'module.exports = { fulfil };',
        '',
      ].join('\n'),
      'src/w9/shop.js': mode === 'disconnected' || mode === 'asserted-pass' ? [
        "// Assembly of the outcome 'order-fulfilled' — DISCONNECTED variant",
        "'use strict';",
        "const order = require('./order');",
        'function checkout(rawOrder) {',
        '  const normalizedOrder = order.submit(rawOrder); // accept-order',
        '  return normalizedOrder; // the handoff to fulfil-order is never made',
        '}',
        'module.exports = { checkout };',
        '',
      ].join('\n') : [
        "// Assembly of the outcome 'order-fulfilled': the customer's start reaches the expected end",
        "// through the critical handoff 'normalized-order'.",
        "'use strict';",
        "const order = require('./order');",
        "const fulfil = require('./fulfil');",
        'function checkout(rawOrder) {',
        '  const normalizedOrder = order.submit(rawOrder); // accept-order produces the handoff',
        '  return fulfil.fulfil(normalizedOrder); // fulfil-order consumes it',
        '}',
        'module.exports = { checkout };',
        '',
      ].join('\n'),
      // The whole-result journey: written from the outcome map (authorized
      // start → expected end), identical in every variant.
      'test.js': [
        "// Whole-result journey of outcome 'order-fulfilled'",
        "'use strict';",
        "const { checkout } = require('./src/w9/shop');",
        "const confirmation = checkout({ id: 7, items: [{ sku: ' tea ', qty: 2 }, { sku: 'mug', qty: 1 }] });",
        "const received = Boolean(confirmation) && confirmation.status === 'confirmed'",
        "  && confirmation.items.length === 2 && confirmation.items[0] === 'TEA x2' && confirmation.items[1] === 'MUG x1';",
        "if (!received) {",
        "  console.error('journey failed: fulfilment confirmation not received; observed ' + JSON.stringify(confirmation));",
        '  process.exit(1);',
        '}',
        "console.log('journey passed: fulfilment confirmation received');",
        '',
      ].join('\n'),
      // Component-level readiness test: each component in isolation.
      'tests/components.js': [
        '// Component checks (readiness): every component correct in isolation.',
        "'use strict';",
        "const order = require('../src/w9/order');",
        "const fulfil = require('../src/w9/fulfil');",
        "const normalized = order.submit({ id: 1, items: [{ sku: ' tea ', qty: 2 }] });",
        "if (normalized.items[0].sku !== 'TEA' || normalized.items[0].qty !== 2) { console.error('AC-1 failed'); process.exit(1); }",
        "const confirmation = fulfil.fulfil({ id: 1, items: [{ sku: 'TEA', qty: 2 }] });",
        "if (confirmation.status !== 'confirmed' || confirmation.items[0] !== 'TEA x2') { console.error('AC-2 failed'); process.exit(1); }",
        "console.log('components passed');",
        '',
      ].join('\n'),
    }),
  },
  /** Per-criterion component checks, executed by the verifier against the
   *  frozen tree. They pass in BOTH variants: a disconnected result is made
   *  of correct components. */
  componentChecks: {
    'AC-1': "const o = require('./src/w9/order').submit({ id: 1, items: [{ sku: ' tea ', qty: 2 }, { sku: 'mug', qty: 1 }] });"
      + " if (o.items.length !== 2 || o.items[0].sku !== 'TEA' || o.items[0].qty !== 2) { console.error('AC-1'); process.exit(1); }"
      + " console.log('AC-1: submitted order normalized without losing an item');",
    'AC-2': "const c = require('./src/w9/fulfil').fulfil({ id: 1, items: [{ sku: 'TEA', qty: 2 }, { sku: 'MUG', qty: 1 }] });"
      + " if (c.status !== 'confirmed' || c.items.join(',') !== 'TEA x2,MUG x1') { console.error('AC-2'); process.exit(1); }"
      + " console.log('AC-2: normalized order yields a confirmation listing every item');",
  },
});

/** A market research deliverable — NOT software: the product is a report a
 *  decision maker can defend. The same workshops, the same outcome map, the
 *  same critical handoff (clean dataset → segment analysis) and the same
 *  executed whole-result check (a validator that recomputes every figure in
 *  the report from the dataset). No software-specific concept is required:
 *  the "implementation" desks write data, analysis and a report. */
export const MARKET_RESEARCH = Object.freeze({
  idea: 'Market research: segment sizes a decision maker can defend',
  srsModule: 'analysis',
  srsFiles: ['data/', 'analysis/', 'report/', 'check-report.js'],
  prd: '# Research Brief\n\n## Success and quality\n\n'
    + '- Success: a decision maker reads the segment report and can defend every segment size with the underlying dataset.\n',
  frs: [
    { code: 'FR-1', title: 'Collect responses', body: '# FR-1 — Collect responses\n\nThe survey is fielded and every response is labeled with a segment.\n' },
    { code: 'FR-2', title: 'Analyze segments', body: '# FR-2 — Analyze segments\n\nSegment sizes are computed from the cleaned dataset and reported.\n' },
  ],
  ucs: [
    { code: 'UC-1', title: 'Field the survey', covers: 'FR-1',
      body: '# UC-1 — Field the survey\n\nThe analyst fields the survey and produces the clean dataset of labeled responses.\n' },
    { code: 'UC-2', title: 'Brief the decision maker', covers: 'FR-2',
      body: '# UC-2 — Brief the decision maker\n\nThe analyst computes segment sizes from the clean dataset and the decision maker receives the segment report.\n' },
  ],
  acs: [
    { code: 'AC-1', title: 'Dataset Clean', fr: 'FR-1', ucs: ['UC-1'],
      invariant: 'Every response carries a segment label and a valid answer' },
    { code: 'AC-2', title: 'Report Consistent', fr: 'FR-2', ucs: ['UC-2'],
      invariant: 'Every segment size is stated in the report',
      repair: 'Every segment size in the report equals the count in the clean dataset' },
  ],
  outcome: {
    key: 'sizes-defensible',
    statement: 'Success: a decision maker reads the segment report and can defend every segment size with the underlying dataset.',
    beneficiary: 'decision maker',
    start: { trigger: 'survey fielded', authorizedInputs: ['survey fielded'] },
    progress: [
      { key: 'collect-responses', useCaseCode: 'UC-1', actor: 'analyst',
        requires: [{ condition: 'survey fielded', origin: 'authorized' }], produces: ['clean dataset'] },
      { key: 'analyze-segments', useCaseCode: 'UC-2', actor: 'analyst',
        requires: [{ condition: 'clean dataset', origin: 'supplied', supplierStepKey: 'collect-responses' }],
        produces: ['segment report'] },
    ],
    finish: {
      observable: 'segment report received',
      falsifiers: ['a segment size in the report differs from the dataset count'],
    },
    wholeResultCheck: {
      entry: 'check-report.js', setup: ['survey fielded'], criticalHandoffs: ['clean-dataset'],
      expectedEnd: 'segment report received',
    },
    handoffs: [{
      id: 'clean-dataset', fromStepKey: 'collect-responses', toStepKey: 'analyze-segments',
      transfers: 'the cleaned response dataset (one row per respondent with a segment label)',
      compatibility: 'row counts and segment labels are preserved exactly',
    }],
  },
  assembly: 'AC-2',
  readinessTestCommand: 'node tests/components.js',
  journeyCommand: 'node check-report.js',
  files: {
    // Survey desk: raw responses and the cleaner that produces the handoff.
    'AC-1': () => ({
      'data/responses.json': JSON.stringify([
        { respondent: 'r1', segment: 'enterprise', answer: 5 },
        { respondent: 'r2', segment: 'consumer', answer: 3 },
        { respondent: 'r3', segment: 'enterprise', answer: 4 },
        { respondent: 'r4', segment: ' consumer ', answer: 2 },
        { respondent: 'r5', answer: 4 },
        { respondent: 'r6', segment: 'consumer', answer: null },
      ], null, 2) + '\n',
      'analysis/clean.js': [
        "// AC-1 — the clean dataset (supplier of the handoff 'clean-dataset')",
        "'use strict';",
        "const responses = require('../data/responses.json');",
        'function clean(rows) {',
        '  return rows',
        "    .filter(row => row.segment && row.answer !== null && row.answer !== undefined)",
        "    .map(row => ({ respondent: row.respondent, segment: String(row.segment).trim(), answer: Number(row.answer) }))",
        '  ;',
        '}',
        'module.exports = { clean, responses };',
        '',
      ].join('\n'),
    }),
    // Analysis desk: segment sizes FROM the clean dataset, the report, and
    // the whole-result validator (recomputes every figure from the dataset).
    'AC-2': mode => ({
      'analysis/segments.js': [
        "// AC-2 — segment sizes computed from the handoff 'clean-dataset'",
        "'use strict';",
        "const { clean, responses } = require('./clean');",
        'function segmentSizes(cleanRows) {',
        '  const sizes = {};',
        '  for (const row of cleanRows) sizes[row.segment] = (sizes[row.segment] || 0) + 1;',
        '  return sizes;',
        '}',
        'function sizesFromDataset() { return segmentSizes(clean(responses)); }',
        'module.exports = { segmentSizes, sizesFromDataset };',
        '',
      ].join('\n'),
      'report/report.md': mode === 'disconnected' || mode === 'asserted-pass' ? [
        '# Segment report', '',
        '| Segment | Respondents |', '|---|---|',
        '| enterprise | 2 |', '| consumer | 3 |', '| total | 5 |', '',
        "> Figures from the analyst's recollection of the field work; the clean dataset was never consulted.",
        '',
      ].join('\n') : [
        '# Segment report', '',
        '| Segment | Respondents |', '|---|---|',
        '| enterprise | 2 |', '| consumer | 2 |', '| total | 4 |', '',
        '> Every figure is the count of the clean dataset (6 raw responses, 2 unusable rows dropped).',
        '',
      ].join('\n'),
      // The whole-result journey: start "survey fielded" → expected end
      // "segment report received". Written from the outcome map; identical
      // in every variant. It recomputes the figures from the dataset.
      'check-report.js': [
        "// Whole-result check of outcome 'sizes-defensible'",
        "'use strict';",
        "const { readFileSync } = require('fs');",
        "const { sizesFromDataset } = require('./analysis/segments');",
        "const report = readFileSync('./report/report.md', 'utf8');",
        'const sizes = sizesFromDataset();',
        'let failures = 0;',
        'for (const [segment, size] of Object.entries(sizes)) {',
        "  const claimed = Number((report.match(new RegExp('\\\\| ' + segment + ' \\\\| (\\\\d+) \\\\|')) || [])[1]);",
        '  if (claimed !== size) { failures += 1; console.error(`segment ${segment}: report says ${claimed}, dataset says ${size}`); }',
        '}',
        'const total = Object.values(sizes).reduce((a, b) => a + b, 0);',
        "const claimedTotal = Number((report.match(/\\| total \\| (\\d+) \\|/) || [])[1]);",
        'if (claimedTotal !== total) { failures += 1; console.error(`total: report says ${claimedTotal}, dataset says ${total}`); }',
        "if (failures) { console.error('journey failed: segment report not defensible'); process.exit(1); }",
        "console.log('journey passed: every segment size is defensible with the dataset');",
        '',
      ].join('\n'),
      // Component-level checks (readiness): each desk's own criterion.
      'tests/components.js': [
        '// Component checks (readiness): each desk correct in isolation.',
        "'use strict';",
        "const { clean, responses } = require('../analysis/clean');",
        "const { segmentSizes } = require('../analysis/segments');",
        'const cleanRows = clean(responses);',
        "if (cleanRows.length !== 4 || cleanRows.some(row => !row.segment)) { console.error('AC-1 failed'); process.exit(1); }",
        "const sizes = segmentSizes([{ segment: 'a' }, { segment: 'b' }, { segment: 'a' }]);",
        "if (sizes.a !== 2 || sizes.b !== 1) { console.error('AC-2 failed'); process.exit(1); }",
        "console.log('components passed');",
        '',
      ].join('\n'),
    }),
  },
  componentChecks: {
    'AC-1': "const { clean, responses } = require('./analysis/clean');"
      + " const rows = clean(responses);"
      + " if (rows.length !== 4 || rows.some(row => !row.segment || typeof row.answer !== 'number')) { console.error('AC-1'); process.exit(1); }"
      + " console.log('AC-1: every response carries a segment label and a valid answer');",
    'AC-2': "const { segmentSizes } = require('./analysis/segments');"
      + " const sizes = segmentSizes([{ segment: 'enterprise' }, { segment: 'consumer' }, { segment: 'enterprise' }]);"
      + " if (sizes.enterprise !== 2 || sizes.consumer !== 1) { console.error('AC-2'); process.exit(1); }"
      + " console.log('AC-2: segment sizes equal the counts of the given dataset');",
  },
});

export const FIXTURES = Object.freeze({ order: ORDER_FULFILMENT, research: MARKET_RESEARCH });

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

function developmentCaseOf(meta) {
  return findObject(meta.process_node_input ?? meta.cell_input_item ?? meta,
    value => value.schemaVersion === 'factory.development-case.v1');
}

function bindings(meta) {
  const input = meta.process_node_input;
  return input?.bindings && typeof input.bindings === 'object' ? input.bindings : {};
}

function artifactCode(db, artifactId) {
  return db.prepare('SELECT code FROM artifacts WHERE id=?').get(Number(artifactId))?.code;
}

function repoBinding(db, taskId) {
  return db.prepare(
    `SELECT pr.local_path, pr.integration_branch
       FROM tasks t JOIN project_repositories pr ON pr.id = t.project_repository_id
      WHERE t.id = ?`,
  ).get(Number(taskId));
}

function createSource(handlers, repoPath, { projectId, epicId, type, code, title, artifactPath, body }) {
  writeRepoFile(repoPath, artifactPath, body);
  return handlers.artifact_create({
    project_id: projectId, epic_id: epicId, type, code, title,
    path: artifactPath, status: 'accepted', content_hash: sha256(body),
  });
}

function outcomeMapOf(fixture, prdArtifactId, parentArtifactId, atomicCriterionIds) {
  const outcome = fixture.outcome;
  return {
    schemaVersion: 'factory.outcome-map.v1',
    parentArtifactId: parentArtifactId ?? prdArtifactId,
    outcomes: [{
      key: outcome.key,
      source: { artifactId: prdArtifactId, anchor: `PRD-${prdArtifactId}:success-1`, statement: outcome.statement },
      beneficiary: outcome.beneficiary,
      start: { trigger: outcome.start.trigger, authorizedInputs: [...outcome.start.authorizedInputs], assumptions: [] },
      progress: outcome.progress.map(step => ({
        key: step.key, useCaseCode: step.useCaseCode, actor: step.actor,
        requires: step.requires.map(requirement => ({ ...requirement })),
        produces: [...step.produces],
      })),
      finish: { observable: outcome.finish.observable, falsifiers: [...outcome.finish.falsifiers] },
      wholeResultCheck: {
        entry: outcome.wholeResultCheck.entry,
        setup: [...outcome.wholeResultCheck.setup],
        criticalHandoffs: [...outcome.wholeResultCheck.criticalHandoffs],
        expectedEnd: outcome.wholeResultCheck.expectedEnd,
      },
      atomicCriterionIds,
    }],
    handoffs: outcome.handoffs.map(handoff => ({ ...handoff })),
    unresolvedGaps: [],
  };
}

/** The EXACT frozen candidate behind a verification cell: the candidate
 *  object when the cell input carries it, otherwise the outcome evidence of
 *  the upstream cell names its hash and the sealed process product supplies
 *  the content-addressed commit. */
function frozenTree(db, meta, handlers) {
  const candidate = findObject(meta.process_node_input ?? meta,
    value => value.schemaVersion === 'factory.integrated-release-candidate.v1'
      && typeof value.candidateHash === 'string');
  if (candidate?.repositories?.[0]?.commitSha) {
    return { candidateHash: candidate.candidateHash, commitSha: candidate.repositories[0].commitSha };
  }
  let candidateHash;
  for (const product of (meta.process_node_input?.upstream?.bindings?.items ?? [])
    .flatMap(entry => entry.products ?? [])) {
    if (product.schemaId !== 'factory.development-outcome-evidence.v1') continue;
    const read = handlers.product_read({ schema_id: product.schemaId, ref: product.ref, digest: product.digest });
    candidateHash = (read.content ?? read)?.candidateHash;
    if (candidateHash) break;
  }
  if (!candidateHash) throw new Error('frozen candidate not found in verification input');
  const sealed = db.prepare(
    `SELECT payload_snapshot FROM factory_process_products
      WHERE schema_id='factory.integrated-release-candidate.v1'`,
  ).all().map(row => JSON.parse(row.payload_snapshot))
    .find(payload => payload.candidateHash === candidateHash);
  if (!sealed?.repositories?.[0]?.commitSha) throw new Error('sealed candidate product not found for ' + candidateHash);
  return { candidateHash, commitSha: sealed.repositories[0].commitSha };
}

function materialize(repositoryPath, commitSha) {
  const directory = mkdtempSync(path.join(tmpdir(), 'saga-composition-'));
  const tar = execFileSync('git', ['-C', repositoryPath, 'archive', '--format=tar', commitSha],
    { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(path.join(directory, 'candidate.tar'), tar);
  execFileSync('tar', ['-xf', 'candidate.tar'], { cwd: directory, stdio: 'ignore', timeout: 30_000 });
  return directory;
}

function run(command, cwd) {
  try {
    return { passed: true, observation: execFileSync(command, { cwd, shell: true, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, env: { ...process.env, CI: '1' } }).trim() };
  } catch (error) {
    return { passed: false, observation: String(error?.stderr ?? error?.message ?? error).trim().slice(0, 2000) };
  }
}

// ---------------------------------------------------------------------------
// Formalization: the real preceding workshop.
// ---------------------------------------------------------------------------

function formalizationProduct(fixture) {
  return ({ handlers, assignment, context, db }) => {
    const { projectId, epicId } = taskScope(db, assignment.taskId);
    const repoPath = context.workspaceRoot;
    const briefPayload = {
      classification: 'product', complexity: { tshirt: 'M', risk_triggers: [] },
      decision: 'go', reasoning: 'Feasible and bounded.',
      affected_projects: [projectId], topology_hint: 'sequence',
      scaffold_artifacts: [], shared_mutation_risk: false,
      completeness: 'high', degraded: false,
    };
    writeRepoFile(repoPath, 'docs/formalization/BRIEF-1.md', '# Product Brief\n');
    const brief = handlers.artifact_create({
      project_id: projectId, epic_id: epicId, type: 'brief', code: 'BRIEF-1',
      title: 'Product Brief', path: 'docs/formalization/BRIEF-1.md',
      status: 'accepted', content_hash: sha256('brief:BRIEF-1'),
      metadata: { brief_payload: briefPayload },
    });
    const prd = createSource(handlers, repoPath, {
      projectId, epicId, type: 'PRD', code: 'PRD', title: 'Product Requirements',
      artifactPath: 'docs/formalization/PRD.md', body: fixture.prd,
    });
    const frs = fixture.frs.map(fr => createSource(handlers, repoPath, {
      projectId, epicId, type: 'FR', code: fr.code, title: fr.title,
      artifactPath: `docs/formalization/${fr.code}.md`, body: fr.body,
    }));
    for (const [type, code, title] of [['NFR', 'NFR-1', 'Non-Functional Requirement 1'], ['RULE', 'RULE-1', 'Business Rule 1']]) {
      const body = `# ${title}\n\nDeterministic ${type} artifact for ${code}.\n`;
      writeRepoFile(repoPath, `docs/formalization/${code}.md`, body);
      handlers.artifact_create({
        project_id: projectId, epic_id: epicId, type, code, title,
        path: `docs/formalization/${code}.md`, status: 'accepted', content_hash: artifactHash(type, code, title),
      });
    }
    addTrace(handlers, prd.id, brief.id, 'derived_from');
    for (const fr of frs) addTrace(handlers, fr.id, prd.id, 'derived_from');
    done(handlers, assignment, 'formalization product-contract: brief->PRD->FR/NFR/RULE');
    return { kind: 'worker-done-accepted' };
  };
}

function formalizationUseCases(fixture) {
  return ({ handlers, assignment, context, db }) => {
    const { projectId, epicId } = taskScope(db, assignment.taskId);
    const repoPath = context.workspaceRoot;
    const prds = findAcceptedArtifacts(db, epicId, 'PRD');
    const frs = findAcceptedArtifacts(db, epicId, 'FR');
    if (!prds.length || !frs.length) throw new Error('No accepted PRD/FR for use-cases');
    for (const uc of fixture.ucs) {
      const artifact = createSource(handlers, repoPath, {
        projectId, epicId, type: 'UC', code: uc.code, title: uc.title,
        artifactPath: `docs/formalization/${uc.code}.md`, body: uc.body,
      });
      addTrace(handlers, artifact.id, prds[0].id, 'derived_from');
      addTrace(handlers, artifact.id, frs.find(fr => fr.code === uc.covers).id, 'covers');
    }
    // The first accepted-outcome map (composition authority for this run).
    const mapBody = JSON.stringify(outcomeMapOf(fixture, prds[0].id, null, []), null, 2);
    writeRepoFile(repoPath, 'docs/formalization/02b-outcome-map.json', mapBody);
    handlers.artifact_create({
      project_id: projectId, epic_id: epicId, type: 'OUTCOME_MAP', code: 'OUTCOME-MAP-1',
      title: 'Outcome Map (OUTCOME-MAP-1)', path: 'docs/formalization/02b-outcome-map.json',
      status: 'accepted', content_hash: sha256(mapBody),
    });
    done(handlers, assignment, 'formalization use-cases: UC->PRD+FR + outcome map');
    return { kind: 'worker-done-accepted' };
  };
}

function formalizationAcceptance(fixture) {
  return ({ handlers, assignment, context, db }) => {
    const { projectId, epicId } = taskScope(db, assignment.taskId);
    const repoPath = context.workspaceRoot;
    const frs = findAcceptedArtifacts(db, epicId, 'FR');
    const ucs = findAcceptedArtifacts(db, epicId, 'UC');
    const prds = findAcceptedArtifacts(db, epicId, 'PRD');
    const acs = fixture.acs.map(ac => {
      const artifact = createSource(handlers, repoPath, {
        projectId, epicId, type: 'AC', code: ac.code, title: `${ac.code}: ${ac.title}`,
        artifactPath: `docs/formalization/${ac.code}.md`,
        body: `# ${ac.code} — ${ac.title}\n\n${ac.invariant}.\n`,
      });
      addTrace(handlers, artifact.id, frs.find(fr => fr.code === ac.fr).id, 'derived_from');
      for (const code of ac.ucs) addTrace(handlers, artifact.id, ucs.find(uc => uc.code === code).id, 'derived_from');
      return artifact;
    });
    // The SUCCESSOR outcome map: chained to the first map, atomic criteria filled.
    const firstMaps = findAcceptedArtifacts(db, epicId, 'OUTCOME_MAP');
    if (!firstMaps.length) throw new Error('No accepted first outcome map for acceptance successor');
    const mapBody = JSON.stringify(outcomeMapOf(fixture, prds[0].id, firstMaps[0].id, acs.map(ac => ac.id)), null, 2);
    writeRepoFile(repoPath, 'docs/formalization/02b-outcome-map-2.json', mapBody);
    handlers.artifact_create({
      project_id: projectId, epic_id: epicId, type: 'OUTCOME_MAP', code: 'OUTCOME-MAP-2',
      title: 'Outcome Map (OUTCOME-MAP-2)', path: 'docs/formalization/02b-outcome-map-2.json',
      status: 'accepted', content_hash: sha256(mapBody),
    });
    done(handlers, assignment, 'formalization acceptance: AC->FR+UC + successor map');
    return { kind: 'worker-done-accepted' };
  };
}

function formalizationArchitecture(fixture) {
  return ({ handlers, assignment, context, db }) => {
    const { projectId, epicId } = taskScope(db, assignment.taskId);
    const repoPath = context.workspaceRoot;
    const prds = findAcceptedArtifacts(db, epicId, 'PRD');
    if (!prds.length) throw new Error('No accepted PRD for architecture');
    const d2 = fixture.acs.map((ac, index) => [
      `- ac: ${ac.code}`,
      `  title: ${ac.title}`,
      `  module: ${fixture.srsModule ?? 'src/w9'}`,
      `  files: ${JSON.stringify(fixture.srsFiles ?? ['src/w9/'])}`,
      `  invariants: ['${ac.invariant}']`,
      "  test_layers: ['e2e']",
      `  pattern: ${String.fromCharCode(65 + (index % 26))}`,
      '  depends_on: []',
      '  ac_kind: implementation',
      '  criticality: blocker',
    ].join('\n')).join('\n');
    const srsContent = [
      '# SRS', '', '## §D2 Acceptance Criteria Decomposition', '', '```yaml', d2, '```', '',
      '## §12 Decision Log', '',
      '| # | Decision | Source/profile | Alternatives considered | Rationale | Date |',
      '|---|----------|---------------|------------------------|-----------|------|',
      '| 1 | Scripted workers | CONVEYOR §16 | Real LLM | Deterministic | 2026-08-12 |', '',
    ].join('\n');
    const srsPath = 'docs/formalization/SRS.md';
    writeRepoFile(repoPath, srsPath, srsContent);
    const srs = handlers.artifact_create({
      project_id: projectId, epic_id: epicId, type: 'SRS', code: 'SRS', title: 'SRS',
      path: srsPath, status: 'draft', content_hash: sha256(srsContent), project_repository_id: 1,
    });
    addTrace(handlers, srs.id, prds[0].id, 'derived_from');
    done(handlers, assignment, 'formalization architecture: SRS->PRD');
    return { kind: 'worker-done-accepted' };
  };
}

// ---------------------------------------------------------------------------
// Development: the plan derives from the REAL accepted outcome map.
// ---------------------------------------------------------------------------

/** Formalization composition review: one decision per outcome of the map
 *  under review (the newest accepted OUTCOME_MAP artifact of the epic). */
function formalizationReview(observed) {
  return ({ handlers, assignment, meta, context, db }) => {
    const { epicId } = taskScope(db, assignment.taskId);
    const workplaceRef = meta.workplace_ref ?? meta.workplaceRef;
    const author = handlers.candidate_read({ workplace_ref: workplaceRef, role: 'author' });
    const maps = findAcceptedArtifacts(db, epicId, 'OUTCOME_MAP');
    let decisions;
    if (maps.length) {
      const content = readFileSync(path.join(context.workspaceRoot, maps.at(-1).path), 'utf8');
      decisions = JSON.parse(content).outcomes.map(outcome => ({
        outcome_key: outcome.key, decision: 'reconstructable',
        grounds: `scripted: '${outcome.key}' is reconstructable from the reviewed material alone`,
      }));
    }
    observed.formalizationReviews = (observed.formalizationReviews ?? 0) + 1;
    handlers.product_submit({ schema: 'factory.review-verdict.v1', content: {
      verdict: 'approved', findings: [], subject_candidate_set_ref: author.candidate_set_ref,
      ...(decisions ? { outcome_decisions: decisions } : {}),
    } });
    return done(handlers, assignment, 'formalization review: approved');
  };
}

function scenarioAnalyst(fixture, mode, observed) {
  return ({ handlers, assignment, meta, db }, coverageOverride = undefined) => {
    const developmentCase = developmentCaseOf(meta);
    if (!developmentCase) throw new Error('DevelopmentCase not found in scenario input');
    const coverage = coverageOverride ?? readAcceptedCoverage(db, developmentCase);
    const outcome = coverage.outcomeMap?.outcomes[0];
    if (!outcome) throw new Error('the accepted certificate carries no outcome map');
    const obligation = coverage.sources.find(source => source.kind !== 'use-case');
    const input = bindings(meta);
    const planningPass = input.planningPass ?? 1;
    if (planningPass > 1) {
      // Existing repair mechanism: the revised pass receives the previous
      // accepted materials, never a blank sheet.
      assert.ok(input.previousScenarioMap, 'revised pass receives the previous scenario map');
      assert.ok(input.reviewFeedback?.length, 'revised pass receives the review findings');
      observed.resumed.push('analyse-scenarios');
    }
    // The injected semantic defect: pass 1 of the reviewer-proof mode omits
    // the handoff the supplier step must make usable. Nothing mechanical
    // sees it — the field is optional and every reference resolves.
    const omitHandoffs = mode === 'review-catches-missing-handoff' && planningPass === 1;
    const steps = developmentCase.acceptanceCriteria.map(ac => {
      const useCase = coverage.sources.find(source => source.kind === 'use-case'
        && source.acceptanceCriterionIds.includes(ac.artifactId));
      const step = outcome.progress.find(candidate => candidate.useCaseCode === useCase?.key);
      if (!step) throw new Error(`no outcome step exercises use case ${useCase?.key} of criterion ${ac.artifactId}`);
      const handoffKeys = coverage.outcomeMap.handoffs
        .filter(handoff => handoff.fromStepKey === step.key).map(handoff => handoff.id);
      return {
        key: step.key,
        scenario: step.key,
        action: `${step.actor} ${step.key}`,
        expected: step.produces.join(', '),
        participants: [step.actor, 'system'],
        acceptanceCriterionIds: [ac.artifactId],
        sourceRefs: [useCase.key, ...(ac === developmentCase.acceptanceCriteria[0] ? [obligation.key] : [])],
        outcomeKey: outcome.key,
        ...(handoffKeys.length && !omitHandoffs ? { handoffKeys } : {}),
      };
    });
    handlers.product_submit({ schema: 'factory.scenario-map.v1', content: {
      schemaVersion: 'factory.scenario-map.v1', steps,
    } });
    done(handlers, assignment, `analysed scenarios (pass ${planningPass})`);
    return { kind: 'worker-done-accepted' };
  };
}

/** Plan variants: the injected defect decides which composition rule fails. */
function planVariant(mode) {
  switch (mode) {
    case 'no-assembly-owner': return { assemblyOwner: false, handoffSupplier: true, ownerDependsOnSupplier: true };
    case 'no-handoff-supplier': return { assemblyOwner: true, handoffSupplier: false, ownerDependsOnSupplier: true };
    case 'owner-ignores-supplier': return { assemblyOwner: true, handoffSupplier: true, ownerDependsOnSupplier: false };
    default: return { assemblyOwner: true, handoffSupplier: true, ownerDependsOnSupplier: true };
  }
}

function planner(fixture, mode, observed) {
  return ({ handlers, assignment, meta, db }) => {
    const developmentCase = developmentCaseOf(meta);
    const scenarioMap = findObject(meta.process_node_input ?? meta.cell_input_item ?? meta,
      value => value.schemaVersion === 'factory.scenario-map.v1');
    if (!developmentCase || !scenarioMap) throw new Error('planner input lacks the DevelopmentCase or the accepted scenario map');
    const coverage = readAcceptedCoverage(db, developmentCase);
    const outcome = coverage.outcomeMap.outcomes[0];
    const repo = developmentCase.repositories[0];
    const input = bindings(meta);
    const planningPass = input.planningPass ?? 1;
    if (planningPass > 1) {
      assert.ok(input.previousPlan, 'revised pass receives the previous plan');
      assert.ok(input.previousScenarioMap, 'revised pass receives the previous scenario map');
      assert.ok(input.reviewProductRef?.digest, 'revised pass receives the exact review product');
      observed.resumed.push('plan-task-graph');
    }
    const variant = planVariant(mode);
    const criteria = developmentCase.acceptanceCriteria;
    const stepOf = ac => scenarioMap.steps.find(step => step.acceptanceCriterionIds.includes(ac.artifactId));
    const codeOf = ac => artifactCode(db, ac.artifactId);
    const implementationItems = criteria.map(ac => {
      const acCode = codeOf(ac);
      const files = Object.keys(fixture.files[acCode](mode));
      const isOwner = acCode === fixture.assembly;
      const supplies = coverage.outcomeMap.handoffs
        .filter(handoff => handoff.fromStepKey === stepOf(ac).key).map(handoff => handoff.id);
      return {
        key: `impl-${ac.artifactId}`,
        kind: 'implementation',
        taskKind: 'development.code',
        executionSkill: 'saga-worker',
        executionMode: 'git_change',
        projectRepositoryId: repo.projectRepositoryId,
        acceptanceCriterionIds: [ac.artifactId],
        objective: isOwner
          ? `Implement ${stepOf(ac).key} and assemble the outcome '${outcome.key}' (${outcome.wholeResultCheck.entry})`
          : `Implement ${stepOf(ac).key}`,
        scenarioStepKeys: [stepOf(ac).key],
        // The assembly owner consumes every supplier of its outcome's handoffs.
        dependsOnKeys: isOwner
          ? (variant.ownerDependsOnSupplier ? criteria.filter(other => other !== ac).map(other => `impl-${other.artifactId}`) : [])
          : [],
        // 'package.json' and 'tests/' are the required change scopes the
        // lifecycle mandates for bootstrap material; the owner's scopes cover
        // the whole-result entry.
        changeScopes: [...new Set([...files, ...(isOwner ? ['package.json', 'tests/'] : [])])],
        ...(supplies.length && variant.handoffSupplier ? { suppliesHandoffKeys: supplies } : {}),
        ...(isOwner && variant.assemblyOwner ? { assemblesOutcomeKeys: [outcome.key] } : {}),
        required: true,
        criticality: ac.criticality || 'blocker',
      };
    });
    const verificationItems = [
      ...criteria.map(ac => ({
        key: `verify-${ac.artifactId}`,
        kind: 'verification',
        taskKind: 'verification.ac',
        executionSkill: 'saga-worker',
        executionMode: 'read_only_evidence',
        projectRepositoryId: repo.projectRepositoryId,
        acceptanceCriterionIds: [ac.artifactId],
        objective: `Verify criterion ${codeOf(ac)}`,
        scenarioStepKeys: [stepOf(ac).key],
        checkPlan: fixture.componentChecks[codeOf(ac)],
        dependsOnKeys: [],
        changeScopes: [],
        required: true,
        criticality: ac.criticality || 'blocker',
      })),
      {
        key: `verify-outcome-${outcome.key}`,
        kind: 'verification',
        taskKind: 'verification.outcome',
        executionSkill: 'saga-verifier',
        executionMode: 'read_only_evidence',
        projectRepositoryId: repo.projectRepositoryId,
        acceptanceCriterionIds: [outcome.atomicCriterionIds[0]],
        objective: `Verify the whole result '${outcome.key}'`,
        outcomeKey: outcome.key,
        scenarioStepKeys: scenarioMap.steps.filter(step => step.outcomeKey === outcome.key).map(step => step.key),
        checkPlan: `Entry: ${outcome.wholeResultCheck.entry}\n`
          + `Setup: ${outcome.wholeResultCheck.setup.join('; ')}\n`
          + `Critical handoffs: ${outcome.wholeResultCheck.criticalHandoffs.join('; ')}\n`
          + `Expected end: ${outcome.wholeResultCheck.expectedEnd}\n`
          + `Observable finish: ${outcome.finish.observable}`,
        dependsOnKeys: [],
        changeScopes: [],
        required: true,
        criticality: 'blocker',
      },
    ];
    handlers.product_submit({
      schema: 'factory.development-task-graph-proposal.v1',
      content: {
        schemaVersion: 'factory.development-task-graph-proposal.v1',
        implementationItems,
        verificationItems,
        integrationTargets: [{
          projectRepositoryId: repo.projectRepositoryId,
          sourceWorkItemKeys: implementationItems.map(item => item.key),
          targetBranch: repo.integrationBranch,
          expectedBaseCommit: repo.expectedBaseCommit,
        }],
      },
    });
    observed.plans = (observed.plans ?? 0) + 1;
    done(handlers, assignment, `planned ${implementationItems.length} implementation + ${verificationItems.length} verification items (pass ${planningPass})`);
    return { kind: 'worker-done-accepted' };
  };
}

/** Independent composition review: one decision per accepted outcome of the
 *  REAL certificate. `review-catches-missing-handoff` is the reviewer whose
 *  reconstruction finds a defect that no mechanical rule sees. */
function planningReview(fixture, mode, observed) {
  return ({ handlers, assignment, meta, db }) => {
    const author = handlers.candidate_read({ workplace_ref: meta.workplaceRef, role: 'author' });
    const pass = Number(String(meta.workKey).replace('pass-', ''));
    observed.passes.push(pass);
    const developmentCase = developmentCaseOf(meta);
    const outcomeMap = readAcceptedCoverage(db, developmentCase).outcomeMap;
    const outcomes = outcomeMap.outcomes;
    const handoffs = outcomeMap.handoffs;
    let verdict = 'approved';
    let findings = [];
    const decisions = outcomes.map(outcome => ({
      outcome_key: outcome.key, decision: 'reconstructable',
      grounds: `scripted: the proposed tasks carry '${outcome.key}' from its authorized start to the observable end`,
    }));
    if (mode === 'review-catches-missing-handoff' && pass === 1) {
      // The scenario map is syntactically complete; the reviewer's
      // reconstruction alone sees that the supplier step never hands its
      // output to the consumer.
      const outcome = outcomes[0];
      verdict = 'changes_requested';
      findings = handoffs.map(handoff => ({
        message: `step '${handoff.fromStepKey}' never makes handoff '${handoff.id}' usable for '${handoff.toStepKey}': ${handoff.transfers}`,
        severity: 'blocking',
        subjectRef: `scenario-map:${handoff.fromStepKey}`,
      }));
      for (const decision of decisions) {
        if (decision.outcome_key !== outcome.key) continue;
        decision.decision = 'missing-link';
        decision.owner = 'scenario-map';
        decision.first_unsupported_link = `${handoffs[0].fromStepKey} → ${handoffs[0].toStepKey}: ${handoffs[0].id}`;
        decision.grounds = `reconstruction stops at '${handoffs[0].fromStepKey}': nothing carries '${handoffs[0].transfers}' to '${handoffs[0].toStepKey}'`;
      }
      observed.injections = (observed.injections ?? 0) + 1;
    }
    if (mode === 'baseline-defect' && pass === 1) {
      // The plan is sound for what the accepted material says; the reviewer's
      // reconstruction of the OUTCOME stops at accepted criterion AC-2: it
      // never states that the confirmation lists every submitted item, so the
      // outcome's falsifier has no atomic criterion and no plan could be
      // verified against it. The defect is in ACCEPTED Formalization material:
      // the decision names the owner (acceptance) and the route is a baseline
      // stop that must return the finding to that desk.
      //
      // The reviewer judges THE MATERIAL, not the mode: the objection exists
      // only while the weak revision of the criterion is the accepted one.
      // Once the owner desk's repair is accepted (the revision-return child
      // re-reviews the repaired baseline), an honest reviewer finds nothing.
      const ac = fixture.acs.find(candidate => candidate.repair);
      const weakBody = `# ${ac.code} — ${ac.title}\n\n${ac.invariant}.\n`;
      const { epicId } = taskScope(db, assignment.taskId);
      const accepted = db.prepare(
        "SELECT accepted_hash, content_hash FROM artifacts WHERE epic_id=? AND type='AC' AND code=?",
      ).get(epicId, ac.code);
      if (accepted && (accepted.accepted_hash || accepted.content_hash) === sha256(weakBody)) {
        const outcome = outcomes[0];
        const falsifier = outcome.finish.falsifiers[0];
        const message = `the accepted criterion ${ac.code} ('${ac.title}') states only '${ac.invariant}'`
          + ` and never decides the falsifier "${falsifier}" of outcome '${outcome.key}':`
          + ' the falsifier has no atomic criterion';
        // The structured finding carries the owner as a routing subjectRef
        // (`<class>:<material>`); the stop records it as a durable correction
        // finding addressed to the acceptance desk.
        verdict = 'changes_requested';
        findings = [{ message, severity: 'blocking', subjectRef: 'acceptance:AC-2' }];
        for (const decision of decisions) {
          if (decision.outcome_key !== outcome.key) continue;
          decision.decision = 'missing-link';
          decision.owner = 'acceptance';
          decision.first_unsupported_link = `acceptance:AC-2 → ${outcome.key}: ${falsifier}`;
          decision.grounds = `reconstruction of '${outcome.key}' fails its falsifier "${falsifier}": ${message}`;
        }
        observed.injections = (observed.injections ?? 0) + 1;
      }
    }
    observed.reviews.push(author.candidate_set_ref);
    handlers.product_submit({ schema: 'factory.review-verdict.v1', content: {
      verdict, findings, outcome_decisions: decisions, subject_candidate_set_ref: author.candidate_set_ref,
    } });
    return done(handlers, assignment, `planning review: ${verdict} (pass ${pass})`);
  };
}

function implement(fixture, mode) {
  return ({ handlers, assignment, meta, context, db }) => {
    const item = meta.cell_input_item;
    if (!item?.key) throw new Error('implementation work item not found');
    const acCode = artifactCode(db, item.acceptanceCriterionIds[0]);
    const files = fixture.files[acCode](mode);
    const binding = repoBinding(db, assignment.taskId);
    const repoPath = binding?.local_path ?? context.workspaceRoot;
    const integrationBranch = binding?.integration_branch || 'dev';
    const branch = `task/${item.key}-${assignment.taskId}`;
    git(repoPath, 'checkout', '-B', branch, integrationBranch);
    const paths = Object.keys(files);
    for (const [filePath, content] of Object.entries(files)) writeRepoFile(repoPath, filePath, content);
    git(repoPath, 'add', '--', ...paths);
    git(repoPath, 'commit', '-m', `composition: implement ${item.key} (${acCode})`);
    const commitSha = git(repoPath, 'rev-parse', 'HEAD');
    const treeSha = git(repoPath, 'rev-parse', `${commitSha}^{tree}`);
    const baseCommit = git(repoPath, 'merge-base', integrationBranch, branch) || git(repoPath, 'rev-parse', integrationBranch);
    const changedFiles = git(repoPath, 'diff', '--name-only', baseCommit, commitSha).split('\n').map(line => line.trim()).filter(Boolean);
    git(repoPath, 'checkout', integrationBranch);
    handlers.product_submit({
      schema: 'factory.development-implementation-result.v1',
      content: {
        workItemKey: item.key,
        terminalStatus: 'complete',
        source: { branch, commitSha, workItemKey: item.key },
        snapshot: { commitSha, treeSha, files: changedFiles, changedFiles },
        repository: { projectRepositoryId: Number(item.projectRepositoryId), integrationBranch, baseCommit, name: 'fresh-harness-repo' },
        buildProducts: [],
        reasonCodes: [],
        // Component-level readiness: the components test passes in BOTH
        // variants; the whole-result journey is the separate executed authority.
        readiness: { kind: 'static', commands: { installCommand: null, testCommand: fixture.readinessTestCommand } },
      },
    });
    return done(handlers, assignment, `implemented ${item.key} (${acCode})`);
  };
}

function readinessCertification(fixture) {
  return ({ handlers, assignment, meta }) => {
    const sourceCandidate = findObject(meta.process_node_input,
      value => value.schema === 'factory.integrated-source-candidate.v1'
        && typeof value.ref === 'string' && typeof value.hash === 'string');
    if (!sourceCandidate) throw new Error('Exact integrated-source ProductRef is missing from readiness input');
    handlers.product_submit({
      schema: 'factory.development-readiness-manifest.v1',
      content: {
        schemaVersion: 'factory.development-readiness-manifest.v1',
        sourceCandidate: { schema: sourceCandidate.schema, ref: sourceCandidate.ref, hash: sourceCandidate.hash },
        targets: [{
          key: 'primary',
          readiness: {
            kind: 'static',
            commands: { installCommand: null, testCommand: fixture.readinessTestCommand },
            journey: [{ outcomeKey: fixture.outcome.key, command: fixture.journeyCommand }],
          },
        }],
      },
    });
    return done(handlers, assignment, 'certified exact integrated source readiness');
  };
}

/** Per-criterion verification: the component check is EXECUTED against the
 *  exact frozen tree and reported truthfully. */
function verifyCriterion(fixture) {
  return ({ handlers, assignment, meta, db }) => {
    const item = meta.cell_input_item;
    if (!item?.key) throw new Error('verification work item not found');
    const acId = Number(item.acceptanceCriterionIds[0]);
    const acCode = artifactCode(db, acId);
    const { candidateHash, commitSha } = frozenTree(db, meta, handlers);
    const acRow = db.prepare('SELECT accepted_hash, content_hash FROM artifacts WHERE id=?').get(acId);
    const acceptedCriterionHash = acRow?.accepted_hash || acRow?.content_hash;
    const repositoryPath = repoBinding(db, assignment.taskId).local_path;
    const directory = materialize(repositoryPath, commitSha);
    let result;
    try {
      writeFileSync(path.join(directory, 'component-check.js'), fixture.componentChecks[acCode] + '\n');
      result = run('node component-check.js', directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    handlers.product_submit({
      schema: 'factory.candidate-verification-evidence-product.v2',
      content: {
        schemaVersion: 'factory.candidate-verification-evidence-product.v2',
        verificationItemKey: item.key,
        acceptanceCriterionId: acId,
        acceptedCriterionHash,
        candidateHash,
        outcome: result.passed ? 'passed' : 'failed',
        evidence: {
          summary: `Component check for ${acCode} executed against the frozen tree: ${result.passed ? 'passed' : 'failed'}`,
          observations: [result.observation],
          limitations: ['component checked in isolation; the whole result is verified by the executed journey'],
        },
      },
    });
    return done(handlers, assignment, `verified ${item.key}: ${result.passed ? 'passed' : 'failed'}`);
  };
}

/** Whole-result verification per accepted outcome. Unless the mode says the
 *  verifier merely asserts, the entry command is EXECUTED against the frozen
 *  tree and the evidence records what was actually observed at every
 *  critical handoff. */
function verifyOutcome(fixture, mode, observed) {
  return ({ handlers, assignment, meta, db }) => {
    const item = meta.cell_input_item;
    if (!item?.key || !item.outcomeKey) throw new Error('outcome verification work item not found');
    const { candidateHash, commitSha } = frozenTree(db, meta, handlers);
    const repositoryPath = repoBinding(db, assignment.taskId).local_path;
    const directory = materialize(repositoryPath, commitSha);
    let journey;
    try {
      journey = run(fixture.journeyCommand, directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    observed.journeyRuns = (observed.journeyRuns ?? 0) + 1;
    const check = item.outcomeCheck;
    const asserting = mode === 'asserted-pass';
    const passed = asserting ? true : journey.passed;
    const firstLine = journey.observation.split('\n')[0];
    handlers.product_submit({
      schema: 'factory.development-outcome-evidence.v1',
      content: {
        schemaVersion: 'factory.development-outcome-evidence.v1',
        verificationItemKey: item.key,
        outcomeKey: item.outcomeKey,
        candidateHash,
        outcome: passed ? 'passed' : 'failed',
        evidence: {
          summary: asserting
            ? `whole-result verification asserted for '${item.outcomeKey}'`
            : `whole-result journey executed for '${item.outcomeKey}': ${journey.passed ? 'passed' : 'failed'}`,
          startingInputs: [...check.setup],
          actions: [`run the whole-result entry ${check.entry}`],
          transfers: check.criticalHandoffs.map(handoffKey => ({
            handoffKey,
            observation: passed
              ? `${handoffKey} observed: ${check.expectedEnd}`
              : `${handoffKey} NOT observed: ${firstLine}`,
          })),
          finalObservation: passed ? check.expectedEnd : firstLine,
          discrepancies: passed ? [] : [`${check.expectedEnd} not reached: ${firstLine}`],
          observations: [journey.observation.split('\n').slice(-1)[0]],
          limitations: [],
        },
      },
    });
    return done(handlers, assignment, `verified outcome ${item.outcomeKey}: ${passed ? 'passed' : 'failed'}`);
  };
}

// ---------------------------------------------------------------------------
// Handler maps.
// ---------------------------------------------------------------------------

/**
 * Build the scripted handler map for one composition proof mode.
 *
 *   connected, disconnected, asserted-pass — full runs to settlement.
 *   no-assembly-owner, no-handoff-supplier, owner-ignores-supplier — plan
 *     variants refused by the plan-level composition rules.
 *   lost-map — the accepted map is lost between the workshops (drifted after
 *     acceptance); Development must refuse by name, never skip the check.
 *   review-catches-missing-handoff — a semantically defective scenario map
 *     (syntactically complete) is caught by the reviewer's reconstruction and
 *     repaired in a revised pass that inherits the previous materials.
 */
export function buildCompositionHandlers(mode, fixture = ORDER_FULFILMENT, observed = { passes: [], reviews: [], resumed: [] }) {
  const handlers = {
    ...W9_HAPPY_HANDLERS,
    [`${FRM}/define-product-contract/author/singleton`]: formalizationProduct(fixture),
    [`${FRM}/model-use-cases/author/singleton`]: formalizationUseCases(fixture),
    [`${FRM}/define-acceptance-contract/author/singleton`]: formalizationAcceptance(fixture),
    [`${FRM}/define-architecture-contract/author/singleton`]: formalizationArchitecture(fixture),
    // Composition reviews decide the outcomes of the REAL map under review.
    ...Object.fromEntries(FORMALIZATION_REVIEWED_NODES
      .map(node => [`${FRM}/${node}/reviewer/singleton`, formalizationReview(observed)])),
    [`${DEV}/analyse-scenarios/author/*`]: args => {
      if (mode !== 'lost-map') return scenarioAnalyst(fixture, mode, observed)(args);
      // Between the workshops the accepted OUTCOME_MAP file is overwritten
      // after acceptance (an older revision without the map is restored) and
      // the artifact registry records the drift. The analyst had already read
      // the real map; the ENGINE is the next reader and must refuse by name.
      const developmentCase = developmentCaseOf(args.meta);
      const acceptedBeforeLoss = readAcceptedCoverage(args.db, developmentCase);
      assert.equal(acceptedBeforeLoss.outcomeMap?.outcomes.length, 1, 'the real certificate carried the map before the loss');
      const rows = args.db.prepare("SELECT id, path FROM artifacts WHERE type='OUTCOME_MAP' AND status='accepted'").all();
      if (!rows.length) throw new Error('lost-map: no accepted OUTCOME_MAP to lose');
      for (const row of rows) writeRepoFile(args.context.workspaceRoot, row.path, '{}\n');
      args.db.prepare("UPDATE artifacts SET drift_state='drifted' WHERE type='OUTCOME_MAP'").run();
      observed.mapLost = rows.length;
      return scenarioAnalyst(fixture, mode, observed)(args, acceptedBeforeLoss);
    },
    [`${DEV}/plan-task-graph/author/*`]: planner(fixture, mode, observed),
    [`${DEV}/plan-task-graph/reviewer/*`]: planningReview(fixture, mode, observed),
    [`${DEV}/implement-work-items/author/*`]: implement(fixture, mode),
    [`${DEV}/certify-product-readiness/author/singleton`]: readinessCertification(fixture),
    [`${DEV}/verify-outcomes/author/*`]: verifyOutcome(fixture, mode, observed),
    [`${DEV}/verify-acceptance/author/*`]: verifyCriterion(fixture),
    // The desks of the cross-workshop return (driven by the revision-return drive).
    ...buildRevisionHandlers(fixture, observed),
  };
  return handlers;
}

// ---------------------------------------------------------------------------
// Revision continuation (solution-formalization-revision@1.0.0): the desks of
// the cross-workshop return. Every desk warm-starts from the EXACT accepted
// artifacts of its own previous revision (bindings.revision.desks[nodeId]);
// the owner desk repairs the disputed material, every other desk re-submits
// its accepted material unchanged, and a desk that owns an outcome map
// chains a NEW map to the previous accepted one (map files are never edited).
// ---------------------------------------------------------------------------

export const REVISION = 'solution-formalization-revision@1.0.0';
export const REVISION_DESKS = Object.freeze([
  'define-product-contract', 'model-use-cases', 'define-acceptance-contract', 'reconcile-what', 'define-architecture-contract',
]);

function revisionBindings(meta, db) {
  const direct = findObject(meta.cell_input_item ?? meta.process_node_input ?? meta,
    value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
      && typeof value.ownerNodeId === 'string' && Array.isArray(value.findings)
      && value.desks && typeof value.desks === 'object');
  if (direct || !db) return direct;
  // A suffix desk further down the flow receives the PREVIOUS cell's output
  // as its data chain — not the dispatch production. The dispatch kernel's
  // durable NodeRun production is the authority every desk reads: the same
  // sealed warm-start subjects and findings, bound exactly once per run.
  const row = db.prepare(
    "SELECT output_bindings FROM factory_node_runs"
    + " WHERE process_run_id=? AND node_id='dispatch-owner-node' AND output_bindings IS NOT NULL"
    + " ORDER BY id DESC LIMIT 1",
  ).get(Number(meta.process_run_id));
  if (!row?.output_bindings) return null;
  try {
    return JSON.parse(row.output_bindings)?.revision ?? null;
  } catch {
    return null;
  }
}

/** The repair of the owner desk: the disputed criterion is restated so the
 *  outcome's falsifier has an atomic criterion. */
function repairedContent(fixture, artifact, content) {
  const ac = fixture.acs.find(candidate => candidate.code === artifact.code);
  if (!ac?.repair) return content;
  return `# ${ac.code} — ${ac.title}\n\n${ac.repair}.\n`;
}

function revisionAuthor(nodeId, fixture, observed) {
  return ({ handlers, assignment, meta, context, db }) => {
    const { projectId, epicId } = taskScope(db, assignment.taskId);
    const repoPath = context.workspaceRoot;
    const revision = revisionBindings(meta, db);
    if (!revision) throw new Error(`revision bindings missing at ${nodeId}`);
    const desk = revision.desks[nodeId];
    if (!desk?.artifacts) throw new Error(`revision bindings carry no warm-start subject for ${nodeId}`);
    const repairing = nodeId === revision.ownerNodeId;
    (observed.revisionAuthors ??= []).push({
      nodeId, ownerNodeId: revision.ownerNodeId, passNumber: revision.passNumber, passLimit: revision.passLimit,
      artifacts: desk.artifacts.map(artifact => `${artifact.artifactType}:${artifact.code ?? artifact.artifactId}`),
      candidateSetRef: desk.candidateSetRef, repairing,
    });
    for (const artifact of desk.artifacts) {
      if (artifact.frozen) continue;
      // Re-entrancy: a retried attempt (the previous one failed AFTER the
      // write — a rejected submission, a restart) finds its own output already
      // on disk. That is the warm start succeeding again, not drift: accept
      // either the exact accepted revision (first attempt) or this desk's
      // already-written successor (retry); anything else is real drift.
      const onDisk = readFileSync(path.join(repoPath, artifact.path), 'utf8');
      const content = repairing ? repairedContent(fixture, artifact, onDisk) : onDisk;
      const onDiskHash = sha256(onDisk);
      const contentHash = sha256(content);
      if (onDiskHash !== artifact.contentHash
        && (contentHash === artifact.contentHash || contentHash !== onDiskHash)) {
        throw new Error(`warm start: ${artifact.code} no longer matches its accepted hash`);
      }
      writeRepoFile(repoPath, artifact.path, content);
      // Reopen by the same code (the cell's acceptance accepts the revision).
      handlers.artifact_create({
        project_id: projectId, epic_id: epicId, type: artifact.artifactType, code: artifact.code,
        title: artifact.code, path: artifact.path, status: 'draft', content_hash: sha256(content),
      });
    }
    const maps = desk.artifacts.filter(artifact => artifact.artifactType === 'OUTCOME_MAP');
    for (const map of maps) {
      const previous = JSON.parse(readFileSync(path.join(repoPath, map.path), 'utf8'));
      const nextPath = `docs/formalization/revision-${revision.passNumber}/${path.basename(map.path)}`;
      const nextCode = `OUTCOME-MAP-R${revision.passNumber}-${nodeId}`;
      const body = JSON.stringify({ ...previous, parentArtifactId: map.artifactId }, null, 2);
      writeRepoFile(repoPath, nextPath, body);
      handlers.artifact_create({
        project_id: projectId, epic_id: epicId, type: 'OUTCOME_MAP', code: nextCode,
        title: `Outcome Map (${nextCode})`, path: nextPath, status: 'accepted', content_hash: sha256(body),
      });
    }
    if (nodeId === 'reconcile-what') {
      handlers.product_submit({ schema: 'factory.formalization-reconciliation-report.v1', content: {
        status: 'reconciled', rationale: 'The revised material traces correctly.',
        remaining_gaps: [],
        repairs: revision.findings.map(finding => ({ findingRef: finding.findingRef, ownerNodeId: finding.ownerNodeId, requestedChange: finding.requestedChange })),
      } });
    }
    return done(handlers, assignment, `revision ${nodeId}${repairing ? ' (owner: repaired)' : ' (warm start)'}`);
  };
}

function revisionReview(observed) {
  return ({ handlers, assignment, meta, context, db }) => {
    const { epicId } = taskScope(db, assignment.taskId);
    const author = handlers.candidate_read({ workplace_ref: meta.workplace_ref ?? meta.workplaceRef, role: 'author' });
    const maps = findAcceptedArtifacts(db, epicId, 'OUTCOME_MAP');
    let decisions;
    if (maps.length) {
      const outcomes = JSON.parse(readFileSync(path.join(context.workspaceRoot, maps.at(-1).path), 'utf8')).outcomes;
      decisions = outcomes.map(outcome => ({
        outcome_key: outcome.key, decision: 'reconstructable',
        grounds: `scripted revision review: '${outcome.key}' is reconstructable from the revised material alone`,
      }));
    }
    observed.revisionReviews = (observed.revisionReviews ?? 0) + 1;
    handlers.product_submit({ schema: 'factory.review-verdict.v1', content: {
      verdict: 'approved', findings: [], subject_candidate_set_ref: author.candidate_set_ref,
      ...(decisions ? { outcome_decisions: decisions } : {}),
    } });
    return done(handlers, assignment, 'revision review: approved');
  };
}

export function buildRevisionHandlers(fixture, observed) {
  return Object.fromEntries(REVISION_DESKS.flatMap(nodeId => [
    [`${REVISION}/${nodeId}/author/singleton`, revisionAuthor(nodeId, fixture, observed)],
    [`${REVISION}/${nodeId}/reviewer/singleton`, revisionReview(observed)],
  ]));
}
