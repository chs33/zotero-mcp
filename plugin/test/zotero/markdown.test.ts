import assert from "node:assert/strict";
import { test } from "node:test";
import { saveMarkdown } from "../../src/zotero/markdown.ts";

const pdf = "zotero://open-pdf/library/items/PDF00001?page=5&quote=Hello+%26+there";
const epub = "zotero://open-pdf/groups/42/items/EPUB0001?quote=Hello+%26+there";
const html = "zotero://open-pdf/library/items/HTML0001?quote=Hello+%26+there";
const library = { editable: true, filesEditable: true };
const types: Record<string, string> = {
  PDF00001: "application/pdf", EPUB0001: "application/epub+zip", HTML0001: "text/html",
};

const g = globalThis as any, previous = g.Zotero;
test.beforeEach(() => {
  g.Zotero = {
    Libraries: { userLibraryID: 1, get: () => ({ ...library, groupID: 42 }) },
    Groups: { getLibraryIDFromGroupID: (id: number) => id === 42 ? 7 : undefined },
    Items: { getByLibraryAndKey: (_id: number, key: string) => types[key] && { attachmentContentType: types[key] } },
  };
});

test.afterEach(() => {
  if (previous === undefined) delete g.Zotero; else g.Zotero = previous;
  library.editable = library.filesEditable = true;
});

test("raw Markdown export never opens a source or rewrites a link", async () => {
  const markdown = [pdf, epub, html, "zotero://open/library/items/MARK0001?quote=a%20sentence"]
    .map(href => "[é + 漢](" + href + ")").join("\r\n\r\n") + "\n\n`position=literal`";
  const prior = [g.IOUtils, g.PathUtils];
  let written = "";
  try {
    Object.assign(g.Zotero, {
      getTempDirectory: () => ({ path: "/tmp" }),
      File: { getValidFileName: (name: string) => name },
      Attachments: { importFromFile: () => ({ key: "SAVED001" }) },
    });
    g.Zotero.Items.getByLibraryAndKey = (_: number, key: string) => {
      assert.equal(key, "SAVED001");
      return { attachmentContentType: "text/markdown" };
    };
    g.PathUtils = { join: (...parts: string[]) => parts.join("/") };
    g.IOUtils = { makeDirectory() {}, async remove() {}, writeUTF8(_: string, value: string) { written = value; } };
    const saved = await saveMarkdown({ crypto: { randomUUID: () => "test" } },
      { markdown, scope: { kind: "library", library: { kind: "local", id: "1" } } });
    assert.equal(saved.uri, "zotero://open/library/items/SAVED001");
    assert.deepEqual(Buffer.from(written), Buffer.from(markdown));
  } finally { [g.IOUtils, g.PathUtils] = prior; }
});

test("a missing parent or restricted file library stops the export before opening any sources", async () => {
  const group = { kind: "group", id: "42" } as const;
  const req = { markdown: "[source](" + pdf + ")", scope: { kind: "library", library: group } } as const;
  await assert.rejects(saveMarkdown({}, { ...req, scope: { kind: "paper", library: group, itemKey: "MISSING1", label: "Lost" } }), /unavailable/);
  library.filesEditable = false;
  await assert.rejects(saveMarkdown({}, req), /file attachments/);
  library.editable = false;
  await assert.rejects(saveMarkdown({}, req), /read-only/);
});
