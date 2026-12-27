// Jumping to things in Zotero: the zotero:// links the agent writes, and refs from chips.
import type { OpenTarget, ZoteroRef } from "../types.ts";
import { scopeLibraryID } from "./scope.ts";
import { formatOf, parsePassage, passageURL } from "./links.ts";
import { openPassage } from "./navigation.ts";
import { t } from "../i18n.ts";

type Target = ZoteroRef & { page?: string; quote?: string };

/** Zotero's generic open and legacy open-pdf links; quotes also work inside the panel. */
export function parseZoteroURI(uri: string): Target | null {
  const link = parsePassage(uri.trim());
  const select = link ? null : /^zotero:\/\/select\/(library|groups\/[1-9]\d*)\/(items|collections)\/([A-Z0-9]{8})$/.exec(uri.trim());
  const scope = link?.scope ?? select?.[1];
  if (!scope) return null;
  const libraryID = scope === "library" ? Zotero.Libraries.userLibraryID : Zotero.Groups.getLibraryIDFromGroupID(Number(scope.slice(7)));
  if (!libraryID) return null;
  if (!link) return select![2] === "collections" ? { libraryID, collectionKey: select![3]! } : { libraryID, itemKey: select![3]! };
  const { page, annotationKey, quote, position } = link;
  return { libraryID, attachmentKey: link.key, ...(page ? { page: String(page) } : {}),
    ...(annotationKey ? { annotationKey } : {}), ...(quote ? { quote } : {}), ...(position ? { position } : {}) };
}
export function uriFor(ref: ZoteroRef, quote?: string): string {
  const lib = ref.libraryID === Zotero.Libraries.userLibraryID ? "library" : `groups/${Zotero.Libraries.get(ref.libraryID).groupID}`;
  if (ref.collectionKey) return `zotero://select/${lib}/collections/${ref.collectionKey}`;
  if (ref.attachmentKey) {
    const att = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.attachmentKey);
    return passageURL(formatOf(att) ?? "pdf", {
      scope: lib, key: ref.attachmentKey, page: ref.pageIndex != null ? ref.pageIndex + 1 : undefined,
      annotationKey: ref.annotationKey, quote, position: ref.position,
    });
  }
  return `zotero://select/${lib}/items/${ref.itemKey}`;
}

export async function openTarget(win: any, target: OpenTarget): Promise<void> {
  // The panel never navigates itself: every link, web ones included, arrives here.
  if (typeof target === "string" && /^https?:\/\//i.test(target)) {
    Zotero.launchURL(target);
    return;
  }
  if (typeof target !== "string" && "kind" in target) {
    const libraryID = scopeLibraryID(target.library);
    if (libraryID === undefined) throw new Error(t("scope.unavailable"));
    target = { libraryID, itemKey: target.itemKey };
  }
  const uri = typeof target === "string" ? target : uriFor(target);
  const ref = parseZoteroURI(uri);
  if (!ref) throw new Error(t("open.notLink", { uri }));

  if (ref.collectionKey) {
    const col = Zotero.Collections.getByLibraryAndKey(ref.libraryID, ref.collectionKey);
    if (!col) throw new Error(t("open.noCollection"));
    win.Zotero_Tabs.select("zotero-pane");
    await win.ZoteroPane.collectionsView.selectCollection(col.id);
    return;
  }
  if (ref.attachmentKey) {
    const service = Zotero.MyUtil?.api?.passages;
    const status = service?.open ? await service.open(uri, win) : await openPassage(Zotero, win, uri);
    if (status === "unavailable" || status === "unhandled") throw new Error(t("open.noAttachment"));
    return;
  }
  const item = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.itemKey!);
  if (!item) throw new Error(t("open.noItem"));
  win.Zotero_Tabs.select("zotero-pane");
  await win.ZoteroPane.selectItem(item.id);
}
