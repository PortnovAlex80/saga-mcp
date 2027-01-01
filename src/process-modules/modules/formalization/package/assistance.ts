/**
 * Package-owned assistance for Formalization LM nodes.
 *
 * Mirrors the Discovery assistance pattern: the module owns the guidance; the
 * runtime hydrates machine-known placeholders and delivers the selected event
 * through the generic Claude hook (structured-context-hook.mjs). No platform
 * component switches on a Formalization node or task name.
 *
 * Every Formalization LM node follows the same conveyor mechanic:
 *   1. Read the tracker (program counter) — first unchecked item is the step.
 *   2. Read recovery-feedback.json / review-feedback.json when present.
 *   3. Do ONLY the current step; update the tracker immediately.
 *   4. Submit via the materialized MCP call template; read it back + checklist.
 *   5. Call worker_done exactly once when the submission is durable.
 */

import type { AgentAssistanceDefinition } from '../../../domain/spi/agent-assistance.js';

const COMMON_BUDGETS = Object.freeze({
  maxTokensPerBlock: 220,
  maxBlocksPerEvent: 7,
  maxRetriesBeforeEscalate: 2,
});

const commonResourceBlocks = Object.freeze([
  {
    kind: 'resource-path' as const,
    content:
      'Tracker/program counter: {TRACKER_PATH}. Materialized call files: {CALL_FILES}. Checklists: {CHECKLISTS}.',
  },
  {
    kind: 'allowed-tools' as const,
    content: '{ALLOWED_TOOLS}',
  },
]);

function formalizationAssistance(args: {
  nodeId: string;
  goal: string;
  completion: string;
}): AgentAssistanceDefinition {
  return {
    nodeId: args.nodeId,
    mode: 'intensive',
    budgets: COMMON_BUDGETS,
    events: [
      {
        event: 'step-enter',
        blocks: [
          { kind: 'goal', content: args.goal },
          {
            kind: 'current-step',
            content:
              'You are in Flow node {NODE_ID}. Read {TRACKER_PATH}; its first unchecked item is the exact inner step.',
          },
          {
            kind: 'next-action',
            content:
              'Work only on that unchecked tracker item. Update the tracker immediately after durable evidence exists.',
          },
          ...commonResourceBlocks,
          { kind: 'completion-criteria', content: args.completion },
        ],
      },
      {
        event: 'post-tool-success',
        blocks: [
          { kind: 'goal', content: args.goal },
          {
            kind: 'current-step',
            content:
              'Remain in Flow node {NODE_ID}. Re-open {TRACKER_PATH}; the first unchecked item is authoritative.',
          },
          {
            kind: 'next-action',
            content:
              'Record the completed action in the tracker, then execute only the next unchecked item. Never skip the final worker_done step.',
          },
          ...commonResourceBlocks,
          { kind: 'completion-criteria', content: args.completion },
        ],
      },
      {
        event: 'post-tool-error',
        blocks: [
          { kind: 'goal', content: args.goal },
          {
            kind: 'current-step',
            content:
              'The last tool failed while executing the first unchecked item in {TRACKER_PATH}. Stay on that item.',
          },
          {
            kind: 'next-action',
            content:
              'Use the MCP error as repair feedback. Correct the existing materialized call file in place, re-read it and its checklist, then retry the same operation.',
          },
          {
            kind: 'retry-instruction',
            content:
              'Do not reconstruct the call from memory, invent identifiers, skip the rejected step, or call worker_done before the domain submission succeeds.',
          },
          ...commonResourceBlocks,
        ],
      },
      {
        event: 'resume',
        blocks: [
          { kind: 'goal', content: args.goal },
          {
            kind: 'current-step',
            content:
              'This is a resumed execution. Read {TRACKER_PATH} and recovery-feedback.json when present; continue at the first unchecked item.',
          },
          {
            kind: 'next-action',
            content:
              'Reuse accepted work and the existing materialized call file. Repair only the rejected fields described by durable feedback.',
          },
          ...commonResourceBlocks,
          { kind: 'completion-criteria', content: args.completion },
        ],
      },
    ],
  };
}

export const FORMALIZATION_AGENT_ASSISTANCE: readonly AgentAssistanceDefinition[] =
  Object.freeze([
    formalizationAssistance({
      nodeId: 'define-product-contract',
      goal:
        'Carry the request, beneficiary, observable success, constraints, negative outcomes and uncertainty forward; write the smallest complete example from the user\'s actual starting position; separate hypothesis from accepted scope; then produce brief → PRD (one success statement per independent outcome) → FR/NFR/RULE with exact lineage.',
      completion:
        'The tracker records the complete example and the outcome table; every excluded or deferred goal carries grounds and authority; the brief, PRD and each FR/NFR/RULE artifact exist with correct derived_from traces and read-back hashes; unsupported narrowing is flagged with an owner instead of silently dropped; the checklist passes and worker_done is called exactly once.',
    }),
    formalizationAssistance({
      nodeId: 'model-use-cases',
      goal:
        'Read the success statements and original evidence; walk every result forward BEFORE splitting; derive use cases by user intent (never automatic 1-FR→1-UC); mark each precondition authorized|supplied; record handoffs with what transfers; then write the first OUTCOME_MAP artifact (file before create) and the UC artifacts with covers/derived_from traces.',
      completion:
        'The tracker holds one walk row per outcome; the outcome map resolves (every supplied requirement names a supplier step, every step names an accepted UC, sources anchor to this run) or the missing supplier is an unresolvedGaps entry with an owner; every UC has its traces read back; the checklist passes and worker_done is called exactly once.',
    }),
    formalizationAssistance({
      nodeId: 'define-acceptance-contract',
      goal:
        'Design each accepted outcome as an independently decidable whole (authorized start → critical handoffs → observable end, plus what would fail even if all atomic checks passed); write atomic criteria; link criteria to outcomes; then register the SUCCESSOR OUTCOME_MAP with atomicCriterionIds filled (file before create, parentArtifactId = the first map).',
      completion:
        'Every outcome has a whole-result design and at least one owned atomic criterion (or an open acceptance-owned gap); every AC has derived_from traces to UC and FR/NFR read back; the successor map is registered and chained to the first map; the checklist passes and worker_done is called exactly once.',
    }),
    formalizationAssistance({
      nodeId: 'reconcile-what',
      goal:
        'Examine composition as well as trace coverage: walk the accepted outcome map (suppliers, UC codes, criterion ownership) on top of the canonical edge walk; repair only unambiguous trace gaps; every content defect becomes a precise remaining_gaps finding owned by its desk — never a silent pass and never an edit of owned content.',
      completion:
        'Both walks are recorded in the tracker; every repair is materialized via trace_add and read back; every unfixed defect is a remaining_gaps entry with owner and first unsupported link; the reconciliation report is submitted via product_submit, the checklist passes and worker_done is called exactly once.',
    }),
    formalizationAssistance({
      nodeId: 'define-architecture-contract',
      goal:
        'Read the accepted outcomes, criteria, constraints and unresolved findings together; trace each outcome\'s real path through the proposed components (who supplies each handoff, where parts assemble, who can change the seam); then write the SRS with §D2 decomposition and the cross-cutting decisions represented once.',
      completion:
        'The tracker\'s outcome-path table names a supplier and consumer expectation for every map handoff; the SRS artifact exists with a derived_from → PRD trace; §D2 covers every accepted AC exactly once; the Invariant Registry and Port Registry are present where required; the checklist passes and worker_done is called exactly once.',
    }),
  ]);
