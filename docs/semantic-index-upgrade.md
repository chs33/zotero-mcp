# Semantic index upgrade: 0.17 to 0.18

**Pending operational step.** The code is integrated; the live index has not
been migrated or rebuilt. Do not run the commands below as part of a source
update or deployment without separately scheduling the index upgrade.

## What changes

Bibliographic items and attachments have their own records. Passages belong
to their attachment, and search resolves the current parent and metadata from
Zotero. New/changed items can index every attachment of the preferred kind,
and standalone attachments become searchable. Identical local file contents
reuse vectors. Metadata edits no longer require re-embedding unchanged files.
Local item text now includes publication, tags, and child-note text; notes
and annotations are not independent searchable records.

Existing 0.17 indexes remain readable. Automatic updates do not perform the
explicit migration or release held extra/standalone files. They may still
update ordinary changed items; this is not a promise of read-only operation
after a future service deployment.

## Migration procedure for a later maintenance window

1. Stop all processes that use the index and copy the configured
   `persist_directory` (normally `~/.config/zotero-mcp/chroma_db`). Keep the
   original environment/configuration with that backup. Do not rely on a
   package downgrade to undo index changes.
2. Run `zotero-mcp migrate-index --dry-run` using the intended configuration.
   Review ambiguous attachments and records that cannot retain their old
   passages. Then, if acceptable, run `zotero-mcp migrate-index`. This splits
   old collections when needed and re-keys identifiable passage vectors
   without calling the embedding provider. Ambiguous passages may need to
   be embedded by the subsequent update. Interrupted migrations can resume.
3. Run one explicit update for **each** library: `zotero-mcp update-db
   --fulltext` in local mode, or `zotero-mcp update-db` in web mode. This can
   embed newly eligible files and fill missing records/passages; a paid
   embedding provider can bill for that work. Check the selected library and
   configuration before each run.
4. Inspect `zotero-mcp db-status` and `zotero-mcp db-inspect --stats`. Review
   waiting files, remaining legacy records, and files omitted from unchanged
   old-layout items. Test representative searches and saved filters.

An explicit update does **not** guarantee every unchanged old item gets all
its files indexed. Items retaining their old article record may retain the
old file choice until the item changes or a full rebuild. Extractor changes
can cause files to be reread without embedding if the text stays the same;
records beside migrated passages can retain their old text. A later
`update-db --force-rebuild` applies the new extraction/metadata coverage to
everything, but re-embeds the entire library. It is optional, potentially
costly, and is not part of this integration. `repair-db` is for unreadable
indexes, not a migration shortcut.

## Saved filter changes

| Filter | 0.18 behavior |
| --- | --- |
| `{"tags":"a"}` | Membership in the item's tags, not equality with a joined tag string |
| `{"tags":"a b"}` | One literal tag named `a b`; use `$and` for two tags |
| `{"tags":{"$in":["a","b"]}}` | Either tag; `$ne` / `$nin` exclude matching tags |
| `{"item_type":"book","tags":"a"}` | Both conditions must match; multiple keys are ANDed, including inside `$or` |
| `title`, `doi`, `publication`, `creators`, `date`, `date_added`, `url`, `citation_key`, `item_type`, `item_key`, `tags` | Compared using current Zotero data, including local mode |
| `has_fulltext` | Whether indexed text exists for a file belonging to the item, not just this query's closest candidates |
| Unknown fields or malformed operators | Explicit error instead of silent nonmatches |

Page, section, group, and passage fields still use the index. See the full
[filter reference](semantic-search.md#filters) before changing saved queries.
Rollback means restoring the backup with the prior code/configuration while
all index users are stopped. Older clients can silently re-embed records
they do not understand, so do not share the upgraded index with old clients.
