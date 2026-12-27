import { readFileSync } from "node:fs";
import { formatOf, parsePassage, passageURL } from "../../src/zotero/links.ts";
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

test("canonical URL fixtures round-trip and never contain an encoded reader position", () => {
  const fixtures = JSON.parse(readFileSync(new URL("../passage-links.json", import.meta.url), "utf8"));
  assert.equal(fixtures.length, 18);
  for (const { url, contentType } of fixtures) {
    const parsed = parsePassage(url);
    assert.ok(parsed);
    assert.equal(passageURL(formatOf({ attachmentContentType: contentType })!, parsed), url);
    assert.ok(!url.includes("position="));
  }
  const special = "漢 & + (test) # %";
  const url = passageURL("md", { scope: "library", key: "ABCD1234", quote: special });
  assert.ok(url.endsWith("%20%26%20%2B%20%28test%29%20%23%20%25"));
  assert.equal(parsePassage(url)?.quote, special);
  for (const extra of ["&quote=x", "&annotation=TEST0001", "&page=0", "&sel=p&cfi=x", "&position=xyz"]) {
    assert.equal(parsePassage(url + extra), null);
  }
});

test("selection URLs keep native hints, scoped keys and the words only", () => {
  const g = globalThis as any, previous = g.Zotero;
  let mime = "application/epub+zip";
  g.Zotero = {
    Libraries: { userLibraryID: 1, get: () => ({ groupID: 42 }) },
    Groups: { getLibraryIDFromGroupID: (id: number) => id === 42 ? 7 : undefined },
    Items: { getByLibraryAndKey: () => ({ attachmentContentType: mime }) },
  };
  try {
    const position = { type: "FragmentSelector", conformsTo: EPUB_CFI, value: "epubcfi(/6/4!/4/2,/1:10,/1:85)" } as const;
    const href = uriFor({ libraryID: 7, attachmentKey: "ABCDEFGH", position }, "selected words");
    assert.match(href, /^zotero:\/\/open-pdf\/groups\/42\/items\/ABCDEFGH\?cfi=/);
    assert.deepEqual(parseZoteroURI(href), { libraryID: 7, attachmentKey: "ABCDEFGH", position, quote: "selected words" });
    assert.equal(parseZoteroURI(href.replace("groups/42", "groups/43")), null);
    mime = "application/pdf";
    const pdf = uriFor({ libraryID: 1, attachmentKey: "ABCDEFGH", pageIndex: 7, pageLabel: "iv",
      position: { pageIndex: 7, rects: [[1,2,3,4]] } }, "words");
    assert.equal(pdf, "zotero://open-pdf/library/items/ABCDEFGH?page=8&quote=words");
  } finally { g.Zotero = previous; }
});

test("position resolution uses the native document rather than a reading-mode overlay", async () => {
  const primary = { toSelector() {}, _getRoots() {}, initializedPromise: Promise.resolve() };
  const overlay = { toSelector() {}, _getRoots() {}, initializedPromise: Promise.resolve() };
  assert.equal(await nativeView({ _internalReader: { _primaryView: primary, _lastView: overlay } }, false), primary);
});

test("Markdown chat clicks delegate once and fall back to a file without Scholar Sketch", async () => {
  const g = globalThis as any, previous = g.Zotero;
  const calls: unknown[] = [];
  const win = { ZoteroPane: { viewAttachment: (id: number) => calls.push(id) } };
  g.Zotero = { Libraries: { userLibraryID: 1 },
    Items: { getByLibraryAndKey: () => ({ id: 42, attachmentContentType: "text/markdown" }) },
    MyUtil: { api: { passages: { open: (s: string) => { calls.push(s); return "opened"; } } } } };
  const href = "zotero://open/library/items/ABCDEFGH?quote=words";
  try {
    await openTarget(win, href);
    delete g.Zotero.MyUtil;
    await openTarget(win, href);
    assert.deepEqual(calls, [href, 42]);
  } finally { g.Zotero = previous; }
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
