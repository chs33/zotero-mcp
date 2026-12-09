// Resolve quotes in the reader's own text, then let Zotero serialize/navigate native positions.
import { readerPosition, type ReaderPosition } from "../citation.ts";
import { findQuote, fold, rangeRects } from "./quote.ts";

/** A full quote only: a repeated passage must not silently pick the first occurrence. */
export function uniqueTextRange(root: Element, quote: string): Range | "ambiguous" | null {
  const needle = fold(quote);
  if (needle.length < 16) return null;
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4); // SHOW_TEXT (also works across Gecko compartments)
  const nodes: { node: Text; text: string; start: number }[] = [];
  let total = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('script, style, noscript, head, replaced-head, [hidden], [aria-hidden="true"], #annotation-overlay')) continue;
    const text = fold(node.nodeValue ?? "");
    if (!text) continue;
    nodes.push({ node: node as Text, text, start: total });
    total += text.length;
  }
  const text = nodes.map(n => n.text).join("");
  const start = text.indexOf(needle);
  if (start < 0) return null;
  if (text.indexOf(needle, start + 1) >= 0) return "ambiguous";
  const end = start + needle.length - 1;
  const first = nodes.find(n => n.start + n.text.length > start)!;
  const last = nodes.find(n => n.start + n.text.length > end)!;
  // Folded offsets are not DOM offsets: ligatures, combining marks and astral characters differ.
  const offset = (node: Text, wanted: number, after: boolean) => {
    let folded = 0, raw = 0;
    for (const ch of node.data) {
      const size = fold(ch).length;
      if (folded + size > wanted) return raw + (after ? ch.length : 0);
      folded += size; raw += ch.length;
    }
    return raw;
  };
  const range = doc.createRange();
  range.setStart(first.node, offset(first.node, start - first.start, false));
  range.setEnd(last.node, offset(last.node, end - last.start, true));
  return range;
}

/** Reader initialization, with a native view even when Reading Mode was the last active view. */
export async function nativeView(reader: any, pdf: boolean): Promise<any> {
  await reader._initPromise;
  const internal = reader._internalReader;
  for (const view of [internal?._primaryView, internal?._lastView]) {
    if (!view) continue;
    await view.initializedPromise;
    if (pdf ? view._pdfPages && typeof view._ensureBasicPageData === "function" : typeof view.toSelector === "function" && typeof view._getRoots === "function") return view;
  }
  return null;
}

export async function resolveQuote(reader: any, pdf: boolean, page: string | undefined, quote: string): Promise<ReaderPosition | null> {
  const view = await nativeView(reader, pdf);
  if (!view) return null;
  if (pdf) {
    // Citation page= is a physical 1-based page, matching zotero-cli read and Zotero's protocol handler.
    let index = /^\d+$/.test(page ?? "") ? Number(page) - 1 : 0;
    if (page && !/^\d+$/.test(page)) {
      await view._pageLabelsPromise;
      index = Array.from(view._pageLabels ?? []).indexOf(page);
    }
    index = Math.max(0, index);
    const count = view._iframeWindow?.PDFViewerApplication?.pdfDocument?.numPages ?? index + 1;
    for (const i of [index, index - 1, index + 1]) {
      if (i < 0 || i >= count) continue;
      await view._ensureBasicPageData(i);
      const chars = Array.from<any>(view._pdfPages[i]?.chars ?? []);
      const hit = findQuote(chars, quote);
      if (hit) return { pageIndex: i, rects: rangeRects(chars, hit[0], hit[1]) };
    }
    return null;
  }
  let found: Range | null = null;
  // EPUB roots include detached chapters, not just the chapter visible on screen.
  for (const root of Array.from<Element>(view._getRoots(true))) {
    if (!root) continue;
    const range = uniqueTextRange(root, quote);
    if (range === "ambiguous" || (range && found)) return null;
    if (range) found = range;
  }
  return found ? readerPosition(view.toSelector(found)) : null;
}
