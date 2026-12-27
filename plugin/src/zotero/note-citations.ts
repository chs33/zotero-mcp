import { readerPosition, type NoteCitation } from "../citation.ts";
import { mdToTree, walk } from "../ui/markdown.ts";
import { parseZoteroURI } from "./open.ts";
import { formatOf, matchesFormat, parsePassage } from "./links.ts";
import { resolveQuote } from "./passages.ts";

/** Resolve once per distinct citation. Newly opened readers are temporary, with no navigation or annotations. */
export async function noteCitations(win: any, markdown: string): Promise<Map<string, NoteCitation>> {
  const result = new Map<string, NoteCitation>();
  const hrefs = new Set([...walk(mdToTree(markdown))].filter(n => n.tag === "cite").map(n => n.attrs?.href ?? ""));
  const opened: any[] = [];
  const readers = new Map<number, any>();
  try {
    for (const href of hrefs) {
      try {
        const ref = parseZoteroURI(href);
        if (!ref?.attachmentKey) continue;
        const att = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.attachmentKey);
        const format = formatOf(att);
        if (!format || format === "md" || att.deleted || att.parentItem?.deleted || !matchesFormat(parsePassage(href)!, format)) continue;
        let position = ref.quote ? null : ref.position ?? null;
        let annotationKey: string | undefined;
        let pageLabel = ref.page;
        if (ref.annotationKey) {
          const ann = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.annotationKey);
          if (!ann?.isAnnotation?.() || ann.deleted || ann.parentID !== att.id) continue;
          position = readerPosition(JSON.parse(ann.annotationPosition));
          annotationKey = ann.key;
          pageLabel = ann.annotationPageLabel;
        }
        else if (!position && ref.quote) {
          let reader = readers.get(att.id) ?? Zotero.Reader._readers.find((r: any) => r.itemID === att.id && !r._isTabClosed);
          if (!reader) {
            const hadTab = win.Zotero_Tabs.getTabIDByItemID(att.id);
            const selected = win.Zotero_Tabs.selectedID;
            reader = await Zotero.Reader.open(att.id, undefined, { openInBackground: true });
            for (let i = 0; !reader && i < 50; i++) {
              await Zotero.Promise.delay(100);
              reader = Zotero.Reader._readers.find((r: any) => r.itemID === att.id && !r._isTabClosed);
            }
            if (reader && !hadTab) opened.push(reader);
            // Restoring an unloaded tab can select it despite openInBackground. Undo only that focus change.
            if (reader && selected && win.Zotero_Tabs.selectedID === reader.tabID && selected !== reader.tabID) win.Zotero_Tabs.select(selected);
          }
          if (!reader) continue;
          readers.set(att.id, reader);
          position = await resolveQuote(reader, att.attachmentContentType === "application/pdf", ref.page, ref.quote, ref.position);
        }
        else if (!position && att.attachmentContentType === "application/pdf" && /^\d+$/.test(ref.page ?? "") && Number(ref.page) > 0) {
          position = { pageIndex: Number(ref.page) - 1 };
        }
        if (!position) continue; // Keep the original link when the passage is unavailable or ambiguous.
        const pdf = att.attachmentContentType === "application/pdf";
        const epub = att.attachmentContentType === "application/epub+zip";
        if (pdf !== ("pageIndex" in position)) continue;
        if (!pdf && epub !== ("type" in position && position.type === "FragmentSelector")) continue;
        result.set(href, {
          attachmentURI: Zotero.URI.getItemURI(att), position,
          ...(annotationKey ? { annotationKey } : {}), ...(pageLabel ? { pageLabel } : {}),
        });
      } catch (e) { Zotero.logError(e); } // One missing attachment never loses the answer.
    }
  } finally {
    // If the user selected a temporary reader while we worked, leave it open and preserve their focus.
    for (const reader of opened) if (reader.tabID && !reader._isTabClosed && win.Zotero_Tabs.selectedID !== reader.tabID) win.Zotero_Tabs.close(reader.tabID);
  }
  return result;
}
