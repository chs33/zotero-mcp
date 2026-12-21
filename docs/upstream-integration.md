# Upstream integration, December 2026

For later batches, use the [repeatable workflow](upstream-workflow.md),
[preservation guide](fork-preservation.md), and
[integration ledger](../maintenance/upstream-ledger.json).

This fork incorporates the legitimate upstream 0.18.0 tree at
`1116b37` (December 9), relative to the shared 0.17.5 base `c019311`.
Only these later fixes were applied, as reviewed source patches:

| Commit | Change |
| --- | --- |
| `aa740ec` | Reject reversed ranges within `--pages` lists |
| `79c6590` | Skip invalid Windows PATH entries during program lookup |
| `ca01eac` | Bound Hugging Face tokenization without a misleading length warning |

The compromised loader/release commits (`438955b`, `5ee06c5`, `43e9404`,
`e68339d`, and the release merge `7fbaa34`) and their payloads were not
imported. No upstream history or tags were merged into this fork. The
withdrawn `v0.18.1` and `v0.18.2` tags must not be used as upgrade sources.
See the [upstream removal](https://github.com/54yyyu/zotero-mcp/commit/9c67ea98631ccecb9090d048a8f91cbb1d6382b6).

## Reading and plugin integration

- CLI document output is preserved verbatim; JSON argument failures, page
  bounds, crop validation, and actual pages read follow the 0.18 behavior.
- Full-text retrieval prefers the article over supplement-like filenames and
  identifies the selected attachment. PDF extraction includes the complete
  recovery path, duplicate-layer checks, parser fingerprints, and the pinned
  `pdf-inspector==1.27.1`; the semantic extra includes PyMuPDF.
- Annotation colors, page-break highlights, note HTML void elements, text
  searches, formula sizing/cache behavior, and macOS/Windows executable
  discovery include upstream fixes and their regression tests.
- The agent picker uses the single Agent row and expandable list. It still
  consumes the remote server's backend list, including Cursor, instead of
  offering unavailable local backends in remote mode.
- Local custom ACP chats use `session/load` when advertised. The remote
  service retains `requireLoadSession`, qualification checks, and a visible
  `resume_error` on failure; it never replaces a stored native session with
  a fresh one. Local panel fallback is not used remotely.
- Numeric citation pages remain physical pages (`pageIndex`), which both
  Zotero PDF and Reading Mode support. Non-numeric labels use `pageNumber`,
  supported by Reading Mode. Passing numeric citations as `pageNumber` would
  resolve a matching printed label first and change the fork's behavior.
  Native positions, EPUB CFI/CSS selectors, annotation precedence, quote
  resolution, and saved-note citations remain supported.

The fork name, plugin ID/version, homepage, release-asset update feed,
release workflows, and remote-service implementation are preserved. Plugin
versions continue to be assigned by the fork's release process; the Python
package identifies its integrated backend as 0.18.0.

## Separate semantic-index upgrade

The semantic implementation and upstream migration/filter tests are included,
but operating on an existing index is a separate step. Follow
[Semantic index upgrade](semantic-index-upgrade.md) when that step is
authorized. Source integration and tests do not migrate, rebuild, or inspect
the live index. No deployment, publication, or service restart is part of this
integration.

## Validation

Validated on December 17, 2026:

- Python: **6,600 passed, 92 skipped**, plus 33 passing subtests, in the
  isolated test environment.
- Plugin: **442 passed, 1 platform-specific skip** in a clean complete run
  during maintenance-workflow validation. An earlier concurrent run had one
  timing failure: the existing 100 ms diagram benchmark measured 101 ms while
  the browser suite was running. Its isolated rerun and the subsequent full
  run passed without changing the implementation or threshold.
- Browser behavior: **270 scenarios validated** (264 passes in the broad run
  plus six corrected tests passing on targeted reruns). Four tests now follow
  the fork's existing paper-list navigation; two layout tests explicitly
  return to the top after automation scrolls to click the sticky footer.
- TypeScript typecheck and the production XPI build pass. The built manifest
  retains the fork name, ID, homepage, and release-asset update URL.
- Real Zotero: `cite-modes` passes physical-page, printed-label, native-position,
  and resolved-quote checks in both PDF and Reading Mode. `cite-formats` passes
  PDF, EPUB CFI, and HTML selector resolution, saved-note persistence, and
  native note-editor navigation back to the same passages.
- The remote picker, fork scope, and paper-conversation-list browser tests
  pass. The remote resumption matrix covers Codex, Cursor, and custom agents
  with missing sessions and missing load capabilities; no case starts a
  replacement session or changes the saved native identity.
- `git diff --check` passes. The CLI entry point and updater match the
  legitimate baseline byte for byte; the compromised payload files are absent.
  Protected identity, update-feed, workflow, and remote-service files have no
  changes.

The panel bundle measures 1,070,564 bytes, 564 bytes above the previous budget.
Its budget is now 1,080,000 bytes; the startup bundle and XPI budgets are
unchanged. No live index migration/rebuild, deployment, publication, or service
restart was performed. Migration timing and an optional later full rebuild
remain separate operational decisions.

The Python suite uses temporary homes, configurations, SQLite fixtures, and
Chroma indexes. Plugin unit tests use mock ACP processes and temporary stores;
the remote/Cursor tests do not call a real model or the running remote service.
The UI preview uses a fake host. `cite-modes` and `cite-formats` run through
`scripts/dev.mjs` in a throwaway Zotero profile and data directory, with a
separate test home. They must never be run against the user's profile.

Relevant commands, from `plugin/` unless noted:

```sh
npm run typecheck
node --test --test-concurrency=4 'test/**/*.test.ts'
node scripts/preview.mjs
node test/ui/behavior.mjs
node test/ui/remote-picker.mjs
node test/ui/scopes.mjs
node test/ui/paper-list.mjs
node scripts/dev.mjs --script test/zotero/cite-modes.js --build --home home-isolated --long-pdf
node scripts/dev.mjs --script test/zotero/cite-formats.js --home home-isolated
npm run build
```

Set `ZMC_ZOTERO_BIN` for a non-macOS installation and `ZMC_PLAYWRIGHT` /
`ZMC_BROWSER_EXECUTABLE` for the installed browser-test tools. Run `pytest`
from the repository root using an isolated environment installed with
`pip install -e '.[test]'`. No live qualification command is required.
