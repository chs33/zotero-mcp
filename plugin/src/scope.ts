// Shared conversation semantics. No UI, Zotero or agent-runtime dependencies.
import type { ChatScope, ContextChip, LibraryIdentity } from "./types.ts";

/** All pre-scope conversations are library chats, regardless of their old attachments. */
export const scopeOf = (scope?: ChatScope): ChatScope => scope ?? { kind: "library" };
const libraryKey = (library?: LibraryIdentity) => library ? `${library.kind}:${library.id}` : "";
export function sameScope(a: ChatScope, b: ChatScope): boolean {
  return a.kind === b.kind && libraryKey(a.library) === libraryKey(b.library)
    && (a.kind !== "paper" || (b.kind === "paper" && a.itemKey === b.itemKey));
}

/** Keep the paper anchor even when the reader moves away; live selections must belong to it. */
export function paperContext(scope: ChatScope, libraryID: number | undefined, current: ContextChip[]): ContextChip[] {
  if (scope.kind !== "paper" || libraryID === undefined) return [];
  const matching = current.filter(c => c.ref.libraryID === libraryID && c.ref.itemKey === scope.itemKey);
  if (matching.some(c => c.kind === "reader" || c.kind === "item")) return matching;
  return [{ id: scope.attachmentKey ? `reader:${scope.attachmentKey}` : `item:${scope.itemKey}`, kind: scope.attachmentKey ? "reader" : "item",
    label: scope.label, auto: true, pinned: true,
    ref: { libraryID, itemKey: scope.itemKey, ...(scope.attachmentKey ? { attachmentKey: scope.attachmentKey } : {}) } }, ...matching];
}

/** Sent on every turn, including resume/compaction; the persisted subject wins over transient focus. */
export function scopePrompt(value?: ChatScope): string {
  const scope = scopeOf(value);
  const identity = { ...scope, label: undefined };
  return `<zotero-chat-scope>\n${JSON.stringify(identity)}\n${scope.kind === "paper"
    ? 'This conversation is about the identified paper. "This paper" means this subject, even if the reader moves. Ground answers in it; explicitly attached sources may be used for comparison. Search beyond it when the user requests broader research.'
    : 'This is a library research conversation, not tied to the open paper. Search the specified library (or the configured library when unspecified), then read relevant sources before synthesizing. Attached papers are additional context, not a change of scope.'}\nScope sets the research subject, not tool permissions. Cite only sources actually read.\n</zotero-chat-scope>`;
}
