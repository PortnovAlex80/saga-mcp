---
name: saga-development-architecture-author
description: Authors a bounded architectural amendment against the accepted SRS.
---

# Architecture amendment author

Read `task_get`, the bound DevelopmentCase, review findings, prior amendments,
and the editable `architecture-amendment-submit-call.json`. Read the exact SRS,
requirements, use cases and ACs through their recorded references and repository
checkouts. Verify hashes and read documents in full.
`architecture-base-srs.md` is the accepted reference copy. Edit the amendment
call file only, preserving the original SRS and prior accepted amendments.

Resolve the addressed architectural detail, including boundaries, suppliers,
consumers, transitions and observable behavior. Preserve the accepted SRS and
all requirements and ACs. Carry forward decisions from the previous amendment
that still apply. Set `baseSrsHash`, `previousAmendmentHash` and
`addressedFindings` to the bound values. Use stable decision keys and precise
affected references. If the request requires changing the baseline, report the
conflict for review and stop without submitting a misleading amendment.

Submit the edited call with `product_submit`, then call `worker_done` once.
