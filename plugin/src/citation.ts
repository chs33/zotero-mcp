// Portable reader positions. Shared by the chat, Zotero host, and note serializer.
export const EPUB_CFI = "http://www.idpf.org/epub/linking/cfi/epub-cfi.html";
export type TextPosition = { type: "TextPositionSelector"; start: number; end: number };
export type ReaderPosition =
  | { pageIndex: number; rects?: number[][] }
  | { type: "FragmentSelector"; conformsTo: typeof EPUB_CFI; value: string }
  | { type: "CssSelector"; value: string; refinedBy?: TextPosition }
  | TextPosition;

const integer = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const short = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 8192 && !/[\u0000-\u001f]/.test(s);

/** Copy only supported fields; never pass arbitrary agent JSON into the reader. */
export function readerPosition(value: unknown): ReaderPosition | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Record<string, unknown>;
  if (p.type === "FragmentSelector" && p.conformsTo === EPUB_CFI && short(p.value) && /^epubcfi\(.+\)$/.test(p.value)) {
    return { type: p.type, conformsTo: EPUB_CFI, value: p.value };
  }
  if (p.type === "TextPositionSelector" && integer(p.start) && integer(p.end) && p.end > p.start) {
    return { type: p.type, start: p.start, end: p.end };
  }
  if (p.type === "CssSelector" && short(p.value)) {
    if (p.refinedBy !== undefined && (!p.refinedBy || typeof p.refinedBy !== "object" || (p.refinedBy as Record<string, unknown>).type !== "TextPositionSelector")) return null;
    const refinement = p.refinedBy === undefined ? undefined : readerPosition(p.refinedBy);
    if (refinement !== undefined && (!refinement || !("type" in refinement) || refinement.type !== "TextPositionSelector")) return null;
    return { type: p.type, value: p.value, ...(refinement ? { refinedBy: refinement as TextPosition } : {}) };
  }
  if (p.type === undefined && integer(p.pageIndex)) {
    if (p.rects === undefined) return { pageIndex: p.pageIndex };
    if (!Array.isArray(p.rects) || !p.rects.length || p.rects.length > 1000) return null;
    const rects: number[][] = [];
    for (const r of p.rects) {
      if (!Array.isArray(r) || r.length !== 4 || !r.every(n => typeof n === "number" && Number.isFinite(n))) return null;
      if (r[0] > r[2] || r[1] > r[3]) return null;
      rects.push(Array.from(r));
    }
    return { pageIndex: p.pageIndex, rects };
  }
  return null;
}

export function positionFromParams(params: URLSearchParams): ReaderPosition | null {
  const raw = params.get("position");
  if (raw !== null) {
    if (raw.length > 64000) return null;
    try { return readerPosition(JSON.parse(raw)); } catch { return null; }
  }
  const cfi = params.get("cfi"), sel = params.get("sel");
  return cfi ? readerPosition({ type: "FragmentSelector", conformsTo: EPUB_CFI, value: cfi })
    : sel ? readerPosition({ type: "CssSelector", value: sel }) : null;
}

export interface NoteCitation {
  attachmentURI: string;
  position: ReaderPosition;
  annotationKey?: string;
  pageLabel?: string;
}
