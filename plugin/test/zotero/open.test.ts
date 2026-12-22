import { test } from "node:test";
import assert from "node:assert/strict";
import { EPUB_CFI } from "../../src/citation.ts";
import { openTarget, parseZoteroURI, uriFor } from "../../src/zotero/open.ts";
import { nativeView } from "../../src/zotero/passages.ts";

test("a paper title selects the item in its own library even when the chat includes a PDF", async () => {
  const g = globalThis as any, previous = g.Zotero;
  const actions: (string | number)[] = [];
  const win = {
    Zotero_Tabs: { select: (tab: string) => actions.push(tab) },
    ZoteroPane: { selectItem: (id: number) => actions.push(id) },
  };
  g.Zotero = {
    Libraries: { userLibraryID: 1, get: () => ({ groupID: 42 }) },
    Groups: { getLibraryIDFromGroupID: (id: number) => id === 42 ? 7 : undefined },
    Items: { getByLibraryAndKey: (id: number, key: string) => id === 7 && key === "PAPER001" ? { id: 123 } : undefined },
  };
  try {
    const paper = { kind: "paper", label: "Paper A", library: { kind: "group", id: "42" }, itemKey: "PAPER001", attachmentKey: "ATT00001" } as const;
    await openTarget(win, paper);
    await assert.rejects(openTarget(win, { ...paper, library: { kind: "group", id: "99" } }), /unavailable/);
    assert.deepEqual(actions, ["zotero-pane", 123]);
  } finally { if (previous === undefined) delete g.Zotero; else g.Zotero = previous; }
});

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

test("citation navigation keeps physical pages distinct from labels and preserves native targets", async () => {
  const g = globalThis as any, previous = g.Zotero;
  const opened: unknown[] = [];
  g.Zotero = {
    Libraries: { userLibraryID: 1 },
    Items: { getByLibraryAndKey: () => ({ id: 42, attachmentContentType: "application/pdf" }) },
    Reader: { open: async (_id: number, location: unknown) => { opened.push(location); } },
  };
  try {
    const base = "zotero://open-pdf/library/items/ABCDEFGH?";
    await openTarget({}, base + "page=3");
    await openTarget({}, base + "page=iv");
    const position = { pageIndex: 7, rects: [[10, 20, 30, 40]] };
    await openTarget({}, base + new URLSearchParams({ page: "3", position: JSON.stringify(position), quote: "must not replace position" }));
    await openTarget({}, base + "page=3&annotation=ANNOT001&quote=ignored");
    const cfi = "epubcfi(/6/4!/4/2,/1:10,/1:85)";
    await openTarget({}, "zotero://open/library/items/ABCDEFGH?" + new URLSearchParams({ cfi }));
    await openTarget({}, "zotero://open/library/items/ABCDEFGH?sel=%23section-3");
    assert.deepEqual(opened, [
      { pageIndex: 2 }, // pageNumber would resolve a printed "3" before physical page 3.
      { pageNumber: "iv" }, // pageLabel is ignored in Reading Mode.
      { position }, { annotationID: "ANNOT001" },
      { position: { type: "FragmentSelector", conformsTo: EPUB_CFI, value: cfi } },
      { position: { type: "CssSelector", value: "#section-3" } },
    ]);
  } finally { if (previous === undefined) delete g.Zotero; else g.Zotero = previous; }
});

test("a missed quote falls back to the physical page on an already-open reader", async () => {
  const g = globalThis as any, previous = g.Zotero;
  const navigated: unknown[] = [];
  const reader = { itemID: 42, _internalReader: {}, navigate: async (location: unknown) => { navigated.push(location); } };
  g.Zotero = {
    Libraries: { userLibraryID: 1 },
    Items: { getByLibraryAndKey: () => ({ id: 42, attachmentContentType: "application/pdf" }) },
    Reader: { _readers: [reader], open: async () => reader },
  };
  try {
    await openTarget({}, "zotero://open-pdf/library/items/ABCDEFGH?page=3&quote=missing%20passage");
    assert.deepEqual(navigated, [{ pageIndex: 2 }]);
  } finally { if (previous === undefined) delete g.Zotero; else g.Zotero = previous; }
});
