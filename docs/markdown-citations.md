# Markdown citations

[Zotero Agent](chat-plugin.md#markdown-notes-and-citations) and [MyToolkit](https://github.com/chs33/my-zotero-toolkit#opening-a-source-from-a-markdown-answer) use the same links. [Capture-bot](https://github.com/chs33/capture_bot#markdown-notes-on-iphone-and-ipad) follows them in the private web reader. The labels are ordinary Markdown.

| Target | Example destination with fictional attachment keys |
| --- | --- |
| PDF | `zotero://open-pdf/library/items/PDF23456?page=8&quote=The%20response%20doubled%20in%20seven%20days` |
| EPUB | `zotero://open-pdf/groups/42/items/EPUB2345?quote=The%20response%20doubled%20in%20seven%20days` |
| HTML snapshot | `zotero://open-pdf/library/items/HTML2345?quote=The%20response%20doubled%20in%20seven%20days` |
| Markdown | `zotero://open/library/items/MARK2345?quote=The%20response%20doubled%20in%20seven%20days` |

## Writing

Use the file's attachment key. Personal libraries use `library` and groups use `groups/<groupID>` with the stable group ID. Keep `zotero://select` for an item without a file. The PDF page is a one-based physical index. Markdown reading blocks have no page number.

Use a distinctive verbatim quote of up to 1,500 characters, normally 6–30 words. Encode values once, using `%20` for spaces and `%2B` for plus signs. A supplied EPUB `cfi` or HTML `sel` may precede `quote`. Existing annotations use `annotation=<annotationKey>` in place of the quote, optionally with a PDF page. No link contains serialized reader positions. Anyone who can see a URL can read its quote.

**Save as Markdown** stores exactly the UTF-8 text from Copy answer. It never looks up sources or rewrites destinations. **Save as note** can embed verified PDF, EPUB and HTML ranges for Zotero’s Show on Page command. Markdown targets and unresolved sources stay ordinary links.

## Following links

Resolve the library and attachment first. The content type chooses the reader. Verify the words within the supplied location or search the document. PDF search begins on the cited page and can recover a unique match on either neighboring page. Ambiguous passages stay unmarked. Navigation never creates an annotation.

Agent can resolve the three native reader formats alone. MyToolkit adds desktop protocol handling, ordinary native-note hyperlinks and Markdown passage navigation through its bundled Scholar Sketch. The web reader uses its own synced files. On iPhone and iPad, direct native links can open a PDF page, a book or a saved HTML snapshot. Use the web reader for quote highlighting and Markdown.

## Maintaining the contract

The [shared URL cases](../plugin/test/passage-links.json) exercise personal and group libraries, annotations and native hints. `desktopLocation` describes Zotero’s native fallback. It stays outside the URL. The shared TypeScript code is in `plugin/src/citation.ts` and `plugin/src/zotero/{links,navigation,passages,quote}.ts`. Run MyToolkit’s `vendor/zotero-passages/sync.sh` against this checkout after changing it. Keep Capture-bot’s `tests/passage-links.json` in sync.
