import { formatOf, matchesFormat, parsePassage } from "./links.ts";
import { resolveQuote } from "./passages.ts";

export type Jump = "matched" | "opened" | "unavailable" | "unhandled";
let latest = 0;

/** No protocol redirects here. A handled link must only ever open the source once. */
export async function openPassage(z: any, win: any, href: string): Promise<Jump> {
  const link = parsePassage(href);
  if (!link) return "unhandled";
  const ticket = ++latest;
  const libraryID = link.scope === "library" ? z.Libraries.userLibraryID
    : z.Groups.getLibraryIDFromGroupID(Number(link.scope.slice(7)));
  const item = libraryID && z.Items.getByLibraryAndKey(libraryID, link.key);
  if (!item || item.deleted || item.parentItem?.deleted || item.isAttachment?.() === false) return "unavailable";
  const format = formatOf(item);
  if (!format || !matchesFormat(link, format)) return "unavailable";
  const { annotationKey, page, quote, position: hint } = link;
  if (annotationKey) {
    const ann = z.Items.getByLibraryAndKey(libraryID, annotationKey);
    if (!ann?.isAnnotation?.() || ann.deleted || ann.parentID !== item.id) return "unavailable";
    await z.Reader.open(item.id, { annotationID: annotationKey });
    return "matched";
  }
  if (format === "md") {
    const api = z.ScholarSketch?.api?.markdown;
    if (quote && api?.openPassage) return api.openPassage(item, quote, win, () => latest === ticket);
    await win.ZoteroPane.viewAttachment(item.id);
    return "opened";
  }
  const location = page ? { pageIndex: page - 1 } : !quote && hint ? { position: hint } : undefined;
  if (!quote || (format === "pdf" && !page)) {
    await z.Reader.open(item.id, location);
    return "opened";
  }
  const loaded = () => z.Reader._readers.find((r: any) => r.itemID === item.id && !r._isTabClosed);
  const wasOpen = !!loaded();
  let reader = await z.Reader.open(item.id, wasOpen ? undefined : location);
  for (let i = 0; !reader && i < 50 && ticket === latest; i++) {
    await z.Promise.delay(100);
    reader = loaded();
  }
  if (!reader || ticket !== latest) return "opened";
  const position = await resolveQuote(reader, format === "pdf", page?.toString(), quote, hint)
    .catch(e => { z.logError(e); return null; });
  if (ticket !== latest || reader._isTabClosed) return "opened";
  if (position) {
    await reader.navigate({ position });
    return "matched";
  }
  if (wasOpen && location) await reader.navigate(location);
  return "opened";
}
