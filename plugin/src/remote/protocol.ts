import type { ChatQuote } from "../chat-quote.ts";
import type { BackendId, Catalog, ChatEvent, ChatScope } from "../types.ts";
import { readerPosition, type ReaderPosition } from "../citation.ts";

export const VERSION = 1;
export type LibraryRef = { kind: "user" | "group"; id: string };
export interface RemoteZoteroContext {
  library: LibraryRef;
  itemKey?: string;
  attachmentKey?: string;
  collectionKey?: string;
  annotationKey?: string;
  pageIndex?: number;
  pageLabel?: string;
  selectedText?: string;
  imageAssetId?: string;
  position?: ReaderPosition;
}
export interface Submission {
  clientId: string;
  text: string;
  quotes?: ChatQuote[];
  context: RemoteZoteroContext[];
  imageAssetIds: string[];
}
export interface Conversation {
  id: string;
  /** Absent on older records: library chat. Immutable after creation. */
  scope?: ChatScope;
  backendId: string;
  backend: BackendId;
  title: string;
  titleLocked?: boolean;
  nativeSessionId?: string;
  /** Pending until a prompt has carried the copied history to the new session. */
  branchThrough?: string;
  /** Server brief last delivered successfully to the native session. */
  briefHash?: string;
  createdAt: number;
  updatedAt: number;
  status: "idle" | "running" | "uncertain" | "resume_error";
  activeRequest?: string;
  catalog?: Catalog;
  model?: string;
  mode?: string;
  effort?: string;
  error?: string;
}
export interface Envelope {
  conversationId: string;
  seq: number;
  eventId: string;
  timestamp: number;
  event: ChatEvent;
  /** Full submitted snapshot, retained independently of display chips. */
  submission?: Submission;
}
export interface Command {
  requestId: string;
  conversationId: string;
  operation: string;
  state: "accepted" | "running" | "completed" | "failed" | "uncertain";
  result?: unknown;
}
export type Permission = Extract<ChatEvent, { t: "permission" }> & {
  rawId: string;
  requestId: string;
  state: "pending" | "resolved" | "expired";
};
export class ServiceError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ServiceError(400, "Expected an object");
  return value as Record<string, unknown>;
}
export function fields(o: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(o).some(k => !allowed.includes(k))) throw new ServiceError(400, "Unknown field");
}
export function string(value: unknown, max = 256): string {
  if (typeof value !== "string" || !value.length || value.length > max) throw new ServiceError(400, "Invalid string");
  return value;
}
export function id(value: unknown): string {
  const s = string(value, 128);
  if (!/^[a-zA-Z0-9_-]+$/.test(s)) throw new ServiceError(400, "Invalid ID");
  return s;
}
/** Remote scopes never contain machine-local Zotero IDs or file paths. */
export function conversationScope(value: unknown): ChatScope {
  if (value === undefined) return { kind: "library" };
  const o = object(value);
  if (o.kind !== "paper" && o.kind !== "library") throw new ServiceError(400, "Invalid chat scope");
  fields(o, o.kind === "paper" ? ["kind", "library", "itemKey", "attachmentKey", "label"] : ["kind", "library", "label"]);
  let library: LibraryRef | undefined;
  if (o.library !== undefined) {
    const l = object(o.library);
    fields(l, ["kind", "id"]);
    if ((l.kind !== "user" && l.kind !== "group") || !/^\d+$/.test(string(l.id, 32))) throw new ServiceError(400, "Use a stable Zotero user/group ID for chat scope");
    library = { kind: l.kind, id: l.id as string };
  }
  const label = o.label === undefined ? undefined : string(o.label, 2000);
  if (o.kind === "library") return { kind: "library", ...(library ? { library } : {}), ...(label ? { label } : {}) };
  if (!library || !label) throw new ServiceError(400, "Paper scope needs a library and label");
  const itemKey = string(o.itemKey, 8);
  if (!/^[A-Z0-9]{8}$/.test(itemKey)) throw new ServiceError(400, "Invalid paper key");
  const attachmentKey = o.attachmentKey === undefined ? undefined : string(o.attachmentKey, 8);
  if (attachmentKey !== undefined && !/^[A-Z0-9]{8}$/.test(attachmentKey)) throw new ServiceError(400, "Invalid attachment key");
  return { kind: "paper", library, itemKey, label, ...(attachmentKey ? { attachmentKey } : {}) };
}
export function submission(value: unknown): Submission {
  const o = object(value);
  fields(o, ["clientId", "text", "context", "imageAssetIds", "quotes"]);
  const clientId = id(o.clientId);
  const text = string(o.text, 100_000);
  if (!Array.isArray(o.context) || o.context.length > 100 || !Array.isArray(o.imageAssetIds) || o.imageAssetIds.length > 10) throw new ServiceError(400, "Invalid context/assets");
  let quotes: ChatQuote[] | undefined;
  if (o.quotes !== undefined) {
    if (!Array.isArray(o.quotes) || o.quotes.length > 100) throw new ServiceError(400, "Invalid chat quotes");
    quotes = o.quotes.map((v): ChatQuote => {
      const q = object(v);
      fields(q, ["messageId", "role", "text"]);
      if (q.role !== "user" && q.role !== "assistant") throw new ServiceError(400, "Invalid quote role");
      return { messageId: string(q.messageId), role: q.role, text: string(q.text, 100_000) };
    });
  }
  const context = o.context.map(v => {
    const c = object(v);
    fields(c, ["library", "itemKey", "attachmentKey", "collectionKey", "annotationKey", "pageIndex", "pageLabel", "selectedText", "imageAssetId", "position"]);
    const l = object(c.library);
    fields(l, ["kind", "id"]);
    if (l.kind !== "user" && l.kind !== "group") throw new ServiceError(400, "Invalid library kind");
    if (!/^\d+$/.test(string(l.id, 32))) throw new ServiceError(400, "Use a stable Zotero user/group ID");
    for (const k of ["itemKey", "attachmentKey", "collectionKey", "annotationKey"]) if (c[k] !== undefined && !/^[A-Z0-9]{8}$/.test(string(c[k], 8))) throw new ServiceError(400, "Invalid Zotero key");
    if (c.pageIndex !== undefined && (!Number.isSafeInteger(c.pageIndex) || Number(c.pageIndex) < 0)) throw new ServiceError(400, "Invalid page index");
    if (c.pageLabel !== undefined) string(c.pageLabel, 100);
    if (c.selectedText !== undefined) string(c.selectedText, 100_000);
    if (c.imageAssetId !== undefined) id(c.imageAssetId);
    if (c.position !== undefined) {
      const position = readerPosition(c.position);
      if (!position) throw new ServiceError(400, "Invalid reader position");
      c.position = position;
    }
    return c as unknown as RemoteZoteroContext;
  });
  return { clientId, text, ...(quotes?.length ? { quotes } : {}), context, imageAssetIds: o.imageAssetIds.map(id) };
}
/** Canonical JSON for request-ID payload conflict detection, including nested context. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
