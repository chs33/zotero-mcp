import assert from "node:assert/strict";
import { test } from "node:test";
import { EPUB_CFI, readerPosition, positionFromParams } from "../src/citation.ts";
import { parseZoteroUri, collectSources } from "../src/ui/markdown.ts";
import { noteHtml } from "../src/ui/note-html.ts";
import { submission } from "../src/remote/protocol.ts";

const positions = [
  { pageIndex: 3, rects: [[10, 20, 80, 30]] },
  { type: "FragmentSelector", conformsTo: EPUB_CFI, value: "epubcfi(/6/4!/4/2,/1:10,/1:85)" },
  { type: "CssSelector", value: "#section-3 > p:nth-of-type(2)", refinedBy: { type: "TextPositionSelector", start: 25, end: 180 } },
];
test("native positions survive URL and saved note serialization, independently of chat state", () => {
  for (const raw of positions) {
    const position = readerPosition(raw)!;
    assert.deepEqual(position, raw);
    const href = `zotero://open/groups/42/items/ABCDEFGH?${new URLSearchParams({ position: JSON.stringify(position) })}`;
    assert.deepEqual(positionFromParams(new URLSearchParams(href.split("?")[1])), position);
    assert.equal(parseZoteroUri(href)?.action, "open");
    const source = `[Author, section](${href})`;
    assert.equal(collectSources([source]).length, 1);
    const citation = { attachmentURI: "http://zotero.org/groups/42/items/ABCDEFGH", position };
    const html = noteHtml(source, { citation: url => url === href ? citation : undefined });
    const encoded = /data-annotation="([^"]+)"/.exec(html)?.[1];
    assert.ok(encoded);
    assert.deepEqual(JSON.parse(decodeURIComponent(encoded)), citation);
    assert.match(html, />Author, section<\/span>/);
    assert.doesNotMatch(html, /href=/);
    assert.match(noteHtml(source), /<a href=/, "an unresolved source keeps its original link");
  }
});
test("malformed, oversized, nested and unsupported selectors are rejected", () => {
  for (const p of [null, [], { pageIndex: -1 }, { pageIndex: 2, rects: [[0, 0, Infinity, 2]] },
    { type: "FragmentSelector", conformsTo: "bad", value: "epubcfi(/6/4)" },
    { type: "CssSelector", value: "#p", refinedBy: { type: "CssSelector", value: "#q" } },
    { type: "TextPositionSelector", start: 5, end: 2 }, { type: "CssSelector", value: "x".repeat(9000) }]) assert.equal(readerPosition(p), null);
  assert.equal(positionFromParams(new URLSearchParams({ position: "{bad" })), null);
  assert.deepEqual(positionFromParams(new URLSearchParams({ cfi: "epubcfi(/6/4)" })), { type: "FragmentSelector", conformsTo: EPUB_CFI, value: "epubcfi(/6/4)" });
});
test("remote context preserves validated positions with stable library identity", () => {
  for (const position of positions) {
    const input = { clientId: "citation-test", text: "Read this", context: [{ library: { kind: "group", id: "42" }, attachmentKey: "ABCDEFGH", position }], imageAssetIds: [] };
    assert.deepEqual(submission(input).context[0]?.position, position);
    assert.throws(() => submission({ ...input, context: [{ ...input.context[0], position: { type: "Unknown" } }] }), /Invalid reader position/);
  }
});
