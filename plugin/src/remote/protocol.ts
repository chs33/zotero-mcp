import type { BackendId, Catalog, ChatEvent } from "../types.ts";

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
}
export interface Submission {
  clientId: string;
  text: string;
  context: RemoteZoteroContext[];
  imageAssetIds: string[];
}
export interface Conversation {
  id: string;
  backendId: string;
  backend: BackendId;
  title: string;
  titleLocked?: boolean;
  nativeSessionId?: string;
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
export function submission(value: unknown): Submission {
  const o = object(value);
  fields(o, ["clientId", "text", "context", "imageAssetIds"]);
  const clientId = id(o.clientId);
  const text = string(o.text, 100_000);
  if (!Array.isArray(o.context) || o.context.length > 100 || !Array.isArray(o.imageAssetIds) || o.imageAssetIds.length > 10) throw new ServiceError(400, "Invalid context/assets");
  const context = o.context.map(v => {
    const c = object(v);
    fields(c, ["library", "itemKey", "attachmentKey", "collectionKey", "annotationKey", "pageIndex", "pageLabel", "selectedText", "imageAssetId"]);
    const l = object(c.library);
    fields(l, ["kind", "id"]);
    if (l.kind !== "user" && l.kind !== "group") throw new ServiceError(400, "Invalid library kind");
    if (!/^\d+$/.test(string(l.id, 32))) throw new ServiceError(400, "Use a stable Zotero user/group ID");
    for (const k of ["itemKey", "attachmentKey", "collectionKey", "annotationKey"]) if (c[k] !== undefined && !/^[A-Z0-9]{8}$/.test(string(c[k], 8))) throw new ServiceError(400, "Invalid Zotero key");
    if (c.pageIndex !== undefined && (!Number.isSafeInteger(c.pageIndex) || Number(c.pageIndex) < 0)) throw new ServiceError(400, "Invalid page index");
    if (c.pageLabel !== undefined) string(c.pageLabel, 100);
    if (c.selectedText !== undefined) string(c.selectedText, 100_000);
    if (c.imageAssetId !== undefined) id(c.imageAssetId);
    return c as unknown as RemoteZoteroContext;
  });
  return { clientId, text, context, imageAssetIds: o.imageAssetIds.map(id) };
}
/** Canonical JSON for request-ID payload conflict detection, including nested context. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
