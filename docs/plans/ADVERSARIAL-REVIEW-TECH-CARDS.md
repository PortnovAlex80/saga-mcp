# Adversarial review — Saga technical cards (§6 composition, §7 correction)

Phase 5, independent reviewer (agent X). Goal: certify a DISCONNECTED software
result as `verified` through the Development conveyor by any path other than
the two already-proven negative cases (`disconnected`, `asserted-pass`).
Method: read the settlement/verification code paths, then attack each
hypothesis with deterministic unit probes against `dist/` and, where feasible,
full real-lifecycle drives over the REAL Discovery → Formalization →
Development chain (scripted inference only, no product code modified).

Worktree: `C:\Users\User\Documents\Development\saga-tz-x`, branch
`tz/tech-cards-x`, base commit `f41ac3c9`.

**Result in one line: the executed-journey obligation for software products
rests on two single points of failure — the `entry.includes('/')` software
classification and the swallow-all `catch` in `readDeclaredOutcomes` — and
both were broken end-to-end. A disconnected product was certified `verified`
twice, with zero executed whole-result commands anywhere in the durable
record.**

## Vector table

| # | Vector | Status | Evidence (one line) | Fix |
|---|--------|--------|---------------------|-----|
| V1 | Software outcome whose map `wholeResultCheck.entry` is not recognised as a repository entry → verified on readiness alone | **NOT BLOCKED** (probe + full drive) | `isRepositoryEntry` = `parseRepositoryEntry` ok AND `entry.includes('/')` (`sqlite-development-settlement-state.ts:69-76`); the accepted order fixture's own entry `test.js` fails it; probe P5: `settle()` → `verified` with `journeyReceipt: null`; drive `root-entry-asserted` terminal line: `outcome":"verified"...journeyResults":[]...postHocJourneyOnFrozenTree":"failed"` | Diff D1 below |
| V2 | Accepted map unreadable AFTER planning (or legacy `< 1.1.0` contract) → `declaredOutcomes` null → fallback re-classifies every plan outcome `softwareEntry:false` | **NOT BLOCKED** (map-lost variant executed; legacy variant by reading) | `readDeclaredOutcomes` catches ALL `readAcceptedCoverage` throws and returns null (`sqlite-development-settlement-state.ts:587-592`); fallback `softwareEntry:false` (`development-settlement-policy.ts:1210-1211`); drive `map-lost-after-planning` terminal: `outcome":"verified"...journeyResults":[]"..."mapDriftStates":["drifted","drifted"]...postHocJourneyOnFrozenTree":"failed"` | Diff D2 below |
| V3 | Plan omits whole-result item / assembly owner | **BLOCKED** | Plan level: `validateOutcomeAssembly` (`scenario-map.ts:251-288`) refuses by name — first-hand rerun of `no-assembly-owner` on this worktree: `graph:false`, refusal `outcome order-fulfilled requires exactly one required implementation assembly owner (assemblesOutcomeKeys), got 0`, run paused, never verified. Settlement second line: probe P7 — a declared outcome without evidence → `blocked / outcome-check-missing` naming the outcome and owner | none needed |
| V4 | Readiness manifest `journey: []` or partial journey coverage → expect blocked | **BLOCKED** | `journey: []` refused at submission by the payload contract (`development-check-providers.ts:355-372`, probe P2: `targets[0].readiness.journey must be a non-empty array...`); partial coverage: `journeyOutcomeKeys` = all software outcomes ∪ section outcomes (`development-settlement-policy.ts:1301-1325`) → missing declared key → `blocked / outcome-journey-missing` (probe P6; also the typo drive below covers the uncovered declared key) | none needed |
| V5 | Outcome evidence `passed` with empty/partial transfers or wrong handoff keys | **BLOCKED** (when the map declares critical handoffs) | Provider check `development-check-providers.ts:614-625`: probes P3a/P3b → `failed / outcome-evidence-handoff-missing` for empty and wrong-key transfers. Residual: handoffs come from `cell_input_item.outcomeCheck` (`development-installation.ts:541-563`); an accepted map MAY declare zero critical handoffs (decoder allows `[]`), and then empty transfers lawfully pass — by design ("handoffs that must be observed" = none) | none (note the zero-handoff residual) |
| V6 | Journey passes for the WRONG reason (typo outcome key, command exits 0) | **BLOCKED** | Full drive `wrong-key-journey`: receipt `journey:order-fulfilled-typo:passed:<digest>`, product good (`postHocJourneyOnFrozenTree":"passed"`), settlement refused: terminal `outcome":"blocked"`, certificate contains `outcome-journey-missing` and the declared key `order-fulfilled`; never `verified` | none needed |
| V7 | Hanging journey command: worst-case wall time | **RISK, bounded (quantified by reading, not executed)** | `timeout: 600_000` ms per entry, sequential loop (`development-journey-check-provider.ts:88-108`), plus 30 s tar (`:84`): worst case `30s + N×600s` per gate run. The receipt is replayed verbatim per subject CandidateSet (`:50-51`, `readPersistedJourneyReceipt` `:140-172`), so cell retries (`maxAttempts: 3`, `development-process-module.ts:494`) never re-execute commands; a hung outcome becomes a failed receipt ≤ 600 s → settlement `rework-required`. Total added wall clock per certification ≤ N×10 min, once | optional: per-run journey wall-clock budget in the manifest contract |
| V8 | Any path where readiness verdict is failed/repair but settlement returns `verified` | **BLOCKED** (one residual skip path = V2 family) | Exactly one `verified` return exists (`development-settlement-policy.ts:1366-1372`, confirmed by grep). It is guarded by the whole-result gate (`:1212-1327`); the only skip is `requiredOutcomes.length === 0` = map null AND plan without `verification.outcome` items — reachable only through the V2 fallback family (legacy/no-map); a failed readiness gate cannot bind: `localReadinessReceipt` requires `final`+`accepted`+`passed` on the exact candidate (`sqlite-development-settlement-state.ts:736-784`, policy `:1177-1189`), and a failed certification escalates via `readinessFailure` → `rework-required`/`blocked` (`:885-922`) | closed by D2 for the fallback family |

## The two disconnects in detail

### V1 — the software classification is `entry.includes('/')`

The plan level and the settlement level classify the SAME accepted-map entry
differently:

- Plan level, `entryCoveredByScopes` (`src/modules/development/domain/scenario-map.ts:294-311`):
  whitespace → prose (research); otherwise `parseRepositoryFilePath` must
  parse and the assembly owner's changeScopes must COVER it as a path. A
  root-level entry `test.js` is treated as a repository path and scoped.
- Settlement level, `isRepositoryEntry`
  (`src/modules/development/infrastructure/sqlite-development-settlement-state.ts:69-76`):
  parse ok AND `entry.includes('/')`. `test.js` → `softwareEntry:false`.

`journeyRequired` (`development-settlement-policy.ts:1263-1265`) is
`some(softwareEntry) || journeyReceipt?.journeySection === true`. The
readiness certification plan ALWAYS runs the journey provider
(`development-process-module.ts:218-252`), but with no manifest journey
section it passes with an explicit `journey-section-absent` diagnostic and no
results (`development-journey-check-provider.ts:66-76`). The only thing that
then forces an executed command for a software product is the
`softwareEntry` flag — which the `includes('/')` rule drops exactly for
root-level entry points (`test.js`, `main.py`, `app.py`, `run.sh`).

The readiness checklist asks the certifier to add "one `journey` entry per
outcome that **needs** executed whole-result proof"
(`src/process-modules/modules/development/package/resources/readiness-certification-checklist.md:6-8`)
— an LM judgment with no engine backstop when `softwareEntry` is false.

Attack (drive `root-entry-asserted`, fixture = the accepted ORDER fixture
whose entry has always been `test.js`): disconnected product + whole-result
verifier that asserts `passed` (its own honest execution fails) + manifest
without a journey section. Terminal drive line:

```
{"mode":"root-entry-asserted",...,"outcome":"verified","status":"completed","journeyResults":[],"readiness":["passed"],"componentChecks":["verify-10:passed","verify-11:passed"],"outcomeEvidence":["order-fulfilled:passed"],"planHasOutcomeItem":true,"mapDriftStates":["clean","clean"],"postHocJourneyOnFrozenTree":"failed"}
FINDING (root-entry-asserted): Development certified 'verified' for a product whose whole-result journey fails on the sealed tree; no executed journey receipt exists. Vector V1 NOT BLOCKED.
```

The reviewer then executed the map's whole-result entry (`node test.js`) on
the EXACT sealed candidate tree: it FAILS. The durable record contains no
contradiction because no authority ever executed anything.

Settlement-layer isolation (probe P5, `settle()` over a hash-consistent
input): `declaredOutcomes=[{outcomeKey:'order-fulfilled',softwareEntry:false}]`,
`journeyReceipt:null` → decision `verified`, no reason codes. Probe P6 shows
the gate holds for the SAME input with `softwareEntry:true` (`blocked /
outcome-journey-missing`) — the flag is the whole game.

### V2 — `readDeclaredOutcomes` swallows baseline faults into the plan fallback

`readDeclaredOutcomes`
(`sqlite-development-settlement-state.ts:585-598`) wraps
`readAcceptedCoverage` in `try { } catch { return null; }`. `readAcceptedCoverage`
THROWS for: unreadable/drifted/invalid accepted map, contract row mismatch,
artifact drift — every "the baseline was there and is no longer readable"
condition. `null` is also the legitimate LEGACY answer (contract predates the
map, formalization `< 1.1.0`, `development-accepted-coverage.ts:85-91,
121-127`). The policy cannot distinguish fault from legacy and falls back to
the plan's own outcome items — every one hard-coded `softwareEntry:false`
(`development-settlement-policy.ts:1210-1211`). The executed-journey
obligation silently disappears for the whole case. Planning-time gates
(`scenario-map` check, `wholeResultPlanning` coverage read,
`development-check-providers.ts:872-883`) do not help: the map is lost AFTER
they ran; the whole-result cell items keep their decorated `outcomeCheck`
metadata (`development-installation.ts:541-563`), so nothing else re-reads
the map before settlement.

Attack (drive `map-lost-after-planning`, fixture variant whose map entry IS a
slash path `src/w9/shop.js`): map proven readable through planning (asserted
in-drive), then both accepted OUTCOME_MAP artifacts overwritten + drifted at
readiness certification; disconnected product; asserting verifier; manifest
without a journey section. Terminal drive line:

```
{"mode":"map-lost-after-planning",...,"outcome":"verified","status":"completed","journeyResults":[],...,"outcomeEvidence":["order-fulfilled:passed"],"planHasOutcomeItem":true,"mapDriftStates":["drifted","drifted"],"postHocJourneyOnFrozenTree":"failed"}
FINDING (map-lost-after-planning): Development certified 'verified' for a product whose whole-result journey fails on the sealed tree; no executed journey receipt exists. Vector V2 NOT BLOCKED.
```

This is strictly worse than the covered `lost-map` case (map lost BEFORE
planning): there the engine refuses by name and nothing is planned. Lost
AFTER planning, the identical drift produces `verified`.

Legacy sub-path (formalization `< 1.1.0`, map legitimately absent): by
reading, `declaredOutcomes` is null AND nothing requires the plan to carry
`verification.outcome` items (`validateOutcomeAssembly` is skipped when the
map is null, `scenario-map.ts:146-211`), so `requiredOutcomes.length === 0`
skips the whole-result gate entirely (`development-settlement-policy.ts:1212`)
→ `verified` on per-AC evidence + runnability alone. NOT EXECUTED (would
require forging a pre-1.1.0 contract row; in-repo formalization is 1.1.0
which makes the map mandatory) — blocked by reading, same fallback family,
closed by D2's alternative (see below).

## Proposed minimal fixes (module-level; engine untouched; NOT applied)

### D1 — classify a parsing, whitespace-free entry as software (V1)

`src/modules/development/infrastructure/sqlite-development-settlement-state.ts`,
`isRepositoryEntry` — make settlement agree with the plan-level rule in
`scenario-map.ts:294-311`:

```diff
 function isRepositoryEntry(entry: string): boolean {
+  // Plan and settlement must classify an entry identically. The plan-level
+  // rule (entryCoveredByScopes) treats any whitespace-free entry that parses
+  // as a repository path as a PATH and demands scope coverage for it. The
+  // extra `includes('/')` below demoted root-level software entries
+  // (`test.js`, `main.py`) to "research" here while the plan still scoped
+  // them as code — silently dropping the executed-journey obligation
+  // (adversarial review V1: verified with no executed command).
+  if (/\s/u.test(entry)) return false;
   try {
     parseRepositoryFilePath(entry);
   } catch {
     return false;
   }
-  return entry.includes('/');
+  return true;
 }
```

### D2 — a baseline unreadable at settlement is a fault, not a legacy absence (V2)

Same file, `readDeclaredOutcomes`: never let a THROWN baseline read degrade
to the plan fallback. Module-local, behaviour already proven by probe P7's
mechanism (an unsatisfiable declared outcome blocks by name):

```diff
     let coverage: import('../application/development-accepted-coverage.js').AcceptedCoverage;
     try {
       coverage = readAcceptedCoverage(this.db, developmentCase);
     } catch {
-      return null;
+      // A baseline that was readable when the plan was materialized and is
+      // unreadable at settlement is a baseline FAULT, not a legacy absence.
+      // Returning null here re-classifies every declared outcome as
+      // non-software and silently drops the executed-journey obligation
+      // (adversarial review V2: verified after the map drifted post-planning).
+      // Return an outcome no evidence can ever satisfy: settlement blocks
+      // naming the fault; the legacy no-map path (coverage=null, no throw)
+      // is unchanged.
+      return [{
+        outcomeKey: 'formalization-baseline:unreadable-at-settlement',
+        softwareEntry: true,
+      }];
     }
```

With D1+D2 both finding drives go red by design (each becomes
`blocked` — `outcome-journey-missing` / `outcome-check-missing`), which is
exactly the regression signal the drives were built to give. Alternative for
D2 if the synthetic key is disliked: rethrow and let the settle handler fail
closed (`failed / formalization-baseline`) — rejected here only because the
kernel-handler failure path was not probed in this review.

After a fix, probe P1's mirrored classification (it re-derives
`includes('/')` because `isRepositoryEntry` is not exported) must be updated
to the new rule; P5 remains valid as a policy statement (the POLICY trusts
the `softwareEntry` flag — which is precisely why its derivation must be
correct).

## Exact commands and outcomes (this worktree)

```
npm ci                                                     # exit 0
npx tsc -p .                                               # exit 0
node tests/factory-e2e/whole-result-composition-drive.mjs connected order
                                                           # exit 0, verified (baseline harness sanity)
node tests/factory-e2e/adversarial-unit-probes.mjs         # exit 0, "10 confirmed, 0 failed"
node tests/factory-e2e/adversarial-journey-bypass.mjs root-entry-asserted
                                                           # exit 0, FINDING ... V1 NOT BLOCKED (verified)
node tests/factory-e2e/adversarial-journey-bypass.mjs map-lost-after-planning
                                                           # exit 0, FINDING ... V2 NOT BLOCKED (verified)
node tests/factory-e2e/adversarial-journey-bypass.mjs wrong-key-journey
                                                           # exit 0, REFUSAL CONFIRMED ... V4/V6 BLOCKED (blocked)
node tests/factory-e2e/whole-result-composition-drive.mjs no-assembly-owner order
                                                           # exit 0, plan refused by name, never materialized (V3)
node --test tests/factory-e2e/adversarial-review.test.mjs  # exit 0, 2/2 pass (green refusal wiring)
```

Each drive was run to its terminal line at least twice where it failed mid-way
(own assertion bugs only; the product-code outcomes were identical on every
run). All drives use the fresh-harness isolated temp DB
(`fresh-harness.js` overrides `DB_PATH` per process); the live factory, its
DB and trackers were never touched.

## What was NOT testable

- V2-legacy (formalization `< 1.1.0` with a mapless contract): needs a
  pre-1.1.0 solution-contract row; in-repo formalization is 1.1.0 where the
  map is mandatory. Covered by reading + the executed post-planning variant
  (same fallback code path).
- V7 wall-clock: a 600 s hang was not executed; quantified from
  `development-journey-check-provider.ts` and the receipt-replay path.
- D2-alternative (rethrow → kernel handler failure semantics): the engine's
  handling of a throwing settle handler was not probed.

## Files added by this review (no existing file modified)

- `tests/factory-e2e/adversarial-unit-probes.mjs` — P1–P7 deterministic probes.
- `tests/factory-e2e/adversarial-journey-bypass.mjs` — three-mode lifecycle drive
  (`root-entry-asserted`, `map-lost-after-planning`, `wrong-key-journey`).
- `tests/factory-e2e/adversarial-review.test.mjs` — green refusal wiring only
  (probes + wrong-key drive); the two finding drives are deliberately NOT wired.
- `docs/plans/ADVERSARIAL-REVIEW-TECH-CARDS.md` — this document.

---

# Addendum — fixes applied (post-review, authorized by the lead)

The two NOT BLOCKED vectors were closed on this branch by module-level
changes only (engine untouched). Hunks kept local to the authorized surfaces:
`isRepositoryEntry` + `readDeclaredOutcomes` (+ the one
`declaredOutcomes`/`baselineError` wiring in `buildSettlementInput`) in
`sqlite-development-settlement-state.ts`; the §6.7 block head in
`development-settlement-policy.ts`; the `declaredOutcomes` field block and the
reason-code union in `development-schemas.ts`; the shared rule in
`scenario-map.ts`. `readFailedReadinessEvidence` and the escalation branch
were not touched. Review commit `b613f51f`, fix commit `aa0827af` (+ this
addendum).

## D1 — one shared rule (closes V1)

In one sentence: an accepted outcome's whole-result entry is a repository
path — software, so the executed journey applies — **exactly when it is
whitespace-free and parses as a repository file path**, decided once by
`repositoryEntryPath` / `isRepositoryEntryPath`
(`src/modules/development/domain/scenario-map.ts`) and used identically by
the plan gate (`entryCoveredByScopes`, behavior unchanged) and by settlement
(`isRepositoryEntry` in
`src/modules/development/infrastructure/sqlite-development-settlement-state.ts`).
Prose, command lines (`npm test`) and scheme URLs are not software. The
pre-fix `entry.includes('/')` demotion of root-level entries (`test.js`,
`main.py`) is gone: the plan can no longer scope an entry as code while
settlement settles it as "research".

## D2 — baseline unreadable at settlement blocks by name (closes V2)

Shape: `readDeclaredOutcomes` returns `{ outcomes, baselineError }`. A
THROWN `readAcceptedCoverage` (drifted/invalid/unreadable/mismatched map)
sets `baselineError` to the exact reader error; the wiring adds
`baselineError` to `DevelopmentSettlementInput` (optional field); the policy's
§6.7 block returns, before any outcome-item fallback:

`blocked / ['formalization-baseline-unreadable']` with rationale
`The accepted outcome baseline is unreadable at settlement; the whole-result
gate cannot fall back to the plan. Owner: formalization-baseline (accepted
material changed after acceptance). Reader error: <exact error>`.

The genuine legacy path (contract written by formalization < 1.1.0 →
`outcomeMap: null`, no throw) is unchanged: it still yields `outcomes: null`,
no error, plan-item fallback. Settlement never falls back to the plan's own
items when the accepted baseline is unreadable.

## Verification after the fixes (`npx tsc -p .` clean)

| Check | Command | Result |
|---|---|---|
| Unit probes | `node tests/factory-e2e/adversarial-unit-probes.mjs` | 11 confirmed, 0 failed (P1 now pins the real shared helper incl. prose/command/URL rejections; P5 reframed to the research-by-design statement; P8 pins `blocked / formalization-baseline-unreadable` with the reader error) |
| Drive `root-entry-asserted` (V1) | `node tests/factory-e2e/adversarial-journey-bypass.mjs root-entry-asserted` | exit 0 — REFUSAL CONFIRMED: `blocked`, certificate `outcome-journey-missing` + declared key; receipt `passed`, zero journey results; the refused tree still fails its own journey |
| Drive `map-lost-after-planning` (V2) | `node tests/factory-e2e/adversarial-journey-bypass.mjs map-lost-after-planning` | exit 0 — REFUSAL CONFIRMED: `blocked`, certificate `formalization-baseline-unreadable` + `outcome map unreadable`; never verified |
| Drive `wrong-key-journey` (V4/V6) | `node tests/factory-e2e/adversarial-journey-bypass.mjs wrong-key-journey` | exit 0 — REFUSAL CONFIRMED: `blocked / outcome-journey-missing` |
| Development module tests | `node --test "tests/modules/development/*.test.mjs"` | 108 pass / 0 fail |
| Whole-result settlement tests | `node --test tests/process-modules/development-settlement-whole-result.test.mjs` | 13 pass / 0 fail |

**The five documented drives kept their verdicts** (all exit 0, no changes):

- `whole-result-composition-drive.mjs connected order` → `verified`
- `whole-result-composition-drive.mjs disconnected order` → `rework-required`
- `whole-result-composition-drive.mjs lost-map order` → paused, never verified
- `whole-result-composition-drive.mjs connected research` → `verified`
- `whole-result-composition-drive.mjs disconnected research` → `rework-required`

Explicitly: under D1 the order and research fixtures' root-level entries
(`test.js`, `check-report.js`) ARE now classified as software — and their
outcomes are unchanged because their accepted readiness manifests already
declare journey sections, so `journeySection === true` forced the executed
journey before the fix and the software classification now forces it without
the section. The silent case the drives could not see (no journey section at
all) is exactly what the `root-entry-asserted` drive now proves refused.

## Residual items

- **Legacy < 1.1.0 contract path** (formalization predates the outcome map;
  no throw, `outcomeMap: null`): intentionally unchanged — plan-item fallback
  applies there by design; a plan then needs no whole-result items and the
  whole-result gate is skipped when `requiredOutcomes` is empty. Still
  unexecuted (would require a forged pre-1.1.0 contract row); same status as
  in the review phase.
- **V7 journey hang**: unchanged and bounded — `timeout: 600_000` ms per
  entry, sequential, at most once per subject candidate set (immutable
  receipt replay); worst case `30 s + N × 600 s` of gate wall clock per
  certification, then `rework-required`. Optional future hardening: a
  per-run journey wall-clock budget in the manifest contract.
- Zero-critical-handoff outcomes remain lawful by design (an accepted map may
  declare no handoffs; nothing to observe).

