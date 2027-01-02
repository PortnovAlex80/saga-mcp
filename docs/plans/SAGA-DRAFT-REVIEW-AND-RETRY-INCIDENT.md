# SAGA incident assignment — review the submitted revision and stop futile retries

## Mandate

Implement a focused repair in the current SAGA checkout. Preserve unrelated edits. Read AGENTS.md and the four required conveyor documents in full before diagnosis. Use this brief as the scope for one Luna worker. Do not delegate. The lead will review after delivery.

Work only on local sources, tests and a short report. Do not interact with active orders, launch workers, restart services, alter a live database, accept artifacts manually, change live package pins, deploy, push or merge. Use a separate temporary worktree or temporary build output for compilation and tests so the active dist and operator processes remain untouched. Bring the reviewed source and test changes back into the assigned checkout. No destructive cleanup. Do not rewrite the generic engine, lifecycle, database schema, retry budget or scheduler. If a generic limitation remains, document its exact boundary and implement all safe workshop-level work.

## Incident and intended behavior

Two independent orders reached the use-case desk. Project 12 (simulation) showed 10 final review rejections across repeated recovery attempts. Project 9 (market research) showed 11 reviewer repair decisions. The submitted outcome maps were still drafts. Both reported review-outcome-decisions-unavailable. Treat those as observations to explain. Do not assume all worker exits, lock errors or pauses share this cause. Use synthetic fixtures without operator data.

The author seals a specific revision. The reviewer must inspect that exact submitted material before the final approval effect can mark it accepted. Requiring an accepted row at this point creates a circular dependency. A reviewable draft remains a draft. Downstream consumers continue to require accepted authority. A reviewer cannot fix an unavailable input by rewriting a verdict indefinitely.

## Trace and reproduce first

1. Trace author submission, sealed production revision, author CandidateSet, reviewer subject binding, required outcome decisions, final GateRun, acceptance effect and baseline freeze. Check actual status, drift, path and hash semantics of drafts. Verify whether the active check receives the author or reviewer reference. Inspect base and revision modules.
2. Start in src/modules/formalization/application/outcome-decisions-hook.ts, infrastructure/read-accepted-outcome-map.ts and application/formalization-accept-products-effect.ts under that module, plus its index.ts, revision wiring and src/process-modules/application/review-verdict-check-provider.ts. Trace the real check registration and replay behavior. Confirm or disprove the reported cause with a failing isolated regression.
3. Explain why previous green tests missed the failure. Check whether test helpers pre-accept drafts or inject keys. Trace repeated error decisions through repair, rescheduling and recovery. Identify which counter advances and whether identical diagnostic results reset or evade it. Distinguish reviewer mistakes, unavailable material and transient infrastructure faults.

## Required implementation

- Provide a deliberately narrow review-only read of the exact author subject. Preserve the existing strict accepted-only reader for downstream operations. Share decoding and integrity logic where safe. Use explicit purpose or separate entry points, with strict defaults. No global permission to read arbitrary drafts.
- Validate the correct run, desk, role, candidate membership, sealed revision, artifact identity and actual content using existing authoritative checks. Reject stale, foreign, unsealed, mutated, missing, invalid or ambiguous material. Accepted ancestors and the current draft can coexist. Select a unique valid successor through lineage. Never pick the last array member or latest database row. Do not trust a mutable file without the sealed identity.
- The use-case and acceptance desks must inspect their own proposed maps. If that subject is broken or absent, never fall through to a previous approved map. For architecture review use the exact accepted acceptance-desk authority where the contract requires it. Preserve legitimate inherited inputs during revision. Verify the real workspace and registered provider paths.
- Require a reviewer decision for every expected outcome. Keep rejection and missing-decision behavior meaningful. A successful read must never mark anything accepted. Only the existing final acceptance effect may do that. Preserve the exact same subject on a valid retry.
- Handle repeated technical failure at its source. Within the existing workshop policies distinguish a defective verdict from an input the reviewer cannot repair. Use an existing bounded stop, escalation or recovery path for persistent unavailable input where supported. Preserve diagnostic reason, owner and subject, avoid redispatching an identical unfixable job indefinitely, and preserve legitimate retry after transient failure. No fake approval, hidden skip, automatic baseline mutation, new retry subsystem, blanket increase in attempts or engine patch. If this cannot be achieved within the authorized layer, state the limitation, show a reproducible case and identify the smallest separate decision needed.
- Verify version and registration consistency. Avoid breaking pinned runs. Do not promise that running workers load new code. Provide a safe operator handoff for later recovery without deleting or re-creating projects.

## Acceptance evidence

Use real production readers, SQLite fixtures, temporary artifact files and real gate wiring wherever possible. Script only the inference boundary. Do not construct a test in which the map is already accepted before the review in question.

1. First use-case draft with no accepted map. Show failed old behavior, then successful decision lookup and approval, with unchanged draft until the acceptance effect. Verify subsequent strict reading.
2. Acceptance revision with an accepted parent and a draft successor with different outcome keys. Verify selection of successor keys regardless of array order. An older accepted map cannot mask a missing draft.
3. Architecture or downstream reader rejects an unaccepted map and accepts only the exact approved material. Exercise the revision path, including its actual production cell IDs.
4. Negative cases for mismatched subject, foreign run or desk, altered bytes, missing material, ambiguous tips and missing or duplicate decisions. Never weaken existing negative cases.
5. Reproduce both successful recovery from a transient problem and repeated deterministic failure. Assert the resulting number of dispatches or the exact remaining limit of the test. A mocked null alone cannot demonstrate the scheduler stops.
6. Exercise representative synthetic orders for software and market research through the affected desk. Inspect the stored decisions, draft status before approval, exact accepted successor and next workflow step. Cover a genuine reviewer correction without regenerating valid author material.
7. Compile and run focused existing tests for outcome decisions, freeze, revision and relevant isolated end-to-end cases. Record command, counts, skips and failures. Never count a skipped or mocked route as a working full lifecycle. Avoid shared live output and external model calls.

## Delivery

Return changed files and a concise report with root cause, proof before and after, what protects downstream acceptance, what prevents repeated dispatch, remaining limits and deployment implications. Separate code verified in isolation from live orders. Leave a reviewable diff. Report completion to the lead when done.
