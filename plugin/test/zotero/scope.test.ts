import assert from "node:assert/strict";
import { test } from "node:test";
import { libraryIdentity, scopeLibraryID, currentScope } from "../../src/zotero/scope.ts";
import { scopedTarget } from "../../src/zotero/note.ts";
import type { ContextTracker } from "../../src/zotero/context.ts";
import type { ChatScope } from "../../src/types.ts";

const parent = { key: "PAPER001", id: 10, libraryID: 1, deleted: false, isRegularItem: () => true, getDisplayTitle: () => "Paper A" };
let signedIn: number | null = 42;
(globalThis as Record<string, unknown>).Zotero = {
  Users: { getCurrentUserID: () => signedIn },
  Libraries: { userLibraryID: 1, get: (id: number) => id === 1 ? { name: "My Library" } : id === 8 ? { name: "Group", groupID: 200 } : null },
  Groups: { getLibraryIDFromGroupID: (id: number) => id === 200 ? 8 : undefined },
  Items: { getByLibraryAndKey: (library: number, key: string) => library === 1 && key === parent.key ? parent : undefined },
};
const paper: ChatScope = { kind: "paper", library: { kind: "user", id: "42" }, itemKey: parent.key, label: "Paper A" };

test("scope resolves stable identities on the current computer and supports unsynced local libraries", () => {
  assert.deepEqual(libraryIdentity(1), { kind: "user", id: "42" });
  assert.deepEqual(libraryIdentity(8), { kind: "group", id: "200" });
  assert.equal(scopeLibraryID({ kind: "group", id: "200" }), 8);
  assert.equal(scopeLibraryID({ kind: "user", id: "99" }), undefined);
  signedIn = null;
  try {
    assert.deepEqual(libraryIdentity(1), { kind: "local", id: "1" });
    assert.equal(scopeLibraryID({ kind: "local", id: "1" }), 1);
  } finally { signedIn = 42; }
});

test("reader defaults to paper; library selection requires an explicit Paper chat action", () => {
  const win = { ZoteroPane: { getSelectedItems: () => [parent], getSelectedLibraryIDs: () => [1] } };
  const noReader = { activeReader: () => null } as unknown as ContextTracker;
  assert.equal(currentScope(win, noReader).kind, "library");
  assert.equal(currentScope(win, noReader, "paper").kind, "paper");
  const reader = { activeReader: () => ({ _item: { key: "ATT00001", libraryID: 1, parentItem: parent, isAttachment: () => true } }) } as unknown as ContextTracker;
  assert.deepEqual(currentScope(win, reader), { ...paper, attachmentKey: "ATT00001" });
  assert.equal(currentScope(win, reader, "library").kind, "library");
});

test("notes target the saved paper, library notes are standalone, missing papers fail rather than fall back", () => {
  assert.equal(scopedTarget(paper).parent, parent);
  assert.equal(scopedTarget({ kind: "library", library: paper.library }).parent, null);
  assert.throws(() => scopedTarget({ ...paper, itemKey: "MISSING1" }), /unavailable/);
  assert.throws(() => scopedTarget({ ...paper, library: { kind: "user", id: "99" } }), /unavailable/);
  parent.deleted = true;
  try { assert.throws(() => scopedTarget(paper), /unavailable/); }
  finally { parent.deleted = false; }
});
