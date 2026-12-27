// Resolve quotes in the reader's own text, then let Zotero serialize/navigate native positions.
import { readerPosition, type ReaderPosition } from "../citation.ts";
import { pdfMatch, fold, rangeRects } from "./quote.ts";

/** A full quote only: a repeated passage must not silently pick the first occurrence. */
export function uniqueTextRange(root: Element, quote: string): Range | "ambiguous" | null {
  const needle = fold(quote);
  if (!needle) return null;
  const doc = root.ownerDocument!;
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

export async function resolveQuote(reader: any, pdf: boolean, page: string | undefined, quote: string, hint?: ReaderPosition): Promise<ReaderPosition | null> {
  const view = await nativeView(reader, pdf);
  if (!view) return null;
  if (pdf) {
    const index = Number(page) - 1;
    if (!Number.isSafeInteger(index) || index < 0) return null;
    const count = view._iframeWindow?.PDFViewerApplication?.pdfDocument?.numPages ?? index + 1;
    if (index >= count) return null;
    let neighbor: ReaderPosition | null = null;
    for (const i of [index, index - 1, index + 1]) {
      if (i < 0 || i >= count) continue;
      await view._ensureBasicPageData(i);
      const chars = Array.from<any>(view._pdfPages[i]?.chars ?? []);
      const hit = pdfMatch(chars, quote);
      if (hit === "ambiguous" || (hit && neighbor)) return null;
      if (!hit) continue;
      neighbor = { pageIndex: i, rects: rangeRects(chars, hit[0], hit[1]) };
      if (i === index) return neighbor;
    }
    return neighbor;
  }

  const roots = Array.from<Element>(view._getRoots(true)).filter(Boolean);
  const search = (elements: Element[]) => {
    let found: Range | null = null;
    for (const root of elements) {
      const range = uniqueTextRange(root, quote);
      if (range === "ambiguous" || (range && found)) return "ambiguous";
      if (range) found = range;
    }
    return found;
  };
  // Native hints can go stale. Never jump to a broad element without checking its words.
  if (hint && "type" in hint) {
    try {
      if (hint.type === "FragmentSelector") {
        const range = view.getRange(hint.value);
        if (range && fold(range.toString()) === fold(quote)) return hint;
      } else if (hint.type === "CssSelector") {
        const elements = roots.flatMap(root => Array.from(root.querySelectorAll(hint.value)) as Element[]);
        const scoped = search(elements);
        if (scoped === "ambiguous") return null;
        if (scoped) return readerPosition(view.toSelector(scoped));
      }
    } catch { /* Invalid or stale hint. Search the whole document below. */ }
  }
  const found = search(roots);
  return found && found !== "ambiguous" ? readerPosition(view.toSelector(found)) : null;
}
