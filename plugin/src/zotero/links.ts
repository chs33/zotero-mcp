import { positionFromParams, type ReaderPosition } from "../citation.ts";

export type Format = "pdf" | "html" | "epub" | "md";
export type PassageLink = {
  scope: string;
  key: string;
  page?: number;
  annotationKey?: string;
  quote?: string;
  position?: ReaderPosition; // Native cfi or sel only, never JSON from a URL.
};

export function formatOf(item: any): Format | undefined {
  switch (item?.attachmentContentType) {
    case "application/pdf": return "pdf";
    case "application/epub+zip": return "epub";
    case "text/html": case "application/xhtml+xml": return "html";
    case "text/markdown": case "text/x-markdown": return "md";
    default: return /\.(?:md|markdown)$/i.test(item?.attachmentFilename || "") ? "md" : undefined;
  }
}

const keyPattern = /^[A-Z0-9]{8}$/;
const validQuote = (value: string) => value.trim().length > 0 && [...value].length <= 1500 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const validPage = (n: number) => Number.isSafeInteger(n) && n > 0;

// Kept independent of Zotero so the preview worker and the host validate identical input.
export function parsePassage(href: string): PassageLink | null {
  if (typeof href !== "string" || href.length > 131072) return null;
  const match = /^zotero:\/\/(?:open-pdf|open)\/(library|groups\/([1-9]\d*))\/items\/([A-Z0-9]{8})(?:\?([^#\s]+))?$/.exec(href);
  if (!match || (match[2] && !validPage(Number(match[2])))) return null;
  const link: PassageLink = { scope: match[1]!, key: match[3]! };
  if (!match[4]) return link;
  const params = new Map<string, string>();
  try {
    for (const pair of match[4].split("&")) {
      const field = /^(page|annotation|quote|cfi|sel)=(.+)$/.exec(pair);
      if (!field || params.has(field[1]!)) return null;
      params.set(field[1]!, decodeURIComponent(field[2]!.replace(/\+/g, " ")));
    }
  } catch { return null; }
  const page = params.get("page"), annotation = params.get("annotation"), quote = params.get("quote");
  const cfi = params.has("cfi"), sel = params.has("sel");
  if ((cfi && sel) || ((cfi || sel) && (page || annotation)) || (annotation && quote)) return null;
  if (page) {
    if (!/^[1-9]\d*$/.test(page) || !validPage(Number(page))) return null;
    link.page = Number(page);
  }
  if (annotation) {
    if (!keyPattern.test(annotation)) return null;
    link.annotationKey = annotation;
  }
  if (quote) {
    if (!validQuote(quote)) return null;
    link.quote = quote.trim();
  }
  if (cfi || sel) {
    const position = positionFromParams(params);
    if (!position) return null;
    link.position = position;
  }
  return link;
}

export function matchesFormat(link: PassageLink, format: Format): boolean {
  if (link.page && format !== "pdf") return false;
  if (link.annotationKey && format === "md") return false;
  if (link.position && "type" in link.position)
    return link.position.type === "FragmentSelector" ? format === "epub" : format === "html";
  return true;
}

const escapeValue = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export function passageURL(format: Format, link: PassageLink): string {
  const { scope, key, page, annotationKey, quote, position } = link;
  if (!/^(library|groups\/[1-9]\d*)$/.test(scope) || !keyPattern.test(key)) throw new Error("Invalid attachment reference");
  const fields: string[] = [];
  const physical = format === "pdf" && page && validPage(page);
  if (physical) fields.push("page=" + page);
  if (annotationKey) {
    if (format === "md" || !keyPattern.test(annotationKey)) throw new Error("Invalid annotation");
    fields.push("annotation=" + annotationKey);
  } else {
    if (position && "type" in position) {
      if (format === "epub" && position.type === "FragmentSelector") fields.push("cfi=" + escapeValue(position.value));
      if (format === "html" && position.type === "CssSelector") fields.push("sel=" + escapeValue(position.value));
    }
    if (quote && validQuote(quote) && (format !== "pdf" || physical)) fields.push("quote=" + escapeValue(quote.trim()));
  }
  return "zotero://" + (format === "md" ? "open" : "open-pdf") + "/" + scope + "/items/" + key + (fields.length ? "?" + fields.join("&") : "");
}
