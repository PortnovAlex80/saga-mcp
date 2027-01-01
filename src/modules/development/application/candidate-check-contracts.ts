import { sha256Hex } from '../../../shared/canonical-json.js';

export const ACCESSIBLE_COUNTER_CHECK_PROVIDER_ID =
  'factory.accessible-counter-sandbox-check.v1';
export const ACCESSIBLE_COUNTER_CHECK_PROVIDER_VERSION = '1.0.0';
export const ACCESSIBLE_COUNTER_CHECK_PROVIDER_DIGEST = sha256Hex({
  providerId: ACCESSIBLE_COUNTER_CHECK_PROVIDER_ID,
  version: ACCESSIBLE_COUNTER_CHECK_PROVIDER_VERSION,
  harness: 'isolated-exact-git-tree-counter-dom-storage-keyboard-aria-v1',
});

export const AUTHORIZED_OBSERVER_CHECK_PROVIDER_ID =
  'factory.authorized-verification-observer.v1';
export const AUTHORIZED_OBSERVER_CHECK_PROVIDER_VERSION = '1.0.0';
export const AUTHORIZED_OBSERVER_CHECK_PROVIDER_DIGEST = sha256Hex({
  providerId: AUTHORIZED_OBSERVER_CHECK_PROVIDER_ID,
  version: AUTHORIZED_OBSERVER_CHECK_PROVIDER_VERSION,
  invariant: 'exact-candidate-method-plan-and-criterion-observer-authorization',
});

export const LOCAL_RUNNABILITY_CHECK_PROVIDER_ID =
  'factory.local-runnability.v1';
export const LOCAL_RUNNABILITY_CHECK_PROVIDER_VERSION = '1.5.0';
export const LOCAL_RUNNABILITY_CHECK_PROVIDER_DIGEST = sha256Hex({
  providerId: LOCAL_RUNNABILITY_CHECK_PROVIDER_ID,
  version: LOCAL_RUNNABILITY_CHECK_PROVIDER_VERSION,
  invariant:
    'exact-frozen-tree-prepared-oci-environment-isolated-test-and-serve-loopback-clean-shutdown',
  commandPolicy:
    'verbatim-profile-commands-on-isolated-host-or-one-prepared-worker-declared-oci-environment-loopback-only',
  processTerminationPolicy:
    'linux-proc-zombie-aware-and-live-process-tree-fail-closed-v1',
  subjectPolicy: 'accepted-readiness-manifest-bound-to-exact-integrated-source-v1',
});

/**
 * Executed whole-result authority (§6.7). The readiness manifest may declare
 * a journey section — one command per accepted outcome. This provider runs
 * each declared command against the EXACT frozen candidate tree (content-
 * addressed commit, never a moving ref) and records a per-outcome pass/fail
 * result in its receipt. An unavailable journey is explicitly blocked by
 * settlement; it is never inferred from the producer's assertion or from a
 * sum of per-AC passes.
 *
 * 1.1.0 — three-case discipline: only an EXECUTED product failure (non-zero
 * exit, timeout kill) yields outcome 'failed'; a check that could not
 * execute (subject unresolvable, malformed section, archive/extract
 * failure, unspawnable command) yields outcome 'error' so the gate routes
 * the repair to the readiness manifest author instead of reporting an
 * executed failure against the product. The digest bump retires every
 * receipt written by 1.0.0, whose 'failed' receipts may encode technical
 * (never-executed) conditions.
 */
export const DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID =
  'factory.development-journey.v1';
export const DEVELOPMENT_JOURNEY_CHECK_PROVIDER_VERSION = '1.1.0';
export const DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST = sha256Hex({
  providerId: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID,
  version: DEVELOPMENT_JOURNEY_CHECK_PROVIDER_VERSION,
  invariant: 'journey-commands-run-against-the-exact-frozen-tree-with-per-outcome-pass-fail-receipt',
  subjectPolicy: 'accepted-readiness-manifest-bound-to-exact-integrated-source-v1',
});
