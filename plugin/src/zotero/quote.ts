// Finding a quoted passage in a PDF page's text, and the rects that flash over it in the reader.
// PURE (runs under node --test): open.ts feeds it the reader's own per-character page data.

/** One character of the reader's page data (`view._pdfPages[i].chars`): the fields used here. */
export interface PdfChar {
  c: string;
  rect: ArrayLike<number>;
  inlineRect?: ArrayLike<number>;
  rotation?: number;
  lineBreakAfter?: boolean;
  ignorable?: boolean;
}

/** Match whole passages. Keep punctuation (especially mathematical signs) significant. */
export const fold = (s: string): string => s.normalize("NFKD").toLowerCase()
  .replace(/[\s\u00ad]+/gu, "").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

export function pdfMatch(chars: ArrayLike<PdfChar>, quote: string): [number, number] | "ambiguous" | null {
  const needle = fold(quote);
  if (!needle) return null;
  let text = "";
  const at: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (ch.ignorable || (ch.lineBreakAfter && ch.c === "-" && /\p{L}$/u.test(text) && /^\p{L}/u.test(chars[i + 1]?.c || ""))) continue;
    const f = fold(ch.c ?? "");
    text += f;
    for (let k = 0; k < f.length; k++) at.push(i);
  }
  const pos = text.indexOf(needle);
  if (pos < 0) return null;
  if (text.indexOf(needle, pos + 1) >= 0) return "ambiguous";
  return [at[pos]!, at[pos + needle.length - 1]!];
}

export function findQuote(chars: ArrayLike<PdfChar>, quote: string): [number, number] | null {
  const result = pdfMatch(chars, quote);
  return result === "ambiguous" ? null : result;
}

const norm = (r: ArrayLike<number>): number[] =>
  [Math.min(r[0]!, r[2]!), Math.min(r[1]!, r[3]!), Math.max(r[0]!, r[2]!), Math.max(r[1]!, r[3]!)];

/** One rect per line from char `start` to `end`, built the way the reader builds a highlight annotation's
 *  rects from a selection (its getRangeRects): the line's box across, the run's first to last char along. */
export function rangeRects(chars: ArrayLike<PdfChar>, start: number, end: number): number[][] {
  const rects: number[][] = [];
  let from = start;
  for (let i = start; i <= end; i++) {
    const ch = chars[i]!;
    if (!ch.lineBreakAfter && i !== end) continue;
    const first = chars[from]!;
    const a = norm(first.rect), b = norm(ch.rect), line = norm(first.inlineRect ?? first.rect);
    const vertical = first.rotation === 90 || first.rotation === 270;
    rects.push(vertical ? [line[0]!, a[1]!, line[2]!, b[3]!] : [a[0]!, line[1]!, b[2]!, line[3]!]);
    from = i + 1;
  }
  return rects;
}
