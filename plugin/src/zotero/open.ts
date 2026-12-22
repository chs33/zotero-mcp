// Jumping to things in Zotero: the zotero:// links the agent writes, and refs from chips.
import type { OpenTarget, ZoteroRef } from "../types.ts";
import { scopeLibraryID } from "./scope.ts";
import { positionFromParams } from "../citation.ts";
import { resolveQuote } from "./passages.ts";
import { t } from "../i18n.ts";

type Target = ZoteroRef & { page?: string; quote?: string };

/** Zotero's generic open and legacy open-pdf links; quote/position also work inside the panel. */
export function parseZoteroURI(uri: string): Target | null {
  const m = /^zotero:\/\/(open-pdf|open|select)\/(library|groups\/(\d+))\/(items|collections)\/([A-Z0-9]{8})(?:\?(.*))?$/.exec(uri.trim());
  if (!m) return null;
  const [, verb, , groupID, kind, key, query] = m;
  const libraryID = groupID ? Zotero.Groups.getLibraryIDFromGroupID(Number(groupID)) : Zotero.Libraries.userLibraryID;
  if (!libraryID) return null;
  const params = new URLSearchParams(query ?? "");
  const page = params.get("page") ?? undefined;
  const annotationKey = params.get("annotation") ?? undefined;
  const quote = params.get("quote")?.trim(); // only ever text to search for
  if (kind === "collections") return { libraryID, collectionKey: key! };
  const ref: Target = { libraryID, ...(verb !== "select" ? { attachmentKey: key! } : { itemKey: key! }) };
  if (page) ref.page = page;
  if (annotationKey) ref.annotationKey = annotationKey;
  else if (quote && quote.length <= 1500 && verb !== "select") ref.quote = quote;
  const position = positionFromParams(params);
  if (position && verb !== "select") ref.position = position;
  return ref;
}
export function uriFor(ref: ZoteroRef): string {
  const lib = ref.libraryID === Zotero.Libraries.userLibraryID ? "library" : `groups/${Zotero.Libraries.get(ref.libraryID).groupID}`;
  if (ref.collectionKey) return `zotero://select/${lib}/collections/${ref.collectionKey}`;
  if (ref.attachmentKey) {
    const q = new URLSearchParams();
    const page = ref.pageIndex != null ? String(ref.pageIndex + 1) : ref.pageLabel;
    if (page) q.set("page", page);
    if (ref.annotationKey) q.set("annotation", ref.annotationKey);
    if (ref.position && !ref.annotationKey) {
      q.set("position", JSON.stringify(ref.position));
      if ("type" in ref.position && ref.position.type === "FragmentSelector") q.set("cfi", ref.position.value);
      if ("type" in ref.position && ref.position.type === "CssSelector") q.set("sel", ref.position.value);
    }
    const att = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.attachmentKey);
    const verb = att?.attachmentContentType && att.attachmentContentType !== "application/pdf" ? "open" : "open-pdf";
    return `zotero://${verb}/${lib}/items/${ref.attachmentKey}${q.size ? "?" + q : ""}`;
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
    const att = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.attachmentKey);
    if (!att) throw new Error(t("open.noAttachment"));
    // Numeric citations are physical, 1-based pages: both PDF and Reading Mode
    // support pageIndex. pageNumber resolves labels first, so using it for a
    // number can jump to the wrong physical page in a PDF with printed labels.
    // Non-numeric labels use pageNumber, which Reading Mode supports (#940).
    const location: Record<string, unknown> | undefined = ref.annotationKey ? { annotationID: ref.annotationKey }
      : ref.position ? { position: ref.position }
      : ref.page ? (/^\d+$/.test(ref.page) ? { pageIndex: Number(ref.page) - 1 } : { pageNumber: ref.page }) : undefined;
    if (!ref.quote || ref.position || ref.annotationKey) { await Zotero.Reader.open(att.id, location); return; }
    // A quote: an open reader just focuses (no page jump first), then flashes the words; never fails.
    const loaded = () => Zotero.Reader._readers.find((r: any) => r.itemID === att.id && !r._isTabClosed);
    const wasOpen = !!loaded();
    let reader = await Zotero.Reader.open(att.id, wasOpen ? undefined : location);
    for (let i = 0; !reader && i < 50; i++) { await Zotero.Promise.delay(100); reader = loaded(); } // a restored tab loads itself
    if (!reader) return;
    const position = await resolveQuote(reader, att.attachmentContentType === "application/pdf", ref.page, ref.quote).catch((e) => { Zotero.logError(e); return null; });
    if (position) await reader.navigate({ position });
    else if (wasOpen && location) await reader.navigate(location);
    return;
  }
  const item = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.itemKey!);
  if (!item) throw new Error(t("open.noItem"));
  win.Zotero_Tabs.select("zotero-pane");
  await win.ZoteroPane.selectItem(item.id);
}
