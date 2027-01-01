// tests/process-modules/pinned-workspace-role-tracking.test.mjs
//
// T04 — "Render an author, reviewer, same-subject resume, changed candidate,
// repair and next pass on one Workplace." The runtime progress identity is
//
//     (Workplace, node, role, review subject digest, pass/work key)
//
// The physical Workplace directory scopes Workplace + work key (the
// WorkplaceRef carries the workKey); the tracker FILENAME scopes node + role +
// review subject. Everything here runs on ONE Workplace per pass: first
// materialization AND repeated reuse of the existing workspace.
//
// Falsifiable expectations per render: correct assistance, tools, input
// versions, tracker and cursor. Prior files survive. Reviewer independence and
// read-only behavior hold.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const { materializePinnedWorkspace, assertDeskInvariants } = await import(
  '../../dist/process-modules/application/pinned-workspace-materializer.js'
);
const { buildPrompt } = await import('../../tracker-view/claude-runner.mjs');

const encoder = new TextEncoder();

const AUTHOR_TRACKER = [
  '# Author tracker',
  '- process_run_id: `{PROCESS_RUN_ID}`',
  '- node_id: `{NODE_ID}`',
  '- execution_id: `{EXECUTION_ID}`',
  '- input_snapshot_hash: `{INPUT_SNAPSHOT_HASH}`',
  '## Author Steps',
  '- [ ] 1. draft the product',
  '- [ ] 2. submit the candidate set',
  '',
].join('\n');

const REVIEWER_TRACKER = [
  '# Reviewer tracker',
  '- process_run_id: `{PROCESS_RUN_ID}`',
  '- node_id: `{NODE_ID}`',
  '- execution_id: `{EXECUTION_ID}`',
  '- input_snapshot_hash: `{INPUT_SNAPSHOT_HASH}`',
  '## Reviewer Steps',
  '- [ ] 1. reconstruct the result from the candidate',
  '- [ ] 2. record the verdict',
  '',
].join('\n');

const CALL_TEMPLATE = '{"task_id":"FILL_INTEGER_MACHINE_BOUND_TASK_ID","payload":{}}\n';
const NODE_ID = 'cell-node';
const MODULE_REF_NAME = 'test-module';
const WORKPLACE_PASS_1 = 'workplace/10/test-module@1.0.0/cell-a/pass-1';
const WORKPLACE_PASS_2 = 'workplace/10/test-module@1.0.0/cell-a/pass-2';

const AUTHOR_TOOLS = ['task_get', 'artifact_create', 'worker_done', 'Read', 'Write', 'Edit'];
// Formalization-shaped reviewer profile: read + typed submission, NO Write/Edit.
const REVIEWER_TOOLS = [
  'task_get', 'candidate_read', 'product_read', 'product_submit', 'worker_done',
  'Read', 'Glob', 'Grep',
];

function subjectDigest(subjectRef) {
  return createHash('sha256').update(subjectRef).digest('hex').slice(0, 12);
}

function buildPackage() {
  const resources = [
    {
      logicalId: 'author-tracker',
      relativePath: 'package/resources/author-tracker.md',
      kind: 'template',
      content: AUTHOR_TRACKER,
    },
    {
      logicalId: 'reviewer-tracker',
      relativePath: 'package/resources/reviewer-tracker.md',
      kind: 'template',
      content: REVIEWER_TRACKER,
    },
    {
      logicalId: 'call',
      relativePath: 'package/resources/submit-call-template.json',
      kind: 'template',
      content: CALL_TEMPLATE,
    },
  ].map(resource => ({
    ...resource,
    digest: `${resource.logicalId}-digest`,
    bytes: encoder.encode(resource.content),
  }));
  const projectionResources = resources.map(
    ({ content: _c, bytes: _b, ...item }) => item,
  );
  const storedResources = resources.map(
    ({ relativePath: _p, content: _c, ...item }) => item,
  );
  const assistance = [{
    nodeId: NODE_ID,
    mode: 'intensive',
    budgets: { maxTokensPerBlock: 100, maxBlocksPerEvent: 4 },
    events: [{
      event: 'post-tool-success',
      blocks: [
        { kind: 'current-step', content: 'Continue {NODE_ID} from {TRACKER_PATH}.' },
        { kind: 'allowed-tools', content: '{ALLOWED_TOOLS}' },
      ],
    }],
  }];
  return {
    projection: {
      installationId: 7,
      moduleRef: `${MODULE_REF_NAME}@1.0.0`,
      packageDigest: 'package-digest',
      storeLocation: 'mem://verified-package',
      nodeId: NODE_ID,
      skills: {},
      templates: projectionResources.filter(r => r.kind === 'template'),
      checklists: [],
      instructions: [],
      allResources: projectionResources,
      description: {},
    },
    storedPackage: {
      manifest: { assistance },
      resources: storedResources,
      packageDigest: 'package-digest',
      storedAt: 'mem://verified-package',
    },
  };
}

const PACKAGE = buildPackage();

/**
 * One materialization of one role on the shared Workplace. The task metadata
 * mirrors exactly what production-cell-node-executor.ensureRoleProjection
 * writes: workplace_ref, process_node_id, role, subject_candidate_set_ref
 * (reviewer only) and work_key (pass-N).
 */
function render(root, {
  executionId,
  role,
  subjectRef = null,
  workKey = 'pass-1',
  inputHash,
  taskId = 1,
  recoveryFeedback = null,
}) {
  const isReviewer = role === 'reviewer';
  const profile = {
    id: isReviewer ? 'test-reviewer' : 'test-author',
    trackerTemplate: isReviewer
      ? 'package/resources/reviewer-tracker.md'
      : 'package/resources/author-tracker.md',
    workspaceTemplates: [],
    callTemplates: ['package/resources/submit-call-template.json'],
    checklists: [],
    outputSchema: { id: isReviewer ? 'factory.review-verdict.v1' : 'test.product.v1' },
    allowedTools: isReviewer ? REVIEWER_TOOLS : AUTHOR_TOOLS,
    semanticSkill: isReviewer ? 'saga-reviewer' : 'saga-author',
    retryPolicy: { maxAttempts: 5 },
  };
  const metadata = {
    process_run_id: 10,
    process_node_id: NODE_ID,
    workplace_ref: workKey === 'pass-1' ? WORKPLACE_PASS_1 : WORKPLACE_PASS_2,
    production_cell_id: 'cell-a',
    work_key: workKey,
    role,
    process_input_hash: inputHash,
    ...(subjectRef ? { subject_candidate_set_ref: subjectRef } : {}),
    ...(recoveryFeedback ? { recovery_feedback: recoveryFeedback } : {}),
  };
  return materializePinnedWorkspace({
    ...PACKAGE,
    projection: { ...PACKAGE.projection, executionProfileId: profile.id },
    workspaceRoot: root,
    module: {
      identity: { name: MODULE_REF_NAME, version: '1.0.0', kind: 'formalization' },
      flow: { nodes: [] },
    },
    profile,
    projectId: 1,
    epicId: 1,
    task: { id: taskId, metadata },
    executionId,
    workerId: `worker-${executionId}`,
  });
}

function sharedWorkplaceDirectory(desk) {
  return path.dirname(desk.trackerAbsolutePath);
}

test('T04: author, reviewer, same-subject resume, changed candidate, repair and next pass on one Workplace', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'saga-t04-role-tracking-'));
  try {
    // ------------------------------------------------------------------
    // 1. Author first materialization.
    // ------------------------------------------------------------------
    const author = render(root, {
      executionId: 'e-a1', role: 'author', inputHash: 'hash-author-input', taskId: 11,
    });
    assertDeskInvariants(author);
    assert.deepEqual(author.progressIdentity,
      { role: 'author', subjectDigest: null, workKey: 'pass-1' });
    assert.equal(author.trackerWritePolicy, 'worker',
      'author profile grants Write/Edit, so the worker owns the cursor');
    assert.equal(path.basename(author.trackerAbsolutePath),
      'project-1-formalization-node-cell-node-author.md');
    assert.match(readFileSync(author.trackerAbsolutePath, 'utf8'), /# Author tracker/);
    assert.match(readFileSync(author.trackerAbsolutePath, 'utf8'),
      /- input_snapshot_hash: `hash-author-input`/);
    // Assistance points at the author tracker and declares the author tools.
    const authorAssistance = JSON.parse(
      readFileSync(path.join(root, author.executionDirectory, 'agent-assistance.json'), 'utf8'),
    );
    const authorStepBlock = authorAssistance.events[0].blocks
      .find(block => block.kind === 'current-step');
    assert.match(authorStepBlock.content, /node-cell-node-author\.md\.$/);
    const authorToolsBlock = authorAssistance.events[0].blocks
      .find(block => block.kind === 'allowed-tools');
    assert.match(authorToolsBlock.content, /Write/);

    // The author "works": ticks its first step (what the model would do).
    const authorTrackerPath = author.trackerAbsolutePath;
    writeFileSync(authorTrackerPath,
      readFileSync(authorTrackerPath, 'utf8').replace('- [ ] 1. draft', '- [x] 1. draft'));

    // ------------------------------------------------------------------
    // 2. Reviewer materialization for subject CS-1 (same Workplace, same node).
    //    The reviewer profile has NO Write/Edit tools.
    // ------------------------------------------------------------------
    const subject1 = 'managed-candidate-set:101';
    const d1 = subjectDigest(subject1);
    const reviewer = render(root, {
      executionId: 'e-r1', role: 'reviewer', subjectRef: subject1,
      inputHash: 'hash-review-input-1', taskId: 12,
    });
    assertDeskInvariants(reviewer);
    assert.deepEqual(reviewer.progressIdentity,
      { role: 'reviewer', subjectDigest: d1, workKey: 'pass-1' });
    assert.equal(reviewer.trackerWritePolicy, 'runtime',
      'read-only reviewer profile: the runtime owns the tracker');
    assert.notEqual(reviewer.trackerAbsolutePath, author.trackerAbsolutePath,
      'reviewer must never resolve to the author tracker');
    assert.equal(path.basename(reviewer.trackerAbsolutePath),
      `project-1-formalization-node-cell-node-reviewer-subject-${d1}.md`);
    const reviewerTracker = readFileSync(reviewer.trackerAbsolutePath, 'utf8');
    assert.match(reviewerTracker, /# Reviewer tracker/,
      'rendered from the REVIEWER template, not the author template');
    assert.doesNotMatch(reviewerTracker, /# Author tracker/);
    assert.doesNotMatch(reviewerTracker, /- \[x\] 1\. draft/,
      'no inherited author completion');
    assert.match(reviewerTracker, /- \[ \] 1\. reconstruct/,
      'reviewer cursor starts at its own first unchecked step');
    assert.match(reviewerTracker, /- input_snapshot_hash: `hash-review-input-1`/,
      'reviewer tracker carries the reviewer input version');
    // The author's tracker survived untouched.
    assert.match(readFileSync(authorTrackerPath, 'utf8'), /- \[x\] 1\. draft/);
    // Reviewer assistance declares the reviewer (read-only) tools.
    const reviewerAssistance = JSON.parse(
      readFileSync(path.join(root, reviewer.executionDirectory, 'agent-assistance.json'), 'utf8'),
    );
    const reviewerToolsBlock = reviewerAssistance.events[0].blocks
      .find(block => block.kind === 'allowed-tools');
    assert.doesNotMatch(reviewerToolsBlock.content, /Write|Edit/);
    assert.match(reviewerToolsBlock.content, /product_submit/);
    const reviewerStepBlock = reviewerAssistance.events[0].blocks
      .find(block => block.kind === 'current-step');
    assert.match(reviewerStepBlock.content, new RegExp(`reviewer-subject-${d1}\\.md\\.$`));

    // Reviewer "works": ticks its first step on its own tracker.
    writeFileSync(reviewer.trackerAbsolutePath,
      reviewerTracker.replace('- [ ] 1. reconstruct', '- [x] 1. reconstruct'));

    // ------------------------------------------------------------------
    // 3. Same-subject resume (reviewer retry on the SAME author CandidateSet).
    // ------------------------------------------------------------------
    const reviewerResume = render(root, {
      executionId: 'e-r2', role: 'reviewer', subjectRef: subject1,
      inputHash: 'hash-review-input-1', taskId: 12,
    });
    assert.equal(reviewerResume.trackerAbsolutePath, reviewer.trackerAbsolutePath,
      'same (workplace, node, role, subject) → same tracker');
    const resumedTracker = readFileSync(reviewerResume.trackerAbsolutePath, 'utf8');
    assert.match(resumedTracker, /- \[x\] 1\. reconstruct/,
      'valid progress on the same subject is retained');
    assert.match(resumedTracker, /- execution_id: `e-r2`/,
      'machine bindings are refreshed for the new execution');

    // ------------------------------------------------------------------
    // 4. Changed candidate: the repaired author seals a NEW CandidateSet.
    // ------------------------------------------------------------------
    const subject2 = 'managed-candidate-set:102';
    const d2 = subjectDigest(subject2);
    assert.notEqual(d2, d1);
    const reviewerNewSubject = render(root, {
      executionId: 'e-r3', role: 'reviewer', subjectRef: subject2,
      inputHash: 'hash-review-input-2', taskId: 13,
    });
    assert.notEqual(reviewerNewSubject.trackerAbsolutePath, reviewer.trackerAbsolutePath,
      'a new review subject never inherits the previous subject tracker');
    const newSubjectTracker = readFileSync(reviewerNewSubject.trackerAbsolutePath, 'utf8');
    assert.match(newSubjectTracker, /# Reviewer tracker/);
    assert.doesNotMatch(newSubjectTracker, /- \[x\] 1\. reconstruct/,
      'no approval/completed work inherited from the previous subject');
    assert.match(newSubjectTracker, /- input_snapshot_hash: `hash-review-input-2`/);
    // History stays readable: the CS-1 reviewer tracker and the author tracker.
    assert.equal(existsSync(reviewer.trackerAbsolutePath), true);
    assert.match(readFileSync(reviewer.trackerAbsolutePath, 'utf8'), /- \[x\] 1\. reconstruct/);
    assert.equal(existsSync(authorTrackerPath), true);

    // ------------------------------------------------------------------
    // 5. Repair: the author returns (gate rejected) on the SAME pass.
    // ------------------------------------------------------------------
    const repair = render(root, {
      executionId: 'e-a2', role: 'author', inputHash: 'hash-author-input', taskId: 11,
      recoveryFeedback: {
        schemaVersion: 'factory.production-cell-recovery-feedback.v1',
        issue: { reasonCode: 'gate-author-repair-required', findings: [
          { code: 'provider:x', message: 'criterion AC-1 is not demonstrated' },
        ] },
      },
    });
    assert.equal(repair.trackerAbsolutePath, authorTrackerPath,
      'author repair on the same Workplace/pass retains the author tracker');
    assert.match(readFileSync(repair.trackerAbsolutePath, 'utf8'), /- \[x\] 1\. draft/,
      'author progress survives the repair round');
    assert.equal(repair.recoveryFeedback.present, true);
    assert.ok(existsSync(path.join(root, repair.executionDirectory, 'recovery-feedback.json')));

    // ------------------------------------------------------------------
    // 6. Next pass (work_key pass-2 → its own Workplace): fresh progress,
    //    pass-1 files survive as history.
    // ------------------------------------------------------------------
    const nextPass = render(root, {
      executionId: 'e-a3', role: 'author', workKey: 'pass-2',
      inputHash: 'hash-author-input-2', taskId: 14,
    });
    assert.equal(path.basename(nextPass.trackerAbsolutePath),
      'project-1-formalization-node-cell-node-author.md',
      'same node+role filename inside the pass-2 Workplace directory');
    assert.notEqual(sharedWorkplaceDirectory(nextPass), sharedWorkplaceDirectory(author),
      'pass-2 is a different Workplace (workKey is part of WorkplaceRef)');
    const nextPassTracker = readFileSync(nextPass.trackerAbsolutePath, 'utf8');
    assert.match(nextPassTracker, /# Author tracker/);
    assert.doesNotMatch(nextPassTracker, /- \[x\] 1\. draft/,
      'next pass starts with a fresh cursor');
    assert.match(nextPassTracker, /- input_snapshot_hash: `hash-author-input-2`/);
    // All pass-1 history is still on disk and readable.
    assert.match(readFileSync(authorTrackerPath, 'utf8'), /- \[x\] 1\. draft/);
    assert.equal(existsSync(reviewer.trackerAbsolutePath), true);
    assert.equal(existsSync(reviewerNewSubject.trackerAbsolutePath), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Read-only reviewer, worker-facing: the runner prompt must NOT ask a profile
// without Write/Edit to update the tracker. It points at the runtime-owned
// progress channel (typed product + worker_done receipt) instead, and names
// the reviewer's OWN subject-scoped tracker to read.
// ---------------------------------------------------------------------------

function promptFixture(root, { allowedToolIds, processWorkspace, isReview }) {
  const skills = path.join(root, 'skills');
  for (const name of ['protocol', 'author', 'reviewer']) {
    const file = path.join(skills, name, 'SKILL.md');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `instructions:${name}`, 'utf8');
  }
  const skillPaths = {
    protocol: path.join(skills, 'protocol', 'SKILL.md'),
    author: path.join(skills, 'author', 'SKILL.md'),
    reviewer: path.join(skills, 'reviewer', 'SKILL.md'),
  };
  return {
    assignment: {
      taskId: 12,
      skill: 'saga-reviewer',
      repository: { name: 'product', local_path: root },
      execution_id: 'e-r1',
      task: {
        id: 12,
        title: 'review',
        status: isReview ? 'review_in_progress' : 'in_progress',
        tags: '[]',
        task_kind: 'formalization.review',
        workflow_stage: 'formalization',
        execution_mode: 'tracker_only',
      },
    },
    project: { id: 1, name: 't04' },
    workerId: 'worker-e-r1',
    workspaceRoot: root,
    sagaSkillRoot: path.join(root, 'unused'),
    resolvedProfile: null,
    processWorkspace,
    launchSpec: {
      installationId: 7,
      allowedToolIds,
      role: {
        protocolSkill: 'protocol',
        semanticSkill: 'author',
        reviewSkill: 'reviewer',
      },
      resolveSkill: name => skillPaths[name] ?? null,
    },
  };
}

test('T04: read-only reviewer prompt forbids tracker edits and names its own subject tracker', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'saga-t04-readonly-'));
  try {
    const subject1 = 'managed-candidate-set:201';
    const d1 = subjectDigest(subject1);
    const reviewer = render(root, {
      executionId: 'e-r1', role: 'reviewer', subjectRef: subject1,
      inputHash: 'hash-review-input-1', taskId: 12,
    });
    const reviewerPrompt = buildPrompt(promptFixture(root, {
      allowedToolIds: REVIEWER_TOOLS,
      processWorkspace: reviewer,
      isReview: true,
    }));
    assert.match(reviewerPrompt,
      new RegExp(`tracker_path=.*reviewer-subject-${d1}\\.md`),
      'the prompt names the reviewer OWN subject-scoped tracker');
    assert.match(reviewerPrompt,
      /The tracker is runtime-owned for this read-only profile\. Do not try to modify it; record findings in the typed product and worker_done receipt\./);
    assert.doesNotMatch(reviewerPrompt,
      /e\. Update the exact tracker after every completed step/,
      'a read-only reviewer is never asked to edit a file it cannot write');

    const author = render(root, {
      executionId: 'e-a1', role: 'author', inputHash: 'hash-author-input', taskId: 11,
    });
    const authorPrompt = buildPrompt(promptFixture(root, {
      allowedToolIds: AUTHOR_TOOLS,
      processWorkspace: author,
      isReview: false,
    }));
    assert.match(authorPrompt,
      new RegExp(`tracker_path=.*node-cell-node-author\\.md`));
    assert.match(authorPrompt,
      /e\. Update the exact tracker after every completed step/,
      'a write-capable author owns its tracker cursor');
    assert.doesNotMatch(authorPrompt, /runtime-owned for this read-only profile/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
