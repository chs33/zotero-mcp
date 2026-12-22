import type { ChatScope } from "./types.ts";

/** Truncate for a one-line label; the full text belongs in a tooltip. */
export function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

/** Bound outside titles and strip control, zero-width and bidi-override characters. */
export function cleanTitle(s: string, n = 120): string {
  return clip(s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g, " "), n);
}

// Some bridges name a chat from just the beginning of the first prompt. Give them
// the question before the long setup instructions. The full request still goes last.
export function openingTopic(question: string, scope?: ChatScope): string {
  const request = cleanTitle(question, 180);
  const paper = scope?.kind === "paper" ? cleanTitle(scope.label) : undefined;
  return JSON.stringify({ request, paper }).replaceAll("<", "\\u003c");
}

// A summary of the panel's role is not a topic. Keep titles containing any
// specific term, including titles about using Zotero itself.
const roleWords = new Set("a an the my your in for with on and of using zotero library paper papers research assistant assistance help support side panel chat agent conversation session".split(" "));
export function genericAgentTitle(title: string): boolean {
  const name = cleanTitle(title);
  if (!name || /^Conversation topic: \{"request":/i.test(name) || /<\/?zotero-(?:panel-brief|chat-scope|context)\b/i.test(name)) return true;
  const words: string[] = name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.includes("zotero") && words.every(word => roleWords.has(word));
}
