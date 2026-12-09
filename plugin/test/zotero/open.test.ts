import { test } from "node:test";
import assert from "node:assert/strict";
import { EPUB_CFI } from "../../src/citation.ts";
import { parseZoteroURI, uriFor } from "../../src/zotero/open.ts";
import { nativeView } from "../../src/zotero/passages.ts";

test("native citation targets retain positions and translate stable group IDs into local library IDs", () => {
  const g = globalThis as any, previous = g.Zotero;
  g.Zotero = {
    Libraries: { userLibraryID: 1, get: () => ({ groupID: 42 }) },
    Groups: { getLibraryIDFromGroupID: (id: number) => id === 42 ? 7 : undefined },
    Items: { getByLibraryAndKey: () => ({ attachmentContentType: "application/epub+zip" }) },
  };
  try {
    const position = { type: "FragmentSelector", conformsTo: EPUB_CFI, value: "epubcfi(/6/4!/4/2,/1:10,/1:85)" } as const;
    const href = uriFor({ libraryID: 7, attachmentKey: "ABCDEFGH", position });
    assert.match(href, /^zotero:\/\/open\/groups\/42\/items\/ABCDEFGH\?/);
    assert.deepEqual(parseZoteroURI(href), { libraryID: 7, attachmentKey: "ABCDEFGH", position });
    assert.deepEqual(parseZoteroURI("zotero://open/library/items/ABCDEFGH?cfi=" + encodeURIComponent(position.value))?.position, position);
    assert.deepEqual(parseZoteroURI("zotero://open/library/items/ABCDEFGH?sel=%23section-3")?.position, { type: "CssSelector", value: "#section-3" });
    assert.equal(parseZoteroURI(href.replace("groups/42", "groups/43")), null);
    assert.equal(parseZoteroURI("zotero://open/library/items/ABCDEFGH?position=%7Bbad")?.position, undefined);
    const physical = uriFor({ libraryID: 1, attachmentKey: "ABCDEFGH", pageIndex: 7, pageLabel: "iv" });
    assert.match(physical, /page=8/, "physical page takes precedence over printed labels");
  } finally { if (previous === undefined) delete g.Zotero; else g.Zotero = previous; }
});

test("position resolution uses the native document rather than a reading-mode overlay", async () => {
  const primary = { toSelector() {}, _getRoots() {}, initializedPromise: Promise.resolve() };
  const overlay = { toSelector() {}, _getRoots() {}, initializedPromise: Promise.resolve() };
  assert.equal(await nativeView({ _internalReader: { _primaryView: primary, _lastView: overlay } }, false), primary);
});
