import assert from "node:assert/strict";
import { test } from "node:test";
import { ContextTracker, contextRefLabel } from "../../src/zotero/context.ts";
import { dropChips } from "../../src/zotero/drop.ts";
import { displayEvent, portableContext } from "../../src/zotero/remote.ts";
import type { Envelope } from "../../src/remote/protocol.ts";

test("composer and remote history identify individual files and notes by their own key and title", async () => {
  const parent = { key: "PAPER001", getDisplayTitle: () => "Parent paper" };
  const file = (id: number, key: string, title: string) => ({
    id, key, libraryID: 1, parentItem: parent, isAttachment: () => true,
    getDisplayTitle: () => title, getAnnotations: () => [],
  });
  const main = file(1, "FILE0001", "Full Text PDF");
  const supplement = file(2, "FILE0002", "Supplementary methods with a title longer than forty characters");
  const note = { id: 3, key: "NOTE0001", libraryID: 1, parentItem: parent, isAttachment: () => false,
    isNote: () => true, getNoteTitle: () => "Study notes", getDisplayTitle: () => "Wrong display title" };
  const items = [main, supplement, note];
  const expected = ["FILE0001 · Full Text PDF", `FILE0002 · ${supplement.getDisplayTitle()}`, "NOTE0001 · Study notes"];
  const globals = globalThis as unknown as { Zotero: unknown };
  const before = globals.Zotero;
  globals.Zotero = {
    Libraries: { userLibraryID: 1 }, Users: { getCurrentUserID: () => 42 },
    Items: {
      get: (id: number) => items.find(it => it.id === id),
      getByLibraryAndKey: (library: number, key: string) => library === 1 ? items.find(it => it.key === key) : undefined,
    },
    Reader: { getByTabID: () => ({ _item: supplement }) },
  };
  try {
    const tracker = new ContextTracker("test");
    const chips = tracker.current({ ZoteroPane: { getSelectedItems: () => items } });
    assert.deepEqual(chips.map(c => c.label), expected);
    assert.equal(chips[2]?.ref.itemKey, note.key);
    const reader = tracker.current({ Zotero_Tabs: { selectedType: "reader", selectedID: "tab" } });
    assert.equal(reader[0]?.label, expected[1]);
    assert.equal(reader[0]?.ref.attachmentKey, supplement.key);

    const dropped = await dropChips(tracker, { getData: (type: string) => type === "zotero/item" ? "1,2" : "" } as DataTransfer);
    assert.deepEqual(dropped.map(c => c.label), expected.slice(0, 2));
    assert.equal(new Set(dropped.map(c => c.id)).size, 2, "sibling attachments must not collapse into one chip");

    const envelope: Envelope = { conversationId: "c", seq: 1, eventId: "e", timestamp: 0,
      event: { t: "user", id: "u", text: "Read these", chips: [] },
      submission: { clientId: "device", text: "Read these", context: chips.map(c => portableContext(c)), imageAssetIds: [] } };
    const displayed = displayEvent(envelope);
    assert.equal(displayed.t, "user");
    if (displayed.t === "user") assert.deepEqual(displayed.chips.map(c => c.label), expected);
    envelope.submission!.context[0]!.pageLabel = "iv";
    const paged = displayEvent(envelope);
    if (paged.t === "user") assert.equal(paged.chips[0]?.label, `${expected[0]} · p.iv`);
    assert.equal(contextRefLabel({ libraryID: 1, itemKey: parent.key, attachmentKey: "MISSING1" }), "MISSING1");
  } finally { globals.Zotero = before; }
});
