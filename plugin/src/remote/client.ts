// Fetch-only client: runs unchanged in Gecko and Node integration tests.
import type { AgentSession, BackendStatus, Catalog, ChatEvent, SavedSession } from "../types.ts";
import { canonical } from "./protocol.ts";
import { scopeOf } from "../scope.ts";
import type { Command, Conversation, Envelope, Permission, Submission } from "./protocol.ts";
export interface HistoryPage { events: Envelope[]; cursor: number; conversation: Conversation; permissions: Permission[] }
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export class RemoteClient {
  private base: string;
  private fetcher: typeof fetch;
  private platform: typeof globalThis;
  constructor(base: string, fetcher: typeof fetch = fetch, platform: typeof globalThis = globalThis) {
    const url = new URL(base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("Use the Tailscale Serve origin without a path or credentials");
    this.base = url.origin; this.fetcher = fetcher; this.platform = platform;
  }
  uuid(): string { return this.platform.crypto.randomUUID(); }
  later(cb: () => void, ms: number) { return this.platform.setTimeout(cb, ms); }
  clear(timer: ReturnType<typeof setTimeout> | undefined): void { this.platform.clearTimeout(timer); }
  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const controller = new this.platform.AbortController();
    const timer = this.later(() => controller.abort(), 15000);
    try {
      const headers = new this.platform.Headers(init.headers);
      headers.delete("Authorization");
      const res = await this.fetcher(this.base + "/v1" + path, { ...init, signal: controller.signal, redirect: "error", credentials: "omit", headers });
      if (!res.ok) {
        const error = await res.json() as { error?: string };
        throw new ApiError(res.status, error.error ?? `Service returned ${res.status}`);
      }
      return await res.json() as T;
    } finally { this.clear(timer); }
  }
  async command(operation: string, args: unknown, conversationId?: string, requestId: string = this.uuid()): Promise<Command> {
    const payload = JSON.stringify({ version: 1, requestId, operation, args, ...(conversationId ? { conversationId } : {}) });
    // One ambiguous network failure is retried with the IDENTICAL request ID and payload.
    const send = () => this.request<Command>("/commands", { method: "POST", headers: { "Content-Type": "application/json" }, body: payload });
    try { return await send(); } catch (e) { if (e instanceof ApiError) throw e; return send(); }
  }
  async upload(data: string, mime: string): Promise<string> {
    const bytes = Uint8Array.from(this.platform.atob(data), c => c.charCodeAt(0));
    const asset = await this.request<{ id: string }>("/assets", { method: "POST", headers: { "Content-Type": mime }, body: bytes });
    return asset.id;
  }
  async backends(): Promise<BackendStatus[]> {
    const rows = await this.request<{ backend: BackendStatus["id"]; label: string }[]>("/backends");
    return rows.map(r => ({ id: r.backend, label: r.label, available: true }));
  }
  catalog(backendId: string): Promise<Catalog> { return this.request(`/backends/${encodeURIComponent(backendId)}/catalog`); }
  history(id: string, cursor = 0): Promise<HistoryPage> { return this.request(`/conversations/${encodeURIComponent(id)}/history?after=${cursor}`); }
  async readAll(id: string): Promise<HistoryPage> {
    const events: Envelope[] = [];
    let cursor = 0;
    for (;;) {
      const page = await this.history(id, cursor);
      events.push(...page.events); cursor = page.cursor;
      if (page.events.length < 500) return { ...page, events };
    }
  }
  async wait(cmd: Command): Promise<Command> {
    while (cmd.state === "accepted" || cmd.state === "running") {
      await new Promise<void>(r => this.later(r, 200));
      cmd = await this.request<Command>(`/commands/${cmd.requestId}`);
    }
    if (cmd.state !== "completed") throw new Error(String(cmd.result ?? cmd.state));
    return cmd;
  }
}
export function savedConversation(c: Conversation): SavedSession {
  return { id: c.id, scope: scopeOf(c.scope), agentSessionId: c.id, backend: c.backend, title: c.title, titleLocked: c.titleLocked, updatedAt: c.updatedAt, cwd: "" };
}

/** close() only detaches polling; cancel() is an explicit server operation. */
export class RemoteSession implements AgentSession {
  private client: RemoteClient;
  conversation: Conversation;
  private cursor: number;
  private listeners = new Set<(ev: ChatEvent) => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private detached = false;
  private mapEvent: (envelope: Envelope) => ChatEvent;
  private polling?: Promise<void>;
  private offline = false;
  private pending?: { requestId: string; payload: string };
  readonly supportsImages = true;
  readonly canCompact = false;
  constructor(client: RemoteClient, conversation: Conversation, cursor = 0, mapEvent = (e: Envelope) => e.event) { this.client = client; this.conversation = conversation; this.cursor = cursor; this.mapEvent = mapEvent; }
  get sessionId() { return this.conversation.id; }
  get backend() { return this.conversation.backend; }
  models() { return this.conversation.catalog?.models ?? []; }
  modes() { return this.conversation.catalog?.modes ?? []; }
  efforts() { return this.conversation.catalog?.efforts ?? []; }
  currentModel() { return this.conversation.model; }
  defaultModel() { return this.conversation.model; }
  currentMode() { return this.conversation.mode; }
  currentEffort() { return this.conversation.effort; }
  async setModel(id: string) { await this.setting("model", id); }
  async setMode(id: string) { await this.setting("mode", id); }
  async setEffort(id: string) { await this.setting("effort", id); }
  private async setting(key: string, value: string) { await this.client.wait(await this.client.command("settings", { [key]: value }, this.sessionId)); await this.refresh(); await this.refresh(); }
  on(cb: (ev: ChatEvent) => void) { this.listeners.add(cb); void this.refresh(); return () => { this.listeners.delete(cb); }; }
  private emit(ev: ChatEvent) { for (const cb of this.listeners) cb(ev); }
  refresh(): Promise<void> {
    if (this.detached) return Promise.resolve();
    if (this.polling) return this.polling;
    this.client.clear(this.timer);
    const p = (async () => {
      try {
        let page: HistoryPage;
        do {
          page = await this.client.history(this.sessionId, this.cursor);
          if (this.detached) return;
          this.conversation = page.conversation;
          for (const envelope of page.events) {
            if (envelope.seq <= this.cursor) continue;
            if (envelope.event.t === "user" && this.pending && envelope.event.id === `user:${this.pending.requestId}`) this.pending = undefined;
            this.emit(this.mapEvent(envelope));
            this.cursor = envelope.seq;
          }
        } while (page.events.length === 500);
        if (this.offline) this.emit({ t: "notice", level: "info", message: "Reconnected to Ubuntu." });
        this.offline = false;
      } catch (e) {
        if (!this.detached && e instanceof ApiError && e.status === 404) {
          this.detached = true;
          if (this.conversation.activeRequest) this.emit({ t: "turn_end", turn: `turn:${this.conversation.activeRequest}`, stop: "cancelled" });
          this.emit({ t: "notice", level: "error", message: "This conversation was deleted. Start a new chat to continue." });
          return;
        }
        if (!this.detached && !this.offline) this.emit({ t: "notice", level: "warn", message: `Connection lost; reconnecting. Server work may still be running. ${String(e)}` });
        this.offline = true;
      }
    })();
    this.polling = p;
    void p.finally(() => { this.polling = undefined; if (!this.detached && this.listeners.size) this.timer = this.client.later(() => void this.refresh(), this.offline ? 2000 : 400); });
    return p;
  }
  async submit(input: Submission): Promise<void> {
    if (this.detached) throw new Error("This conversation is closed or deleted. Start a new chat to continue.");
    const payload = canonical(input);
    if (this.pending && this.pending.payload !== payload) throw new Error("A previous send has an unknown outcome; reconnect and inspect history before changing it");
    this.pending ??= { requestId: this.client.uuid(), payload };
    let cmd: Command;
    try { cmd = await this.client.command("submit", input, this.sessionId, this.pending.requestId); }
    catch (e) { if (e instanceof ApiError) this.pending = undefined; throw e; }
    this.pending = undefined;
    this.conversation = { ...this.conversation, activeRequest: cmd.requestId, status: "running" };
    await this.refresh();
    await this.refresh(); // drain a poll that may have begun before acceptance, then read its successor
    // The command acceptance is enough. Live history determines turn completion on either Mac.
  }
  async prompt(): Promise<void> { throw new Error("Remote prompts require portable context"); }
  async compact(): Promise<void> { throw new Error("Remote compaction is not supported yet"); }
  async cancel(): Promise<void> {
    await this.refresh();
    const turnRequestId = this.conversation.activeRequest;
    if (turnRequestId) await this.client.command("cancel", { turnRequestId }, this.sessionId);
  }
  respondPermission(permissionId: string, optionId: string | null): void {
    void this.client.command("permission", { permissionId, optionId }, this.sessionId).then(() => this.refresh()).catch(e => this.emit({ t: "notice", level: "error", message: String(e) }));
  }
  async close(): Promise<void> { this.detached = true; this.client.clear(this.timer); this.listeners.clear(); }
}
