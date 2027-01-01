# Readiness certification checklist

- Read the exact integrated-source ProductRef and payload supplied upstream.
- Inspect the exact committed repository tree; do not use a moving branch as authority.
- Declare one `primary` target with explicit install, complete test and (for a service) start commands.
- When the frozen plan declares accepted outcomes, add one `journey` entry per
  outcome that needs executed whole-result proof (deterministic, non-interactive,
  exit 0 only when the outcome's journey is observable on the exact tree).
- Copy sourceCandidate schema/ref/hash exactly.
- Submit `factory.development-readiness-manifest.v1`; then call `worker_done`.
- For a served target, bind the service to the Factory-provided `PORT`
  environment variable; never hardcode a numeric port in `startCommand`.
- If a runnability or journey command is EXECUTED and the product fails, that
  Gate outcome is final and correct: the verification succeeded with a negative
  verdict and the finding routes to the assembly owner — do not repair this
  manifest, do not loosen the command, do not resubmit.
- Repair this manifest and resubmit only when a command COULD NOT EXECUTE
  (not found, malformed journey section, environment or substrate unavailable):
  an indeterminate outcome, not a verdict against the product.
- A journey command must exit non-zero when the outcome is NOT observable;
  never write it to pass unconditionally.
