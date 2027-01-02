# One worker contract across launch providers

## Goal and boundary

Implement full first-message delivery plus a recoverable identical original for each SAGA worker execution. Previously Claude received the full prompt on stdin while Herdr received a file-reading assignment. The worker could start with partial information. Windows limits the entire command line to 32,767 UTF-16 units. Existing contracts can exceed 220 KB. Never send the contract as an OS argument.

Keep hiring policy, authorization, lifecycle, workshop behavior, tracking, external programs, templates and extensions unchanged. Use the existing provider interfaces and preserve operator-selected templates. No new dependencies. No changes to active workers, external configuration, live stores or running orders.

## Shared preparation

1. Inspect both production launch paths and buildPrompt. After composing the full existing identity, protocol, skills, original assignment, permitted tools, paths and recovery feedback, call one shared preparation function. Keep existing contract construction as the single source. Preserve essential provider-specific tool instructions without duplicating the work cycle.
2. Generate one unique, immutable UTF-8 file per execution before spawning. Use a worker-readable absolute path outside source-controlled product files and outside delivered artifacts. Respect existing access constraints. Prevent name collisions, unsafe identifiers and silent overwrites. Preserve previous executions. Do not expose full prompts in logs or version control.
3. Include the same text in the file and initial message. Put execution identity, the original path, an expected unique final marker and a list of actual required sections at the beginning. Repeat the path and identity near the end, then the unique marker on its own final line. Seeing the marker quoted in the header is insufficient. Explain how to check for missing sections and clipping. On doubt read the original in consecutive chunks until the matching final line. On identity mismatch, unreadable or incomplete recovery, stop and report a delivery issue via the existing authorized channel. Never guess. No compulsory second read for intact messages, model-generated hash or additional ceremony.
4. Count UTF-8 bytes after composition. Keep diagnostics limited to metadata and redacted errors. A file-write or transmission failure must not be treated as successful launch.

## Provider transports

- Claude Code uses the existing prompt pipe. Check asynchronous errors, closed pipe and backpressure, avoid silent early loss and preserve worker cleanup semantics.
- For Herdr 0.1.23 inspect hc schema, hc connect --help and the matching sources in the temporary herdr-transport-v0123 folder if present. Use the official hc connect stdin/stdout stream with a single JSON-RPC 2.0 terminal.run request encoded as UTF-8 JSON plus LF. params.argv is a JSON array containing the template and full message. It is never Windows argv. Preserve cwd, name, outlive_parent, no-wait and the physical terminal identity fence. Verify actual schema and response envelopes, including request id and first_message fields. Keep existing short management calls where appropriate. Never enable shell interpolation.
- Handle multiline Unicode, quotes, spaces, bounded output and timeout, stream errors, partial writes, malformed replies, RPC errors, absent or false delivery and ambiguous start. Do not create duplicate workers or blindly resend a contract after an uncertain outcome. Reconcile terminal identity and ensure safe cleanup within existing ownership rules. No automatic fallback to pointer-only instructions. Distinguish a terminal accepting input from proof of model context. Document the limits of paste, client context and truncation.

## Verification and handoff

Use isolated builds and temporary storage. Read AGENTS.md and C:/ai/docs/Herdr/README.md first. No hc wait, real model calls, live terminal launches, project restarts or live writes. Use harmless local dummy receivers and a mock hc executable or process boundary. Cover complete exact file/message match on both paths, recovery guidance, distinct executions, missing file/write failure, paths with spaces, CRLF, Cyrillic, quotes, emoji and messages at 32, 64, 128, 256 and 512 KiB. Assert payload is absent from process arguments. Test malformed, mismatched and negative replies, timeout, broken pipe and no duplicate launches. Preserve applicable provider, tracker and CLI tests. Avoid tests that merely assert source strings. Update stale contract documentation. Report changed files, isolated build location, commands, counts, caveats and rollout requirements. Lead handles review, changelog, commits and push.
