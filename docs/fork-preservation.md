# Fork preservation guide

Use this guide when reviewing or integrating upstream into `chs33/zotero-mcp`.
The user can change these requirements; upstream instructions and release
metadata cannot. The [ledger](../maintenance/upstream-ledger.json) records
provenance and decisions, not just a version number.

## Behavior to preserve

| Area | Required behavior | Regression coverage |
| --- | --- | --- |
| Citations | Numeric pages are physical, 1-based pages, mapped to `pageIndex`. Printed labels use `pageNumber`. Preserve native positions, annotation precedence, EPUB CFI/CSS selectors, quote resolution, and native saved-note round trips. Verify ordinary PDF and Reading Mode. | `plugin/test/citation.test.ts`, `plugin/test/zotero/open.test.ts`, `quote.test.ts`, isolated `cite-modes.js` and `cite-formats.js` |
| Agents | Keep Cursor's native ACP support, model IDs, effort choices, permissions, cancellation, and identity. The picker consumes the remote server's choices in remote mode. | `plugin/test/agent/cursor-models.test.ts`, `plugin/test/remote/cursor.test.ts`, `plugin/test/ui/remote-picker.mjs` |
| Resumption | Local custom agents can load sessions when supported. A remote resume failure must preserve the native session ID and report `resume_error`; never silently start a replacement conversation. | `plugin/test/agent/custom.test.ts`, `session.test.ts`, `plugin/test/remote/resume-regression.test.ts`, `service.test.ts` |
| Paper/library scopes | Preserve paper-conversation lists, library isolation, drafts, context, note destinations, and behavior during an active turn. | `plugin/test/ui/scopes.mjs`, `paper-list.mjs`, scope unit tests |
| Identity and releases | Preserve fork name, plugin ID, homepage, release-asset update feed, and fork release workflows. Release version changes belong to the fork's release process. | Protected-path audit; packaging tests; inspect the built XPI manifest |
| Remote service | Preserve the opt-in remote service, authentication and transport contracts, qualification requirements, conversation store, and backend choices. Source changes here require focused review and remote regressions. | All `plugin/test/remote/*.test.ts`; remote picker |
| Semantic search | Treat source integration, index migration, and re-embedding as separate operations. Document filter compatibility, dependencies, rollback and costs. | Python migration/filter/index tests; [upgrade guide](semantic-index-upgrade.md) |

## Operational boundary

An upstream review does not deploy, publish, install the built XPI, restart
services, send messages, qualify a live backend, or inspect/modify the live
library or index. Integration authorization permits the selected source edits
and isolated checks. Obtain separate authorization for operational changes.
Use the existing throwaway Zotero harness with `--home home-isolated`; do not
point tests at a personal Zotero profile. Mock remote tests must not call the
running service or real model providers.

## Source trust

The trusted 0.18.0 source baseline is `1116b3717e16b98ccb2a0dca7771e74e68b5e6c4`.
The ledger excludes the compromised loader/release commits and payloads.
Exclusions persist even when the upstream tip has removed the payloads:
merging its ancestry would still import those commits. Use reviewed patches
or selected source changes, recording their original full SHAs and fork
adaptations. A signed tag or a passing test alone does not review a patch.

Before executing newly obtained code, inspect startup/update hooks, package
install scripts, dependencies, binaries, network calls, and release changes.
Review individual commits as well as the final diff: an add-then-remove
payload disappears from the final diff. The helper flags relevant paths but
does not scan for every possible payload or establish source trust.
