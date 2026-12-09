import assert from "node:assert/strict";
import { test } from "node:test";
import { portableContext, displayEvent } from "../../src/zotero/remote.ts";
import type { ContextChip } from "../../src/types.ts";
import type { Envelope } from "../../src/remote/protocol.ts";

test("personal and group references round-trip across different local database IDs with physical pages and roman labels", () => {
  const globals = globalThis as unknown as { Zotero: unknown };
  const before = globals.Zotero;
  function device(user: number, group: number) {
    globals.Zotero = { Libraries: { userLibraryID: user, get: (id: number) => id === group ? { groupID: 888 } : undefined }, Users: { getCurrentUserID: () => 42 }, Groups: { getLibraryIDFromGroupID: (id: number) => id === 888 ? group : undefined }, Items: { getByLibraryAndKey: () => undefined } };
  }
  try {
    device(1, 7);
    const chip: ContextChip = { id: "selected", kind: "selection", label: "New unsynced selection", auto: true, pinned: false, ref: { libraryID: 7, itemKey: "ITEM1234", attachmentKey: "ABCD1234", annotationKey: "ANNO1234", pageIndex: 8, pageLabel: "iv" }, text: "Selected before annotation sync" };
    const group = portableContext(chip);
    const personal = portableContext({ ...chip, ref: { ...chip.ref, libraryID: 1 } });
    device(11, 99);
    assert.deepEqual(portableContext({ ...chip, ref: { ...chip.ref, libraryID: 99 } }), group);
    assert.deepEqual(portableContext({ ...chip, ref: { ...chip.ref, libraryID: 11 } }), personal);
    assert.equal(JSON.stringify(group).includes("libraryID"), false);
    const envelope: Envelope = { conversationId: "c", seq: 1, eventId: "e", timestamp: 0, event: { t: "user", id: "u", text: "read", chips: [] }, submission: { clientId: "mac-a", text: "read", context: [group, personal], imageAssetIds: [] } };
    const displayed = displayEvent(envelope);
    assert.equal(displayed.t, "user");
    if (displayed.t === "user") {
      assert.deepEqual(displayed.chips.map(c => c.ref.libraryID), [99, 11]);
      assert.equal(displayed.chips[0]?.ref.pageIndex, 8);
      assert.equal(displayed.chips[0]?.ref.pageLabel, "iv");
      assert.equal(displayed.chips[0]?.text, chip.text);
    }
  } finally { globals.Zotero = before; }
});
