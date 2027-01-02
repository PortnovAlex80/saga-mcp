import type { ProcessModuleDefinition } from '../../../process-modules/domain/process-module.js';
import { processModuleKey, type ProcessModuleReference } from '../../../process-modules/domain/process-module.js';
import { requireAcceptedSingletonCellItem } from '../../../process-modules/application/production-cell-output.js';
import { FACTORY_REVIEW_VERDICT_SCHEMA, type FactoryReviewOutcomeDecision,
  type FactoryReviewVerdictProduct } from '../../../process-modules/application/review-verdict-check-provider.js';
import { outcomeKeysOf } from '../../../process-modules/application/outcome-map-contract.js';
import { MAX_PLANNING_PASSES, routePlanningVerdict } from '../domain/planning-review-route.js';
import { recordFormalizationFinding } from './development-correction-findings.js';
import { developmentWorkItems } from '../domain/development-work-items.js';
import { ARCHITECTURE_AMENDMENT_SCHEMA, decodeArchitectureAmendment,
  type AcceptedArchitectureAmendment } from '../domain/architecture-amendment.js';
import type {
  KernelHandler,
  KernelHandlerContext,
  KernelHandlerResult,
} from '../../../process-modules/application/kernel-handler-registry.js';
import type {
  NodeExecutionReceipt,
  NodeExecutionResult,
} from '../../../process-modules/application/node-executor.js';
import type {
  ProcessOutputPayloadResolver,
} from '../../../process-modules/application/lifecycle-orchestrator.js';
import type {
  ProcessModuleExecutionContext,
} from '../../../process-modules/application/process-module-executor.js';
import type { ProcessModuleOutput } from '../../../process-modules/persistence/process-run.js';
import type {
  IssueProcessOutcomeCertificateCommand,
} from '../../../process-modules/persistence/process-outcome-certificate.js';
import { sha256Hex } from '../../../shared/canonical-json.js';
import type {
  ModuleCompletion,
} from '../../../process-modules/domain/spi/module-completion.js';
import type {
  ProcessModuleOutputEnvelope,
  ProductRef,
} from '../../../process-modules/domain/spi/production-envelope.js';
import {
  DEVELOPMENT_KERNEL_HANDLER_IDS,
  type DevelopmentModuleInstallationDependencies,
  type DevelopmentOutputRecord,
  type DevelopmentOutputRepository,
} from '../domain/development-kernel-ports.js';
import {
  DEVELOPMENT_CERTIFICATE_SCHEMA,
  DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
  DEVELOPMENT_TASK_GRAPH_SCHEMA,
  INTEGRATED_CANDIDATE_SCHEMA,
  INTEGRATED_SOURCE_CANDIDATE_SCHEMA,
  VERIFIED_INTEGRATION_BUNDLE_SCHEMA,
  type ContentAddressedReference,
  type DevelopmentCase,
  type DevelopmentSettlementInput,
} from '../domain/development-schemas.js';
import {
  buildDevelopmentCertificatePayload,
  hashDevelopmentTaskGraph,
  hashVerifiedIntegrationBundle,
  type DevelopmentSettlementResult,
} from '../domain/development-settlement-policy.js';
import { DEVELOPMENT_PROCESS_MODULE_REF } from '../../../process-modules/modules/development/development-process-module.js';
import {
  buildCanonicalDevelopmentTaskGraph,
  decodeDevelopmentTaskGraphProposal,
} from '../domain/development-task-graph.js';
import { decodeScenarioMap, validateScenarioBaseline, validateScenarioAssignments, validateAcceptedCoverage, SCENARIO_MAP_SCHEMA } from '../domain/scenario-map.js';

export const DEVELOPMENT_NODE_IDS = {
  planner: 'plan-task-graph',
  resolveTaskGraph: 'resolve-task-graph',
  settlement: 'settle-development',
  freezeIntegratedCandidate: 'freeze-integrated-candidate',
  bindRunnableCandidate: 'bind-runnable-candidate',
} as const;

/**
 * Build the kernel handlers for the Development module Flow.
 *
 * The planner proposes a graph, the resolver freezes it, universal Production
 * Cells produce implementation and verification products, and settlement
 * evaluates their sealed CandidateSets.
 */
export function createDevelopmentKernelHandlers(
  deps: DevelopmentModuleInstallationDependencies,
  moduleRef: ProcessModuleReference = DEVELOPMENT_PROCESS_MODULE_REF,
): Record<string, KernelHandler> {
  return {
    [DEVELOPMENT_KERNEL_HANDLER_IDS.bindCorrectionChain]: createCorrectionChainBindingHandler(deps),
    [DEVELOPMENT_KERNEL_HANDLER_IDS.bindScenarioPlan]: createScenarioPlanBindingHandler(deps, moduleRef),
    [DEVELOPMENT_KERNEL_HANDLER_IDS.routePlanningReview]: createPlanningReviewRouter(deps, moduleRef),
    [DEVELOPMENT_KERNEL_HANDLER_IDS.stopForArchitectureReview]: createArchitectureReviewStop(deps, moduleRef),
    [DEVELOPMENT_KERNEL_HANDLER_IDS.bindArchitectureAmendment]: createArchitectureAmendmentBinding(deps, moduleRef),
    [DEVELOPMENT_KERNEL_HANDLER_IDS.resolveTaskGraph]: createTaskGraphResolver(deps, moduleRef),
    [DEVELOPMENT_KERNEL_HANDLER_IDS.freezeIntegratedCandidate]:
      createIntegratedCandidateFreezeHandler(deps),
    [DEVELOPMENT_KERNEL_HANDLER_IDS.bindRunnableCandidate]:
      createRunnableCandidateBindingHandler(deps),
    [DEVELOPMENT_KERNEL_HANDLER_IDS.settle]:
      createDevelopmentSettlementHandler(deps, moduleRef),
  };
}

/**
 * Correction chain entry (technical cards §7.3): the planning flow's pass
 * number IS the chain's substantive pass number.
 *
 * A normal run creates the chain lazily and starts at pass 1 (the chain
 * records pass 1 'original' with the chain). A revision continuation run
 * carries `correctionChain` in the stage input — the mapped
 * `$.continuation.externalBaseline.revision.correctionChain` — and the first
 * scenario-analysis workplace starts at the CHAIN's current pass, not at 1,
 * so the five-pass budget spans the correction, not one workshop's loop.
 */
function createCorrectionChainBindingHandler(
  deps: DevelopmentModuleInstallationDependencies,
): KernelHandler {
  return ctx => {
    const developmentCase = requireDevelopmentCase(ctx);
    const mapped = isRecord(ctx.frame.runInput)
      ? (ctx.frame.runInput as Record<string, unknown>).correctionChain : undefined;
    const chainBinding = isRecord(mapped)
      && typeof mapped.chainId === 'string' && mapped.chainId.trim() !== ''
      && Number.isSafeInteger(mapped.passNumber) && Number(mapped.passNumber) >= 1
      && Number.isSafeInteger(mapped.passLimit) && Number(mapped.passLimit) >= 1
      ? { chainId: mapped.chainId as string, passNumber: Number(mapped.passNumber), passLimit: Number(mapped.passLimit) }
      : null;
    let planningPass = 1;
    let chainId: string | null = null;
    if (deps.correctionChain) {
      const order = deps.correctionChain.resolveOrder(ctx.processRunId);
      if (!order) {
        // The chain budget is an ORDER construct. A run attached to no order
        // (an isolated workshop drive) has nothing to budget: it starts at
        // pass 1 exactly as before the chain existed. A mapped chain with no
        // order, though, is a foreign continuation and is refused.
        if (chainBinding) {
          throw new Error(`${ctx.node.id}: the continuation carries a correction chain`
            + ` but the process run is attached to no order`);
        }
        return { event: 'bound', production: {
          schema: 'factory.development-correction-context.v1',
          artifactRef: `development-correction-context:${ctx.processRunId}:no-order`,
          contentHash: 'no-order',
          bindings: { developmentCase, planningPass: 1 },
        } };
      }
      chainId = deps.correctionChain.ensureChain(order.orderRef, order.rootLifecycleRunId);
      const chainPass = deps.correctionChain.currentPass(chainId);
      if (chainBinding) {
        // The continuation's record is authoritative about WHERE the revision
        // enters; a mismatch means a stale or foreign continuation snapshot.
        if (chainBinding.chainId !== chainId) {
          throw new Error(`${ctx.node.id}: continuation correction chain ${chainBinding.chainId}`
            + ` does not match the order's chain ${chainId}`);
        }
        if (chainBinding.passNumber !== chainPass) {
          throw new Error(`${ctx.node.id}: continuation correction chain is at pass ${chainPass},`
            + ` but the continuation snapshot claims ${chainBinding.passNumber}`);
        }
      }
      planningPass = chainPass;
      if (planningPass > MAX_PLANNING_PASSES) {
        return exhaustedStop(ctx, planningPass, 'planning', chainBinding);
      }
    }
    const chainPass = planningPass;
    const bindings = {
      developmentCase,
      // The LOCAL planning pass of THIS process run (the scenario cell's work
      // key is bound to it). The chain pass is the ORDER-level budget and
      // travels in `correctionChain` below. A fresh run — including a
      // revision continuation's suffix — starts its local planning at pass 1:
      // there is no previous planning review in this process run to revise
      // from, and a pass-2 work key would demand one (§7.3 — the chain budget
      // spans the correction, not one workshop's local loop).
      planningPass: 1,
      ...(chainId ? { correctionChain: chainBinding
        ? { ...chainBinding }
        : { chainId, passNumber: chainPass, passLimit: MAX_PLANNING_PASSES } } : {}),
    };
    const contentHash = sha256Hex(bindings);
    return { event: 'bound', production: {
      schema: 'factory.development-correction-context.v1',
      artifactRef: `development-correction-context:${ctx.processRunId}:${contentHash}`,
      contentHash, bindings,
    } };
  };
}

/** The explicit no-sixth-pass stop: the exact pass, the ledger's reason and
 *  the unresolved target — a certificate, never an engine crash. */
function exhaustedStop(
  ctx: KernelHandlerContext,
  planningPass: number,
  target: string,
  chainBinding: { chainId: string; passNumber: number; passLimit: number } | null,
): KernelHandlerResult {
  const body = {
    schemaVersion: 'factory.development-correction-context.v1',
    processRunId: ctx.processRunId,
    resolutionStatus: 'exhausted',
    correctionTarget: target,
    planningPass,
    reason: 'CORRECTION_CHAIN_EXHAUSTED: the correction chain has no sixth pass; unresolved target: ' + target,
    ...(chainBinding ? { chain: chainBinding } : {}),
  };
  const contentHash = sha256Hex(body);
  return { event: 'failed', production: {
    schema: 'factory.development-correction-context.v1',
    artifactRef: `development-correction-exhausted:${ctx.processRunId}:${contentHash}`,
    contentHash, bindings: body,
  } };
}

function createScenarioPlanBindingHandler(
  deps: DevelopmentModuleInstallationDependencies,
  moduleRef: ProcessModuleReference,
): KernelHandler {
  return ctx => {
    const developmentCase = requireDevelopmentCase(ctx);
    const submission = readAcceptedDevelopmentSubmission(ctx, deps, moduleRef, 'analyse-scenarios', SCENARIO_MAP_SCHEMA);
    const decoded = decodeScenarioMap(submission.payload);
    if (!decoded.ok) throw new Error(`${ctx.node.id}: ${decoded.errors.join('; ')}`);
    const acceptedCoverage = moduleMinorAtLeast(moduleRef, 7) ? deps.readAcceptedCoverage(developmentCase) : undefined;
    const errors = [...validateScenarioBaseline(decoded.value, developmentCase),
      ...(acceptedCoverage ? validateAcceptedCoverage(decoded.value, acceptedCoverage) : [])];
    if (errors.length) throw new Error(`${ctx.node.id}: ${errors.join('; ')}`);
    const item = requireAcceptedSingletonCellItem(ctx.input, ctx.node.id);
    const pass = /^pass-([1-5])$/.exec(item.workKey);
    if (!pass) throw new Error('Invalid scenario planning pass');
    const planningPass = Number(pass[1]);
    // §7.3 — this accepted scenario map IS a substantive planning pass of the
    // order's correction chain. Recording is idempotent (a redelivery or a
    // process restart re-records the same number); a local gate repair never
    // reaches this handler and never consumes budget. Pass 1 was already
    // recorded with the chain as 'original' on a normal run, and a revision
    // continuation recorded its entry pass before this run started.
    const chain = deps.correctionChain;
    if (chain) {
      const order = chain.resolveOrder(ctx.processRunId);
      if (order) {
        try {
          chain.recordPass(chain.ensureChain(order.orderRef, order.rootLifecycleRunId), planningPass, order.lifecycleRunId);
        } catch (error) {
          if (error instanceof Error && error.message === 'CORRECTION_CHAIN_EXHAUSTED') {
            return exhaustedStop(ctx, planningPass, 'planning', null);
          }
          throw error;
        }
      }
      // An order-less run has no chain budget to record.
    }
    const route = ctx.frame.productions['route-planning-review']?.bindings;
    if (planningPass > 1 && (!isRecord(route) || route.planningPass !== planningPass)) {
      throw new Error('Previous planning review context is missing');
    }
    const amendmentBinding = ctx.frame.productions['bind-architecture-amendment']?.bindings;
    const architectureAmendments = amendmentBinding?.planningPass === planningPass
      ? amendmentBinding.architectureAmendments : route?.architectureAmendments ?? [];
    const bindings = { developmentCase, ...(acceptedCoverage ? { acceptedCoverage } : {}), scenarioMap: decoded.value, planningPass, architectureAmendments,
      ...(planningPass > 1 && route ? { previousPlan: route.previousPlan,
        previousScenarioMap: route.previousScenarioMap, reviewFeedback: route.reviewFeedback,
        reviewProductRef: route.reviewProductRef } : {}) };
    const contentHash = sha256Hex(bindings);
    return { event: 'bound', production: {
      schema: 'factory.planning-input.v1',
      artifactRef: `development-planning-input:${ctx.processRunId}:${contentHash}`,
      contentHash, bindings,
    } };
  };
}

/** true when the module ref's semver minor is at least `minor` (1.x only). */
function moduleMinorAtLeast(moduleRef: ProcessModuleReference, minor: number): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(moduleRef.version);
  if (!match) return false;
  return Number(match[1]) > 1 || Number(match[2]) >= minor;
}

function createPlanningReviewRouter(
  deps: DevelopmentModuleInstallationDependencies,
  moduleRef: ProcessModuleReference,
): KernelHandler {
  return ctx => {
    const author = requireAcceptedSingletonCellItem(ctx.input, ctx.node.id);
    const manifest = ctx.input as { schema: string; artifactRef: string; contentHash: string;
      bindings: { items: Array<{ reviewCandidateSetRef?: string }> } };
    const reviewRef = manifest.bindings.items[0]?.reviewCandidateSetRef;
    const reviewer = reviewRef ? deps.candidateSets.read(reviewRef) : null;
    if (!reviewer || reviewer.role !== 'reviewer'
      || reviewer.subjectCandidateSetRef !== author.candidateSetRef) {
      throw new Error('Exact planning review candidate is missing');
    }
    const products = reviewer.members.map(member => member.productRef)
      .filter(product => product.schemaId === FACTORY_REVIEW_VERDICT_SCHEMA);
    if (products.length !== 1) throw new Error('Planning review verdict is missing');
    const product = products[0]!;
    const submission = deps.plannerSubmissions.readByProductRef({
      processRunId: ctx.processRunId, moduleRef: processModuleKey(moduleRef),
      nodeId: 'plan-task-graph', ...product,
    });
    if (!submission || sha256Hex(submission.payload) !== product.digest) {
      throw new Error('Planning review verdict does not match its sealed product');
    }
    const verdict = submission.payload as FactoryReviewVerdictProduct;
    if (verdict.subject_candidate_set_ref !== author.candidateSetRef) {
      throw new Error('Planning review is bound to a different proposal');
    }
    // Composition review (§6.6): an approved verdict that names an unsupported
    // outcome is a change request addressed to the owner of the first
    // unsupported link, and — when the accepted solution contract carries an
    // outcome map — every accepted outcome needs a decision. The gate
    // synthesizes the same conversion for its own outcome; the kernel must
    // route on the EFFECTIVE verdict, never on the raw approved flag.
    //
    // §7.1 — a finding names the result and its source. A free-form finding
    // that restates a missing-link decision (its routing subjectRef
    // `<class>:<material>` is a prefix of the decision's first unsupported
    // link, or of `<owner>:`) carries that decision's outcome key and exact
    // link; a decision WITHOUT a matching free-form finding still becomes a
    // routable finding (`<class>:...` subjectRef). Without this, the stop
    // records a defect with no outcome key and no first unsupported link, and
    // the cross-workshop return cannot name what to repair.
    const decisions = Array.isArray(verdict.outcome_decisions) ? verdict.outcome_decisions : [];
    const missingLinkDecisions = decisions.filter(decision => decision.decision === 'missing-link');
    const matchedDecisions = new Set<FactoryReviewOutcomeDecision>();
    const ROUTABLE_LINK_PREFIX = /^([a-z-]+):/;
    const routingSubjectRefOf = (decision: FactoryReviewOutcomeDecision): string => {
      const link = decision.first_unsupported_link;
      if (link && ROUTABLE_LINK_PREFIX.test(link)) return link;
      if (decision.owner) {
        return link ? `${decision.owner}: ${link}` : `${decision.owner}:${decision.outcome_key}`;
      }
      return decision.outcome_key;
    };
    const enrichedFindings = (verdict.findings ?? []).map(finding => {
      if (typeof finding === 'string' || typeof finding.subjectRef !== 'string') return finding;
      const decision = missingLinkDecisions.find(candidate =>
        (candidate.first_unsupported_link?.startsWith(finding.subjectRef!) ?? false)
        || (candidate.owner !== undefined && finding.subjectRef!.startsWith(`${candidate.owner}:`)));
      if (!decision) return finding;
      matchedDecisions.add(decision);
      return {
        ...finding,
        outcomeKey: decision.outcome_key,
        ...(decision.first_unsupported_link
          ? { firstUnsupportedLink: decision.first_unsupported_link } : {}),
      };
    });
    const decisionFindings = missingLinkDecisions
      .filter(decision => !matchedDecisions.has(decision))
      .map(decision => ({
        message: `${decision.outcome_key}: ${decision.grounds}`,
        // A routable subjectRef: the exact link when the reviewer named one
        // WITH its routing class; a prose link is prefixed with the owner
        // class so `formalizationOwnerOfLink` can still route the finding;
        // without a link, the owner class over the affected outcome.
        subjectRef: routingSubjectRefOf(decision),
        outcomeKey: decision.outcome_key,
        ...(decision.first_unsupported_link
          ? { firstUnsupportedLink: decision.first_unsupported_link } : {}),
      }));
    const effectiveVerdict = {
      verdict: verdict.verdict === 'approved' && missingLinkDecisions.length > 0
        ? 'changes_requested'
        : verdict.verdict,
      findings: [...enrichedFindings, ...decisionFindings] as readonly
        (string | { message: string; subjectRef?: string; outcomeKey?: string; firstUnsupportedLink?: string })[],
    };
    const coverage = moduleMinorAtLeast(moduleRef, 7) ? readAcceptedCoverageOrDefault(deps, ctx) : undefined;
    if (coverage?.outcomeMap) {
      const decided = new Set(decisions.map(decision => decision.outcome_key));
      const missing = outcomeKeysOf(coverage.outcomeMap).filter(key => !decided.has(key));
      if (missing.length > 0) {
        // INVARIANT GUARD behind the gate, not a route: the planning review
        // gate already demanded these decisions (requireOutcomeDecisions) and
        // routes a missing one back to the REVIEWER. This branch can only run
        // if a verdict bypassed that gate — the stage stops loudly instead of
        // materializing an unreviewed plan.
        throw new Error(`${ctx.node.id}: planning review is missing outcome decisions for: ${missing.join(', ')}`);
      }
    }
    let route: ReturnType<typeof routePlanningVerdict>;
    try {
      route = routePlanningVerdict(effectiveVerdict, author.workKey);
    } catch (error) {
      // §7.3 — there is no sixth pass. An out-of-budget pass reaches this
      // router only through an anomaly upstream; the ledger's exhausted
      // reason becomes the explicit stop, not an engine crash.
      if (error instanceof Error && /Invalid planning pass|CORRECTION_CHAIN_EXHAUSTED/.test(error.message)) {
        return exhaustedStop(ctx, Number((/^pass-(\d+)$/.exec(author.workKey))?.[1] ?? 0), 'planning', null);
      }
      throw error;
    }
    if (route === 'approved') return {
      event: 'approved', production: manifest,
    };
    const pass = /^pass-([1-5])$/.exec(author.workKey);
    if (!pass) throw new Error('Invalid planning pass');
    const planningPass = Number(pass[1]);
    const developmentCase = requireDevelopmentCase(ctx);
    const previous = ctx.frame.productions['bind-scenario-plan']?.bindings;
    if (!isRecord(previous) || !previous.scenarioMap) throw new Error('Previous scenario map is missing');
    const previousPlan = readAcceptedDevelopmentSubmission(ctx, deps, moduleRef,
      'plan-task-graph', DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA).payload;
    const scenarioItem = requireAcceptedSingletonCellItem(ctx.frame.productions['analyse-scenarios'],
      'planning-review/scenario');
    const srsContent = route === 'architecture-revision-required' ? deps.readSrsContent(developmentCase.srs) : null;
    const sourceUnavailable = srsContent !== null && srsContent.status !== 'read';
    if (sourceUnavailable) route = 'baseline-review-required';
    const bindings = { developmentCase, planningPass: planningPass + 1,
      acceptedCoverage: previous.acceptedCoverage,
      previousScenarioMap: previous.scenarioMap, previousPlan,
      reviewFeedback: effectiveVerdict.findings, reviewProductRef: product,
      authorCandidateSetRef: author.candidateSetRef, reviewCandidateSetRef: reviewer.candidateSetRef,
      scenarioProductRef: scenarioItem.products[0], planProductRef: author.products[0],
      solutionContract: developmentCase.solutionContract, srs: developmentCase.srs,
      ...(srsContent?.status === 'read' ? { baseSrsContent: srsContent.content } : {}),
      architectureAmendments: previous.architectureAmendments ?? [],
      reviewTarget: effectiveVerdict.findings.some(f => typeof f !== 'string' && (f.subjectRef === 'architecture' || f.subjectRef?.startsWith('architecture:'))) ? 'architecture' : 'scenario-map',
      reason: route === 'exhausted' ? 'Five planning passes exhausted'
        : sourceUnavailable ? 'Accepted architecture source is unavailable'
        : route === 'architecture-revision-required' ? 'Accepted architecture requires revision'
        : route === 'baseline-review-required' ? 'Accepted baseline requires revision'
        : 'Scenario coverage requires revision' };
    const contentHash = sha256Hex(bindings);
    return { event: route, production: {
      schema: 'factory.planning-review-route.v1',
      artifactRef: `development-planning-review:${ctx.processRunId}:${contentHash}`,
      contentHash, bindings,
    } };
  };
}

function createArchitectureAmendmentBinding(
  deps: DevelopmentModuleInstallationDependencies, moduleRef: ProcessModuleReference,
): KernelHandler {
  return ctx => {
    const request = ctx.frame.productions['route-planning-review']?.bindings;
    if (!request || request.reason !== 'Accepted architecture requires revision') {
      throw new Error('Architecture revision request is missing');
    }
    const developmentCase = requireDevelopmentCase(ctx);
    const author = requireAcceptedSingletonCellItem(ctx.input, ctx.node.id);
    const manifest = ctx.input as { bindings: { items: Array<{ reviewCandidateSetRef?: string }> } };
    const reviewRef = manifest.bindings.items[0]?.reviewCandidateSetRef;
    const review = reviewRef ? deps.candidateSets.read(reviewRef) : null;
    const reviewProducts = review?.members.map(member => member.productRef)
      .filter(product => product.schemaId === FACTORY_REVIEW_VERDICT_SCHEMA) ?? [];
    if (!review || review.role !== 'reviewer' || review.subjectCandidateSetRef !== author.candidateSetRef
      || reviewProducts.length !== 1) throw new Error('Exact amendment review is missing');
    const reviewProduct = reviewProducts[0]!;
    const reviewSubmission = deps.plannerSubmissions.readByProductRef({ processRunId: ctx.processRunId,
      moduleRef: processModuleKey(moduleRef), nodeId: 'revise-architecture', ...reviewProduct });
    if (!reviewSubmission || sha256Hex(reviewSubmission.payload) !== reviewProduct.digest) {
      throw new Error('Amendment review product does not match');
    }
    const verdict = reviewSubmission.payload as FactoryReviewVerdictProduct;
    if (verdict.subject_candidate_set_ref !== author.candidateSetRef) throw new Error('Amendment review subject does not match');
    if (verdict.verdict !== 'approved') {
      if (routePlanningVerdict(verdict, author.workKey) !== 'baseline-review-required') {
        throw new Error('Amendment review does not authorize acceptance');
      }
      const bindings = { ...request, reason: 'Accepted baseline requires revision',
        sourcePlanningPass: request.planningPass,
        reviewFeedback: verdict.findings, reviewProductRef: reviewProduct,
        reviewCandidateSetRef: review.candidateSetRef, authorCandidateSetRef: author.candidateSetRef };
      const contentHash = sha256Hex(bindings);
      return { event: 'baseline-review-required', production: { schema: 'factory.planning-review-route.v1',
        artifactRef: `development-baseline-review:${ctx.processRunId}:${contentHash}`, contentHash, bindings } };
    }
    const submission = readAcceptedDevelopmentSubmission(ctx, deps, moduleRef,
      'revise-architecture', ARCHITECTURE_AMENDMENT_SCHEMA);
    const decoded = decodeArchitectureAmendment(submission.payload);
    if (!decoded.ok) throw new Error(decoded.errors.join('; '));
    const history = request.architectureAmendments as readonly AcceptedArchitectureAmendment[] | undefined;
    if (!Array.isArray(history)) throw new Error('Architecture amendment history is missing');
    const previous = history.at(-1)?.reference.hash ?? null;
    const findings = request.reviewFeedback;
    if (!Array.isArray(findings)) throw new Error('Architecture review findings are missing');
    const required = findings.flatMap(f => isRecord(f) && typeof f.subjectRef === 'string'
      && (f.subjectRef === 'architecture' || f.subjectRef.startsWith('architecture:')) ? [f.subjectRef] : []);
    if (!required.length || decoded.value.baseSrsHash !== developmentCase.srs.hash
      || decoded.value.previousAmendmentHash !== previous
      || required.some(ref => !decoded.value.addressedFindings.includes(ref))) {
      throw new Error('Architecture amendment does not address the exact request and accepted SRS');
    }
    const amendment: AcceptedArchitectureAmendment = {
      reference: { schema: submission.schema, ref: submission.artifactRef, hash: submission.contentHash },
      content: decoded.value,
    };
    const bindings = { ...request, architectureAmendments: [...history, amendment] };
    const contentHash = sha256Hex(bindings);
    return { event: 'bound', production: { schema: 'factory.architecture-amendment-binding.v1',
      artifactRef: `development-architecture-binding:${ctx.processRunId}:${contentHash}`, contentHash, bindings } };
  };
}

function createArchitectureReviewStop(
  deps: DevelopmentModuleInstallationDependencies,
  moduleRef: ProcessModuleReference,
): KernelHandler {
  return ctx => {
    const input = ctx.input as { bindings?: Record<string, unknown> } | null;
    const request = input?.bindings;
    const exhausted = request?.reason === 'Five planning passes exhausted';
    const baseline = request?.reason === 'Accepted baseline requires revision'
      || request?.reason === 'Accepted architecture source is unavailable';
    if (!request || (!exhausted && !baseline && request.reason !== 'Accepted architecture requires revision')
      || !request.srs || !request.reviewProductRef || !request.reviewFeedback) {
      throw new Error('Architecture revision request is missing');
    }
    const developmentCase = requireDevelopmentCase(ctx);
    // The lifecycle currently cannot re-enter Formalization with a revision
    // request. Seal the request in the terminal certificate rather than treating
    // the reviewed proposal as approved or publishing any task cards.
    const requestSummary = {
      target: exhausted ? request.reviewTarget ?? 'planning' : baseline ? 'formalization-baseline' : 'formalization-architecture-contract', processRunId: ctx.processRunId,
      projectId: ctx.projectId, epicId: ctx.epicId,
      planningPass: request.sourcePlanningPass ?? Number(request.planningPass) - 1,
      reason: request.reason,
      srs: request.srs, solutionContract: request.solutionContract,
      scenarioProductRef: request.scenarioProductRef, planProductRef: request.planProductRef,
      authorCandidateSetRef: request.authorCandidateSetRef,
      reviewCandidateSetRef: request.reviewCandidateSetRef,
      reviewProductRef: request.reviewProductRef, findings: request.reviewFeedback,
    };
    const rationale = `${exhausted ? 'Five planning passes exhausted' : baseline ? 'Baseline revision required in Formalization' : 'Architecture revision required before planning can continue'}: ${JSON.stringify(requestSummary)}`;
    // §7.1 — the stop seals a durable finding for EVERY defect the review
    // routed to Formalization (architecture | srs-contract | acceptance |
    // use-case | product classes). The engine hand-off then returns the order
    // to that owner stage; local defects (scenario/plan) stay here and need no
    // finding. Idempotent: the deterministic sourceRef is the exact reviewed
    // evidence.
    if (deps.recordCrossWorkshopFinding && !exhausted) {
      const findings = Array.isArray(request.reviewFeedback) ? request.reviewFeedback : [];
      const formalizationNodes = new Set([
        'model-use-cases', 'define-product-contract', 'define-acceptance-contract', 'define-architecture-contract',
      ]);
      for (const finding of findings) {
        if (!isRecord(finding) || typeof finding.subjectRef !== 'string'
          || typeof finding.message !== 'string') continue;
        // §7.1 — the finding carries the reviewed decision's outcome key and
        // first unsupported link; for a free-form finding without a decision
        // behind it the routing subjectRef remains the link (the pre-existing
        // shape, so architecture findings keep routing).
        const outcomeKey = typeof finding.outcomeKey === 'string' ? finding.outcomeKey : null;
        const firstUnsupportedLink = typeof finding.firstUnsupportedLink === 'string'
          ? finding.firstUnsupportedLink
          : finding.subjectRef;
        try {
          recordFormalizationFinding(deps.recordCrossWorkshopFinding, {
            processRunId: ctx.processRunId,
            origin: 'architecture-review',
            sourceRef: `review:${isRecord(request.reviewProductRef) ? String(request.reviewProductRef.ref) : ctx.processRunId}`,
            subjectRef: finding.subjectRef,
            candidateSetRef: typeof request.authorCandidateSetRef === 'string'
              ? request.authorCandidateSetRef : undefined,
            expected: 'the accepted material allows planning to materialize the accepted outcomes',
            observed: finding.message,
            outcomeKey,
            firstUnsupportedLink,
            requestedChange: finding.message,
            formalizationNodeIds: formalizationNodes,
          });
        } catch { /* a stale/foreign subject must not mask the stop reason */ }
      }
    }
    const result = developmentSettlementProduction(deps, ctx, emptySettlementInput(developmentCase), {
      decision: 'clarification-required', reasonCodes: ['human-decision-required'],
      rationale, inputHash: sha256Hex(developmentCase), bundle: null,
    }, moduleRef);
    if (result.production) result.production.bindings = {
      ...result.production.bindings, architectureRevisionRequest: requestSummary,
    };
    return result;
  };
}

/** Whole-result coverage is authoritative when readable; an unavailable
 *  accepted baseline is surfaced by the scenario/coverage gates, so the
 *  resolver degrades to no outcome map instead of crashing here. */
function readAcceptedCoverageOrDefault(
  deps: DevelopmentModuleInstallationDependencies,
  ctx: KernelHandlerContext,
): ReturnType<DevelopmentModuleInstallationDependencies['readAcceptedCoverage']> | undefined {
  try {
    return deps.readAcceptedCoverage(requireDevelopmentCase(ctx));
  } catch {
    return undefined;
  }
}

/**
 * Fan-out items for the whole-result verification Cell. Each outcome item is
 * decorated with the accepted whole-result check (entry, setup, critical
 * handoffs, expected end) so the verifier desk sees the full contract.
 */
function outcomeVerificationWorkItems(
  graph: ReturnType<typeof buildCanonicalDevelopmentTaskGraph>,
  outcomeMap: import('../../../process-modules/application/outcome-map-contract.js').OutcomeMap | null,
) {
  const items = graph.verificationItems.filter(item => item.taskKind === 'verification.outcome');
  const byKey = new Map((outcomeMap?.outcomes ?? []).map(outcome => [outcome.key, outcome]));
  return developmentWorkItems(graph, items).map(item => {
    const outcome = item.outcomeKey ? byKey.get(item.outcomeKey) : undefined;
    return {
      ...item,
      ...(outcome ? {
        outcomeCheck: {
          entry: outcome.wholeResultCheck.entry,
          setup: outcome.wholeResultCheck.setup,
          criticalHandoffs: outcome.wholeResultCheck.criticalHandoffs,
          expectedEnd: outcome.wholeResultCheck.expectedEnd,
          observableFinish: outcome.finish.observable,
          falsifiers: outcome.finish.falsifiers,
        },
      } : {}),
    };
  });
}

/** Resolve the accepted product by its immutable reference, not its presenter. */
export function readAcceptedDevelopmentSubmission(
  ctx: KernelHandlerContext,
  deps: DevelopmentModuleInstallationDependencies,
  moduleRef: ProcessModuleReference,
  producerNodeId: string,
  schemaId: string,
) {
  const item = requireAcceptedSingletonCellItem(ctx.input, ctx.node.id);
  const products = item.products.filter(product => product.schemaId === schemaId);
  if (products.length !== 1 || item.products.length !== 1) {
    throw new Error(`${ctx.node.id}: expected one accepted ${schemaId} product`);
  }
  const product = products[0]!;
  const submission = deps.plannerSubmissions.readByProductRef({
    processRunId: ctx.processRunId, moduleRef: processModuleKey(moduleRef),
    nodeId: producerNodeId, ...product,
  });
  if (!submission || submission.processRunId !== ctx.processRunId
    || submission.moduleRef !== processModuleKey(moduleRef)
    || submission.nodeId !== producerNodeId || submission.schema !== product.schemaId
    || submission.artifactRef !== product.ref || submission.contentHash !== product.digest
    || sha256Hex(submission.payload) !== product.digest) {
    throw new Error(`${ctx.node.id}: accepted product is unavailable or does not match its reference`);
  }
  return submission;
}

function createIntegratedCandidateFreezeHandler(
  deps: DevelopmentModuleInstallationDependencies,
): KernelHandler {
  return ctx => {
    const developmentCase = requireDevelopmentCase(ctx);
    const result = deps.settlementState.freezeIntegratedCandidate({
      processRunId: ctx.processRunId,
      developmentCase,
    });
    if (result.status === 'waiting') {
      const contentHash = sha256Hex(result);
      return {
        event: 'waiting',
        runtimeEvent: 'paused',
        production: {
          schema: INTEGRATED_SOURCE_CANDIDATE_SCHEMA,
          artifactRef: `development-candidate-wait:${ctx.processRunId}:${contentHash}`,
          contentHash,
          bindings: { reasonCodes: result.reasonCodes },
        },
      };
    }
    if (result.status === 'failed') {
      const contentHash = sha256Hex(result);
      return {
        event: 'failed',
        production: {
          schema: INTEGRATED_SOURCE_CANDIDATE_SCHEMA,
          artifactRef: `development-candidate-failed:${ctx.processRunId}:${contentHash}`,
          contentHash,
          bindings: { reasonCodes: result.reasonCodes },
        },
      };
    }
    return {
      event: 'frozen',
      production: {
        schema: INTEGRATED_SOURCE_CANDIDATE_SCHEMA,
        artifactRef: result.reference.ref,
        contentHash: result.reference.hash,
        semanticDigest: sha256Hex({
          schema: INTEGRATED_SOURCE_CANDIDATE_SCHEMA,
          frozen: result.candidate.frozen,
          repositories: result.candidate.repositories,
          buildProducts: result.candidate.buildProducts,
        }),
        bindings: {
          candidate: result.candidate,
          candidateRef: result.reference,
        },
      },
    };
  };
}

function createRunnableCandidateBindingHandler(
  deps: DevelopmentModuleInstallationDependencies,
): KernelHandler {
  return ctx => {
    const result = deps.settlementState.bindRunnableCandidate({
      processRunId: ctx.processRunId,
      developmentCase: requireDevelopmentCase(ctx),
    });
    if (result.status !== 'bound') {
      const contentHash = sha256Hex(result);
      return {
        event: result.status === 'waiting' ? 'waiting' : 'failed',
        ...(result.status === 'waiting' ? { runtimeEvent: 'paused' as const } : {}),
        production: {
          schema: INTEGRATED_CANDIDATE_SCHEMA,
          artifactRef: `development-runnable-${result.status}:${ctx.processRunId}:${contentHash}`,
          contentHash,
          bindings: { reasonCodes: result.reasonCodes },
        },
      };
    }
    // Whole-result verification runs before per-AC verification whenever the
    // frozen plan declares outcome items; legacy plans go straight to AC
    // verification.
    const taskGraph = ctx.frame.productions['resolve-task-graph']?.bindings?.taskGraph as
      | { verificationItems?: ReadonlyArray<{ taskKind?: string }> }
      | undefined;
    const hasOutcomeItems = (taskGraph?.verificationItems ?? [])
      .some(item => item.taskKind === 'verification.outcome');
    return {
      event: hasOutcomeItems ? 'bound-outcomes' : 'bound',
      production: {
        schema: INTEGRATED_CANDIDATE_SCHEMA,
        artifactRef: result.reference.ref,
        contentHash: result.reference.hash,
        bindings: { candidate: result.candidate, candidateRef: result.reference },
      },
    };
  };
}

/**
 * GenericFlow output hook. It exposes only the exact durable bundle persisted
 * by this ProcessRun's settlement handler.
 */
export function createDevelopmentOutputResolver(
  repository: DevelopmentOutputRepository,
  expectedModuleRef: ProcessModuleReference = DEVELOPMENT_PROCESS_MODULE_REF,
): (
  module: ProcessModuleDefinition,
  terminalOutcome: string,
  terminalResult: NodeExecutionResult,
  context: ProcessModuleExecutionContext,
) => ProcessModuleOutput | null {
  return (module, terminalOutcome, terminalResult, context) => {
    if (terminalOutcome !== 'verified') return null;
    assertDevelopmentModule(module, expectedModuleRef);
    const bindings = terminalResult.production?.bindings ?? {};
    const artifactRef = stringBinding(bindings, 'verifiedBundleRef');
    const contentHash = stringBinding(bindings, 'verifiedBundleContentHash');
    const schema = stringBinding(bindings, 'verifiedBundleSchema');
    const record = requireExactDevelopmentOutput(
      repository,
      context.processRunId,
      context.projectId,
      context.epicId,
      { schema, artifactRef, contentHash },
    );
    return {
      schema: record.payload.schemaVersion,
      artifactRef: record.artifactRef,
      contentHash: record.contentHash,
    };
  };
}

/**
 * Lifecycle handoff resolver registered under VERIFIED_INTEGRATION_BUNDLE_SCHEMA.
 * The generic registry performs a second canonical payload-hash check.
 */
export function createDevelopmentOutputPayloadResolver(
  repository: DevelopmentOutputRepository,
  allowedModuleRefs: readonly ProcessModuleReference[] = [DEVELOPMENT_PROCESS_MODULE_REF],
): ProcessOutputPayloadResolver {
  return context => {
    if (!allowedModuleRefs.some(reference =>
      context.moduleRef.name === reference.name
      && context.moduleRef.version === reference.version)) {
      throw new Error('development output payload: module reference mismatch');
    }
    return requireExactDevelopmentOutput(
      repository,
      context.processRunId,
      context.projectId,
      context.epicId,
      context.output,
    ).payload;
  };
}

function createTaskGraphResolver(
  deps: DevelopmentModuleInstallationDependencies,
  moduleRef: ProcessModuleReference,
): KernelHandler {
  return ctx => {
    const developmentCase = requireDevelopmentCase(ctx);
    // The planner is now a Production Cell. Its execution receipt arrives via
    // ctx.input on the normal path, but on cell-resume it may be restored in
    // ctx.frame.receipts or ctx.frame.productions (mirrors the Formalization
    // fallback pattern). Try ctx.input first, then frame fallbacks.
    let receipt: NodeExecutionReceipt;
    try {
      receipt = requireTaskReceipt(ctx.input, ctx.node.id);
    } catch {
      const plannerNodeId = 'plan-task-graph';
      const fromFrameReceipts = tryLmReceipt(ctx.frame?.receipts?.[plannerNodeId]);
      const fromFrameProductions = tryLmReceipt(ctx.frame?.productions?.[plannerNodeId]);
      const recovered = fromFrameReceipts ?? fromFrameProductions;
      if (!recovered) {
        throw new Error(
          `${ctx.node.id}: expected an exact completed/failed LM execution receipt `
          + `(checked ctx.input and frame.productions.${plannerNodeId})`,
        );
      }
      receipt = recovered;
    }
    try {
      if (receipt.executionId === null) {
        return taskGraphResolutionManifest(
          ctx,
          'clarification-required',
          'missing',
          {
            plannerIntentId: receipt.intentId,
            plannerTaskId: receipt.taskId,
            plannerExecutionId: null,
          },
        );
      }
      // Read the planner product only through the centralized node-scoped seam.
      const submission = ctx.nodeProducts?.submission ?? null;
      if (submission === null) {
        return taskGraphResolutionManifest(
          ctx,
          'clarification-required',
          'missing',
          {
            plannerIntentId: receipt.intentId,
            plannerTaskId: receipt.taskId,
            plannerExecutionId: receipt.executionId,
          },
        );
      }
      if (submission.schema !== DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA) {
        return taskGraphResolutionManifest(
          ctx,
          'failed',
          'failed',
          {
            plannerSubmissionRef: submission.artifactRef,
            plannerSubmissionHash: submission.contentHash,
            proposalSchema: submission.schema,
          },
        );
      }
      const decoded = decodeDevelopmentTaskGraphProposal(submission.payload);
      if (!decoded.ok) {
        return taskGraphResolutionManifest(
          ctx,
          'clarification-required',
          'schema-rejected',
          {
            plannerSubmissionRef: submission.artifactRef,
            plannerSubmissionHash: submission.contentHash,
            errors: decoded.errors,
            error: 'Accepted proposal failed decoding: ' + decoded.errors.join('; '),
          },
        );
      }
      const scenarioProduction = ctx.frame.productions['bind-scenario-plan'];
      const scenario = decodeScenarioMap(scenarioProduction?.bindings.scenarioMap);
      if (!scenario.ok) throw new Error('Accepted scenario map is missing or invalid');
      const coverage = moduleMinorAtLeast(moduleRef, 7)
        ? readAcceptedCoverageOrDefault(deps, ctx)
        : undefined;
      const assignmentErrors = validateScenarioAssignments(
        scenario.value,
        decoded.value,
        coverage?.outcomeMap ?? null,
      );
      if (assignmentErrors.length) {
        return taskGraphResolutionManifest(ctx, 'failed', 'failed', {
          plannerSubmissionRef: submission.artifactRef,
          plannerSubmissionHash: submission.contentHash,
          errors: assignmentErrors,
          error: 'Accepted proposal has invalid scenario assignments: ' + assignmentErrors.join('; '),
        });
      }
      const graph = buildCanonicalDevelopmentTaskGraph(
        developmentCase,
        decoded.value,
        {
          schema: submission.schema,
          ref: submission.artifactRef,
          hash: submission.contentHash,
        },
        (scenarioProduction?.bindings.architectureAmendments ?? []) as readonly AcceptedArchitectureAmendment[],
        scenario.value,
      );
      const validation = deps.taskGraphPolicy.validate(
        developmentCase,
        graph,
      );
      if (!validation.valid) {
        return taskGraphResolutionManifest(
          ctx,
          'failed',
          'failed',
          {
            plannerSubmissionRef: submission.artifactRef,
            plannerSubmissionHash: submission.contentHash,
            proposedGraphHash: graph.graphHash,
            reasonCodes: validation.reasonCodes,
            errors: validation.errors,
            error: 'Accepted proposal failed graph validation: ' + validation.errors.join('; '),
          },
        );
      }

      // Authorization boundary: this is the first call allowed to create task
      // projections. Invalid LM output returned above without touching the
      // materializer. Materializing the projected kanban tasks is declarative
      // persistence — it makes work CLAIMABLE by workers through the shared
      // worker_next queue (infrastructure); the module never hires them.
      const materialized = deps.taskGraph.materializeValidatedTaskGraph({
        processRunId: ctx.processRunId,
        developmentCase,
        graph,
      });
      assertReference(
        materialized.reference,
        DEVELOPMENT_TASK_GRAPH_SCHEMA,
        graph.graphHash,
        'materialized task graph',
      );
      if (
        hashDevelopmentTaskGraph(materialized.graph)
          !== materialized.graph.graphHash
        || materialized.graph.graphHash !== graph.graphHash
        || sha256Hex(materialized.graph) !== sha256Hex(graph)
      ) {
        throw new Error(
          'development task graph materializer changed the authorized graph',
        );
      }
      return {
        event: 'valid',
        production: {
          schema: materialized.reference.schema,
          artifactRef: materialized.reference.ref,
          contentHash: materialized.reference.hash,
          semanticDigest: sha256Hex({
            schema: DEVELOPMENT_TASK_GRAPH_SCHEMA,
            acceptanceBaselineHash: developmentCase.acceptanceBaselineHash,
            acceptanceCriteria: developmentCase.acceptanceCriteria,
            repositories: developmentCase.repositories,
            scenarioMap: scenario.value,
            architectureAmendments: materialized.graph.architectureAmendments ?? [],
            implementationItems: materialized.graph.implementationItems,
            verificationItems: materialized.graph.verificationItems,
            integrationTargets: materialized.graph.integrationTargets,
          }),
          bindings: {
            graphHash: materialized.graph.graphHash,
            items: developmentWorkItems(materialized.graph, materialized.graph.implementationItems),
            // Per-AC verification fan-out. Whole-result items are split into
            // their own fan-out so each keeps its exact product contract.
            verificationItems: developmentWorkItems(materialized.graph,
              materialized.graph.verificationItems.filter(item => item.taskKind !== 'verification.outcome')),
            outcomeVerificationItems: outcomeVerificationWorkItems(materialized.graph, coverage?.outcomeMap ?? null),
            integrationTargets: materialized.graph.integrationTargets,
            taskGraph: materialized.graph,
            plannerSubmissionRef:
              materialized.graph.plannerSubmission.ref,
            plannerSubmissionHash:
              materialized.graph.plannerSubmission.hash,
            resolutionStatus: 'valid',
            reasonCodes: validation.reasonCodes,
            errors: validation.errors,
          },
        },
      };
    } catch (error) {
      return taskGraphResolutionManifest(
        ctx,
        'failed',
        'failed',
        { error: errorMessage(error) },
      );
    }
  };
}

/**
 * §7.1b/c — a rework-required settlement whose first unsupported link names an
 * EARLIER owner leaves Development: the failed whole-result walk or the failed
 * per-AC evidence names a Formalization class (use-case | product |
 * acceptance | srs-contract | architecture) and a durable finding routes the
 * order back to that owner. Local prefixes (scenario | plan | implementation)
 * and absent links stay here — the existing rework loop owns them. Idempotent:
 * the deterministic sourceRef is the exact sealed evidence product.
 */
function recordSettlementFindings(
  deps: DevelopmentModuleInstallationDependencies,
  ctx: KernelHandlerContext,
  input: DevelopmentSettlementInput,
  settled: DevelopmentSettlementResult,
): void {
  const port = deps.recordCrossWorkshopFinding;
  if (!port || settled.decision !== 'rework-required') return;
  const formalizationNodes = new Set([
    'model-use-cases', 'define-product-contract', 'define-acceptance-contract', 'define-architecture-contract',
  ]);
  if (settled.reasonCodes.includes('outcome-check-failed')) {
    for (const evidence of input.outcomeEvidence ?? []) {
      if (evidence.outcome !== 'failed') continue;
      try {
        recordFormalizationFinding(port, {
          processRunId: ctx.processRunId,
          origin: 'verifier',
          sourceRef: evidence.evidenceRef,
          subjectRef: evidence.firstUnsupportedLink ?? `outcome:${evidence.outcomeKey}`,
          outcomeKey: evidence.outcomeKey,
          expected: `the accepted outcome ${evidence.outcomeKey} is observable on the assembled candidate`,
          observed: `the whole-result verification failed for outcome ${evidence.outcomeKey}`,
          firstUnsupportedLink: evidence.firstUnsupportedLink,
          requestedChange: `revise the owner of ${evidence.firstUnsupportedLink ?? evidence.outcomeKey}:`
            + ' the assembled result cannot reach the accepted outcome',
          formalizationNodeIds: formalizationNodes,
        });
      } catch { /* a stale subject must not mask the rework decision */ }
    }
  }
  if (settled.reasonCodes.includes('verification-failed')) {
    for (const evidence of input.failedEvidenceLinks ?? []) {
      try {
        recordFormalizationFinding(port, {
          processRunId: ctx.processRunId,
          origin: 'verifier',
          sourceRef: evidence.evidenceRef,
          subjectRef: evidence.firstUnsupportedLink ?? `acceptance:${evidence.acceptanceCriterionId}`,
          expected: `acceptance criterion ${evidence.acceptanceCriterionId} holds on the exact frozen candidate`,
          observed: `acceptance verification failed for criterion ${evidence.acceptanceCriterionId}`,
          firstUnsupportedLink: evidence.firstUnsupportedLink,
          requestedChange: `revise the owner of ${evidence.firstUnsupportedLink ?? evidence.acceptanceCriterionId}:`
            + ' the failed criterion traces to an earlier obligation',
          formalizationNodeIds: formalizationNodes,
        });
      } catch { /* a stale subject must not mask the rework decision */ }
    }
  }
}

function createDevelopmentSettlementHandler(
  deps: DevelopmentModuleInstallationDependencies,
  moduleRef: ProcessModuleReference,
): KernelHandler {
  return ctx => {
    try {
      const developmentCase = requireDevelopmentCase(ctx);
      const resolution = ctx.frame.productions[
        DEVELOPMENT_NODE_IDS.resolveTaskGraph
      ];

      // Settlement consumes only products accepted by the preceding universal
      // cells. A failed graph resolution terminates without cell products.
      let settled: DevelopmentSettlementResult;
      if (resolution?.bindings.resolutionStatus === 'failed') {
        settled = {
          decision: 'failed',
          reasonCodes: ['infrastructure-error'],
          rationale: stringBinding(resolution.bindings, 'error'),
          inputHash: sha256Hex(developmentCase),
          bundle: null,
        };
      } else {
        // Accepted CandidateSets are the authority; task cards are projections.
        const settlementInput = readExactSettlementState(
          deps,
          ctx,
          developmentCase,
        );
        settled = deps.settlementPolicy.settle(settlementInput);
        recordSettlementFindings(deps, ctx, settlementInput, settled);
        return developmentSettlementProduction(
          deps,
          ctx,
          settlementInput,
          settled,
          moduleRef,
        );
      }
      const fallbackInput = emptySettlementInput(developmentCase);
      return developmentSettlementProduction(
        deps,
        ctx,
        fallbackInput,
        settled,
        moduleRef,
      );
    } catch (error) {
      return developmentSettlementFailure(deps, ctx, errorMessage(error), moduleRef);
    }
  };
}

/**
 * Uncle Bob Wave 4 — build the explicit {@link ModuleCompletion} envelope the
 * settlement kernel emits alongside its (still-present) magic-bindings writes.
 *
 * `outcome` is the development decision the kernel just settled (verified /
 * rework-required / clarification-required / blocked / failed). `certificateRef`
 * is the content-addressed pointer to the certificate the kernel just issued.
 *
 * The output envelope is minimal-but-conformant: it carries the outcome, an
 * empty productions list (the durable productions live in NodeRun rows and the
 * output artifact store; the envelope's role here is to host the certificate
 * ref the executor's explicit settlement path reads), the certificateRef, and
 * a `completion` slot. All five development outcomes are terminal, so
 * `terminal` is always true.
 *
 * SERIALIZABILITY: the ModuleCompletion → ProcessModuleOutputEnvelope
 * reference is ONE-DIRECTIONAL (completion → envelope). The envelope is a
 * LEAF with no back-reference (Wave 8 BLOCKER 2 removed the cyclic
 * `completion` field). The SQLite NodeRun repo persists `completion` via
 * `JSON.stringify` (sqlite-node-run-repository.ts ~line 414); because the
 * model is a tree, this never throws. The executor's explicit settlement path
 * reads only `outputEnvelope.certificateRef` (generic-flow-executor.ts
 * ~line 318).
 *
 * Pure: same (outcome, certificateRef) → same ModuleCompletion.
 */
function buildDevelopmentModuleCompletion(
  outcome: string,
  certificateRef: ProductRef,
): ModuleCompletion {
  const outputEnvelope: ProcessModuleOutputEnvelope = {
    outcome,
    productions: [],
    certificateRef,
  };
  return {
    outcome,
    outputEnvelope,
    terminal: true,
  };
}

function developmentSettlementProduction(
  deps: DevelopmentModuleInstallationDependencies,
  ctx: KernelHandlerContext,
  input: DevelopmentSettlementInput,
  settled: DevelopmentSettlementResult,
  moduleRef: ProcessModuleReference,
): KernelHandlerResult {
  let outputBindings: Record<string, unknown> = {};
  if (settled.decision === 'verified') {
    if (settled.bundle === null) {
      throw new Error('verified Development settlement has no bundle');
    }
    const persisted = deps.outputRepository.persist({
      processRunId: ctx.processRunId,
      projectId: ctx.projectId,
      epicId: input.developmentCase.epicId,
      payload: settled.bundle,
    });
    assertDevelopmentOutputRecord(
      persisted.record,
      ctx.processRunId,
      ctx.projectId,
      input.developmentCase.epicId,
    );
    if (
      persisted.record.payload.bundleHash !== settled.bundle.bundleHash
      || sha256Hex(persisted.record.payload) !== sha256Hex(settled.bundle)
    ) {
      throw new Error(
        'Development output repository returned a different verified bundle',
      );
    }
    outputBindings = {
      verifiedBundleRef: persisted.record.artifactRef,
      verifiedBundleContentHash: persisted.record.contentHash,
      verifiedBundleSchema: persisted.record.payload.schemaVersion,
      verifiedBundleHash: persisted.record.payload.bundleHash,
      verifiedBundleReplayed: persisted.replayed,
    };
  } else if (settled.bundle !== null) {
    throw new Error(
      `Development decision '${settled.decision}' must not expose a verified bundle`,
    );
  }

  const developmentPayload = buildDevelopmentCertificatePayload(
    settled,
    input,
  );
  const certificatePayload = {
    schemaVersion: DEVELOPMENT_CERTIFICATE_SCHEMA,
    decision: settled.decision,
    reasonCodes: settled.reasonCodes,
    rationale: settled.rationale,
    inputHash: settled.inputHash,
    payload: developmentPayload,
  };
  const certificateHash = sha256Hex(certificatePayload);

  // Uncle Bob Wave 4 — the settlement kernel is now the AUTHORITY for its own
  // certificate. Previously the generic-flow-executor's magic-bindings branch
  // called certificateRepo.issue on the kernel's behalf at settlement time
  // (generic-flow-executor.ts ~line 377). Wave 5 will delete that branch; the
  // kernel issuing its own cert now is what makes the explicit ModuleCompletion
  // path authoritative and keeps the magic-bindings writes a pure fallback.
  //
  // Mirrors the executor's generic-envelope issuance exactly:
  //   certificateRepo.issue({ processRunId, moduleRef, projectId, epicId,
  //     payload, certificateHash, authority }).
  // The repo is idempotent on certificate_hash (re-issuing the same hash returns
  // the existing row with replayed=true), so the executor's magic-bindings
  // branch re-issuing the same payload during the additive cutover is safe.
  const certResult = deps.certificateRepository.issue({
    processRunId: ctx.processRunId,
    moduleRef,
    projectId: ctx.projectId,
    epicId: ctx.epicId,
    payload: certificatePayload,
    certificateHash,
    authority: 'development_settlement_policy',
  } satisfies IssueProcessOutcomeCertificateCommand);
  const certificateRef: ProductRef = {
    schemaId: DEVELOPMENT_CERTIFICATE_SCHEMA,
    ref: `certificate:${certResult.record.id}`,
    digest: certResult.record.certificateHash,
  };

  return {
    event: settled.decision,
    production: {
      schema: DEVELOPMENT_CERTIFICATE_SCHEMA,
      artifactRef:
        `development-settlement:${ctx.processRunId}:${certificateHash}`,
      contentHash: certificateHash,
      // The certificate is an explicit ModuleCompletion reference; bindings
      // carry only non-certificate output data and authority.
      bindings: {
        ...outputBindings,
        authority: 'development_settlement_policy',
      },
    },
    // W3-A1 / Uncle Bob Wave 4 — explicit terminal envelope. The executor
    // forwards this onto NodeExecutionResult.completion, persists it to the
    // NodeRun v2 `completion` column, and on crash-resume reads the certificate
    // reference DIRECTLY from here. The certificate was just issued above; this
    // ref points at it by content-address. `terminal: true` mirrors
    // OutcomeDefinition.terminal for all five development outcomes (verified /
    // rework-required / clarification-required / blocked / failed — every
    // declared outcome is terminal).
    completion: buildDevelopmentModuleCompletion(settled.decision, certificateRef),
  };
}

function developmentSettlementFailure(
  deps: DevelopmentModuleInstallationDependencies,
  ctx: KernelHandlerContext,
  reason: string,
  moduleRef: ProcessModuleReference,
): KernelHandlerResult {
  const runInput = isRecord(ctx.frame.runInput) ? ctx.frame.runInput : {};
  const formalization = isRecord(runInput.formalizationCertificate)
    ? runInput.formalizationCertificate
    : {};
  const solution = isRecord(runInput.solutionContract)
    ? runInput.solutionContract
    : {};
  const policy = isRecord(runInput.policy)
    ? runInput.policy
    : {};
  const developmentPayload = {
    schemaVersion: DEVELOPMENT_CERTIFICATE_SCHEMA,
    decision: 'failed',
    reasonCodes: ['infrastructure-error'],
    rationale: reason,
    inputHash: sha256Hex(ctx.frame.runInput),
    formalizationCertificateHash: stringValue(formalization.hash),
    solutionContractHash: stringValue(solution.hash),
    acceptanceBaselineHash: stringValue(runInput.acceptanceBaselineHash),
    taskGraphHash: null,
    implementationWorksetHash: null,
    candidateHash: null,
    verificationHash: null,
    bundleHash: null,
    policy: {
      id: stringValue(policy.id),
      version: stringValue(policy.version),
      contentHash: stringValue(policy.contentHash),
    },
  };
  const certificatePayload = {
    schemaVersion: DEVELOPMENT_CERTIFICATE_SCHEMA,
    decision: 'failed',
    reasonCodes: ['infrastructure-error'],
    rationale: reason,
    inputHash: developmentPayload.inputHash,
    payload: developmentPayload,
  };
  const certificateHash = sha256Hex(certificatePayload);
  // WAVE 8 HIGH 3 — the failure path is also authoritative for its own
  // certificate (it emits the 'failed' terminal outcome). The repo is
  // idempotent on certificateHash so re-runs converge. There is NO try/catch
  // swallow: if `certificateRepository.issue` throws, the settlement MUST FAIL
  // LOUDLY (the previous contract relied on the deleted magic-bindings
  // fallback; Wave 8 makes terminal completion mandatory and the swallow was a
  // silent-null data-loss path).
  const certResult = deps.certificateRepository.issue({
    processRunId: ctx.processRunId,
    moduleRef,
    projectId: ctx.projectId,
    epicId: ctx.epicId,
    payload: certificatePayload,
    certificateHash,
    authority: 'development_settlement_policy',
  } satisfies IssueProcessOutcomeCertificateCommand);
  const certificateRef: ProductRef = {
    schemaId: DEVELOPMENT_CERTIFICATE_SCHEMA,
    ref: `certificate:${certResult.record.id}`,
    digest: certResult.record.certificateHash,
  };
  return {
    event: 'failed',
    production: {
      schema: DEVELOPMENT_CERTIFICATE_SCHEMA,
      artifactRef:
        `development-settlement:${ctx.processRunId}:${certificateHash}`,
      contentHash: certificateHash,
      // WAVE 5 CUTOVER — certificate envelope removed from bindings (see
      // developmentSettlementProduction). `authority` + `settlementError` are
      // non-certificate bindings and are retained.
      bindings: {
        authority: 'development_settlement_policy',
        settlementError: reason,
      },
    },
    // Uncle Bob Wave 4 — explicit terminal envelope for the failure outcome.
    completion: buildDevelopmentModuleCompletion('failed', certificateRef),
  };
}

function taskGraphResolutionManifest(
  ctx: KernelHandlerContext,
  event: 'clarification-required' | 'failed',
  status: string,
  details: Record<string, unknown>,
): KernelHandlerResult {
  const body = {
    schemaVersion: DEVELOPMENT_TASK_GRAPH_SCHEMA,
    processRunId: ctx.processRunId,
    resolutionStatus: status,
    ...details,
  };
  const contentHash = sha256Hex(body);
  return {
    event,
    production: {
      schema: DEVELOPMENT_TASK_GRAPH_SCHEMA,
      artifactRef:
        `development-task-graph-resolution:${ctx.processRunId}:${contentHash}`,
      contentHash,
      bindings: body,
    },
  };
}

function readExactSettlementState(
  deps: DevelopmentModuleInstallationDependencies,
  ctx: KernelHandlerContext,
  developmentCase: DevelopmentCase,
): DevelopmentSettlementInput {
  const state = deps.settlementState.buildSettlementInput({
    processRunId: ctx.processRunId,
    developmentCase,
  });
  if (
    state.developmentCase.projectId !== ctx.projectId
    || state.developmentCase.epicId !== ctx.epicId
    || sha256Hex(state.developmentCase) !== sha256Hex(developmentCase)
  ) {
    throw new Error(
      `${ctx.node.id}: settlement state does not match the ProcessRun input`,
    );
  }
  return state;
}

function requireDevelopmentCase(
  ctx: KernelHandlerContext,
): DevelopmentCase {
  const value = ctx.frame.runInput;
  if (
    !isRecord(value)
    || value.schemaVersion !== 'factory.development-case.v1'
    || !Number.isInteger(value.projectId)
    || !Number.isInteger(value.epicId)
    || value.projectId !== ctx.projectId
    || value.epicId !== ctx.epicId
  ) {
    throw new Error(`${ctx.node.id}: invalid or mismatched DevelopmentCase`);
  }
  return value as unknown as DevelopmentCase;
}

function requireTaskReceipt(
  value: unknown,
  nodeId: string,
): NodeExecutionReceipt {
  if (
    !isRecord(value)
    || value.kind !== 'task-execution'
    || (value.executorKind !== 'lm' && value.executorKind !== 'production-cell')
    || !Number.isInteger(value.intentId)
    || !Number.isInteger(value.taskId)
    || typeof value.runtimeStatus !== 'string'
  ) {
    throw new Error(`${nodeId}: exact planner execution receipt is required`);
  }
  return value as unknown as NodeExecutionReceipt;
}

/**
 * Soft receipt probe for cell-resume fallback. Returns null when the value is
 * not a valid LM execution receipt (instead of throwing). Mirrors the
 * Formalization tryLmReceipt pattern.
 */
function tryLmReceipt(input: unknown): NodeExecutionReceipt | null {
  const receipt = input as Partial<NodeExecutionReceipt> | null;
  if (
    !receipt
    || receipt.kind !== 'task-execution'
    || (receipt.executorKind !== 'lm' && receipt.executorKind !== 'production-cell')
    || !Number.isInteger(receipt.intentId)
    || Number(receipt.intentId) <= 0
    || !Number.isInteger(receipt.taskId)
    || Number(receipt.taskId) <= 0
    || (receipt.executionId !== null && typeof receipt.executionId !== 'string')
    || !['completed', 'failed'].includes(String(receipt.runtimeStatus))
  ) {
    return null;
  }
  return receipt as NodeExecutionReceipt;
}

function emptySettlementInput(
  developmentCase: DevelopmentCase,
): DevelopmentSettlementInput {
  return {
    schemaVersion: 'factory.development-settlement-input.v1',
    developmentCase,
    taskGraph: null,
    implementationWorkset: null,
    integratedCandidate: null,
    observedCandidateHash: null,
    acceptanceVerification: null,
    productReferences: {
      taskGraph: null,
      implementationWorkset: null,
      integratedCandidate: null,
      acceptanceVerification: null,
    },
    openHumanGateIds: [],
    localReadinessReceipt: null,
    outcomeEvidence: null,
    declaredOutcomes: null,
    failedEvidenceLinks: null,
    journeyReceipt: null,
    readinessFailure: null,
  };
}

function requireExactDevelopmentOutput(
  repository: DevelopmentOutputRepository,
  processRunId: number,
  projectId: number,
  epicId: number | null,
  output: ProcessModuleOutput,
): DevelopmentOutputRecord {
  if (epicId === null) {
    throw new Error('development output requires a non-null epic');
  }
  const record = repository.readByProcessRun(processRunId);
  if (
    record === null
    || record.processRunId !== processRunId
    || record.projectId !== projectId
    || record.epicId !== epicId
    || output.schema !== VERIFIED_INTEGRATION_BUNDLE_SCHEMA
    || record.payload.schemaVersion !== output.schema
    || record.artifactRef !== output.artifactRef
    || record.contentHash !== output.contentHash
  ) {
    throw new Error(
      `development output: exact bundle for process_run ${processRunId} is missing or mismatched`,
    );
  }
  assertDevelopmentOutputRecord(record, processRunId, projectId, epicId);
  return record;
}

function assertDevelopmentOutputRecord(
  record: DevelopmentOutputRecord,
  processRunId: number,
  projectId: number,
  epicId: number,
): void {
  if (
    record.processRunId !== processRunId
    || record.projectId !== projectId
    || record.epicId !== epicId
    || !record.artifactRef.trim()
    || record.payload.schemaVersion !== VERIFIED_INTEGRATION_BUNDLE_SCHEMA
    || hashVerifiedIntegrationBundle(record.payload)
      !== record.payload.bundleHash
    || sha256Hex(record.payload) !== record.contentHash
  ) {
    throw new Error('Development output repository returned an invalid record');
  }
}

function assertReference(
  reference: ContentAddressedReference,
  schema: string,
  hash: string,
  label: string,
): void {
  if (
    reference.schema !== schema
    || reference.hash !== hash
    || !reference.ref.trim()
  ) {
    throw new Error(`${label} content-addressed reference is invalid`);
  }
}

function assertDevelopmentModule(
  module: ProcessModuleDefinition,
  expected: ProcessModuleReference,
): void {
  if (
    module.identity.name !== expected.name
    || module.identity.version !== expected.version
  ) {
    throw new Error('development output resolver received another module');
  }
}

function stringBinding(
  bindings: Record<string, unknown>,
  key: string,
): string {
  const value = bindings[key];
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`development output: missing '${key}' binding`);
  }
  return value;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
