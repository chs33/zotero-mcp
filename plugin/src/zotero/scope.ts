import type { ChatScope, LibraryIdentity } from "../types.ts";
import type { ContextTracker } from "./context.ts";
import { stripBidi } from "./context.ts";
import { t } from "../i18n.ts";

export function libraryIdentity(libraryID: number): LibraryIdentity {
  if (libraryID === Zotero.Libraries.userLibraryID) {
    const id = Zotero.Users.getCurrentUserID();
    return id ? { kind: "user", id: String(id) } : { kind: "local", id: String(libraryID) };
  }
  const group = Zotero.Libraries.get(libraryID)?.groupID;
  return group ? { kind: "group", id: String(group) } : { kind: "local", id: String(libraryID) };
}

/** Never resolve another account's personal library to this computer's personal library. */
export function scopeLibraryID(library?: LibraryIdentity): number | undefined {
  if (!library) return Zotero.Libraries.userLibraryID;
  if (library.kind === "user") return String(Zotero.Users.getCurrentUserID()) === library.id ? Zotero.Libraries.userLibraryID : undefined;
  if (library.kind === "group") return Zotero.Groups.getLibraryIDFromGroupID(Number(library.id)) || undefined;
  const id = Number(library.id);
  return Zotero.Libraries.get(id) ? id : undefined;
}

export function currentScope(win: any, context: ContextTracker, kind?: ChatScope["kind"]): ChatScope {
  const reader = context.activeReader(win);
  const selected = win.ZoteroPane?.getSelectedItems?.() ?? [];
  const active = reader?._item ?? Zotero.ScholarSketch?.api?.markdown?.activePassage?.(win)?.item;
  const picked = active ?? (selected.length === 1 ? selected[0] : null);
  const parent = picked?.parentItem ?? picked;
  const pane = win.ZoteroPane;
  const libraryID = picked?.libraryID ?? pane?.getSelectedLibraryIDs?.()?.[0] ?? pane?.getSelectedLibraryID?.() ?? Zotero.Libraries.userLibraryID;
  const library = libraryIdentity(libraryID);
  if ((kind === "paper" || (!kind && active)) && parent && (parent.isRegularItem?.() || parent.isAttachment?.())) {
    return { kind: "paper", library, itemKey: parent.key,
      ...(picked?.isAttachment?.() ? { attachmentKey: picked.key } : {}),
      label: stripBidi(parent.getDisplayTitle() || t("chip.untitled")) };
  }
  return { kind: "library", library, label: Zotero.Libraries.get(libraryID)?.name || t("scope.library") };
}
