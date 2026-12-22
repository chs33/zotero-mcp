import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentRuntime, AgentSession, BackendId, Catalog, ChatEvent, StartOpts } from "../src/types.ts";
import { catalogOf } from "../src/agent/runtime.ts";
import { Assets } from "./assets.ts";
import { Store } from "./store.ts";
import { ServiceError, conversationScope, fields, id, object, string, submission } from "./protocol.ts";
import { scopePrompt } from "../src/scope.ts";
import { quoteContext } from "../src/chat-quote.ts";
import { branchContext } from "../src/branch.ts";
import { openingTopic } from "../src/chat-title.ts";
import { withBrief } from "../src/agent/brief.ts";
import type { Command, Conversation, Submission } from "./protocol.ts";

export interface BackendRegistration {
  id: string;
  backend: BackendId;
  label: string;
  /** Set by the operator only after the live qualification harness passes for this installation. */
  resumeQualified: boolean;
  options?: Pick<StartOpts, "auth" | "model" | "mode" | "effort" | "env" | "path">;
}
export interface ServiceOptions {
  directory: string;
  runtime: AgentRuntime;
  backends: BackendRegistration[];
  prepare?(cwd: string): Promise<void>;
  brief: string;
  /** Stable personal Zotero user ID configured on the server, not local database libraryID. */
  userLibraryId: string;
}

export class ConversationService {
  store: Store;
  assets: Assets;
  private opts: ServiceOptions;
  private briefHash: string;
  private sessions = new Map<string, AgentSession>();
  private detach = new Map<string, () => void>();
  private tasks = new Set<Promise<void>>();
  private closing = false;
  private catalogs = new Map<string, Promise<Catalog>>();
  private stops = new Map<string, Extract<ChatEvent, { t: "turn_end" }>["stop"]>();
  constructor(opts: ServiceOptions) {
    this.opts = opts;
    this.briefHash = createHash("sha256").update(opts.brief).digest("hex");
    mkdirSync(opts.directory, { recursive: true, mode: 0o700 });
    this.store = new Store(join(opts.directory, "conversations.sqlite"));
    this.assets = new Assets(join(opts.directory, "assets"), this.store);
    this.store.recover();
  }
  backends() {
    return this.opts.backends.map(({ id, backend, label, resumeQualified }) => ({ id, backend, label, resumeQualified }));
  }
  catalog(backendId: string): Promise<Catalog> {
    if (this.closing) throw new ServiceError(503, "Service is shutting down");
    const b = this.registration(backendId);
    let pending = this.catalogs.get(backendId);
    if (!pending) {
      pending = (async () => {
        const cwd = join(this.opts.directory, "catalogs", b.id);
        mkdirSync(cwd, { recursive: true, mode: 0o700 });
        const session = await this.opts.runtime.start({ ...b.options, backend: b.backend, cwd, brief: "" });
        try { return catalogOf(session, {}); }
        finally { await session.close(); }
      })();
      this.catalogs.set(backendId, pending);
      void pending.catch(() => this.catalogs.delete(backendId));
    }
    return pending;
  }
  private registration(id: string): BackendRegistration {
    const b = this.opts.backends.find(b => b.id === id);
    if (!b) throw new ServiceError(400, "Backend is not registered on the server");
    return b;
  }
  /** All mutations carry request IDs. The transaction is synchronous, including acquisition of turn ownership. */
  execute(value: unknown): Command {
    if (this.closing) throw new ServiceError(503, "Service is shutting down");
    const body = object(value);
    fields(body, ["version", "requestId", "conversationId", "operation", "args"]);
    if (body.version !== 1) throw new ServiceError(400, "Unsupported protocol version");
    const requestId = id(body.requestId);
    const operation = string(body.operation, 32);
    const conversationId = body.conversationId === undefined ? "" : id(body.conversationId);
    const args = object(body.args);
    let launch: (() => Promise<void>) | undefined;
    const result = this.store.transaction(() => {
      const existing = this.store.existing(requestId, body);
      if (existing) return existing;
      let cmd: Command = { requestId, conversationId, operation, state: "completed" };
      if (operation === "create") {
        if (conversationId) throw new ServiceError(400, "Server allocates conversation IDs");
        fields(args, ["backendId", "title", "model", "mode", "effort", "scope"]);
        const scope = conversationScope(args.scope);
        if (scope.library?.kind === "user" && scope.library.id !== this.opts.userLibraryId) throw new ServiceError(400, "Personal library does not match server account");
        const selections: Pick<Conversation, "model" | "mode" | "effort"> = {};
        for (const key of ["model", "mode", "effort"] as const) if (args[key] !== undefined) selections[key] = string(args[key]);
        const b = this.registration(id(args.backendId));
        const now = Date.now();
        const c: Conversation = { id: randomUUID(), scope, backendId: b.id, backend: b.backend, ...selections, title: string(args.title, 256), createdAt: now, updatedAt: now, status: "idle" };
        this.store.save(c);
        cmd = { ...cmd, conversationId: c.id, result: c };
      } else {
        const c = this.store.get(conversationId);
        if (c.activeRequest && ["delete", "branch"].includes(this.store.command(c.activeRequest).operation)) throw new ServiceError(409, "Conversation is being deleted");
        switch (operation) {
          case "branch":
          case "delete": {
            if (c.activeRequest) throw new ServiceError(409, "Conversation is busy. Stop it and wait for it to finish first.");
            if (operation === "branch") {
              fields(args, ["turn", "title", "rewind", "lastUser"]);
              if (typeof args.rewind !== "boolean") throw new ServiceError(400, "Expected a rewind flag");
              const turn = string(args.turn);
              if (args.rewind && this.store.lastUser(c.id) !== string(args.lastUser)) {
                throw new ServiceError(409, "The chat changed. Reopen it before rewinding.");
              }
              this.registration(c.backendId);
              const now = Date.now();
              const next: Conversation = {
                id: randomUUID(), scope: c.scope, backendId: c.backendId, backend: c.backend,
                model: c.model, mode: c.mode, effort: c.effort, title: string(args.title),
                titleLocked: c.titleLocked, createdAt: now, updatedAt: now, status: "idle", branchThrough: turn,
              };
              this.store.save(next);
              for (const row of this.store.prefix(c.id, turn)) this.store.append(next.id, row.event, row.submission);
              cmd.result = next.id;
              if (!args.rewind) { cmd.conversationId = next.id; break; }
              // The replacement commits before the existing deletion path can close the original.
            } else fields(args, []);
            cmd.state = "accepted";
            this.store.save({ ...c, activeRequest: requestId, status: "running" });
            launch = async () => {
              await this.closeSession(c.id);
              rmSync(join(this.opts.directory, "archives", `${c.id}.jsonl`), { force: true });
              this.store.transaction(() => {
                this.store.deleteConversation(c.id, requestId);
                this.store.update({ ...this.store.command(requestId), state: "completed" });
              });
            };
            break;
          }
          case "rename": {
            fields(args, ["title"]);
            this.store.save({ ...c, title: string(args.title, 256), titleLocked: true, updatedAt: Date.now() });
            this.store.append(c.id, { t: "session_title", title: string(args.title, 256) });
            break;
          }
          case "submit": {
            if (c.activeRequest) throw new ServiceError(409, "Conversation is busy");
            const input = submission(args);
            this.validateContext(input);
            cmd.state = "accepted";
            const title = c.title === "New conversation" && !c.titleLocked && !c.nativeSessionId ? input.text.trim().slice(0, 80) || c.title : c.title;
            this.store.save({ ...c, title, activeRequest: requestId, status: "running", updatedAt: Date.now(), error: undefined });
            if (title !== c.title) this.store.append(c.id, { t: "session_title", title });
            this.store.append(c.id, { t: "user", id: `user:${requestId}`, text: input.text, chips: [], ...(input.quotes ? { quotes: input.quotes } : {}) }, input);
            this.store.append(c.id, { t: "turn_start", turn: `turn:${requestId}` });
            launch = () => this.run(c.id, requestId, input);
            break;
          }
          case "permission": {
            fields(args, ["permissionId", "optionId"]);
            const permissionId = string(args.permissionId);
            const p = this.store.permissions(c.id).find(p => p.id === permissionId);
            if (!p || p.state !== "pending" || p.requestId !== c.activeRequest || !this.sessions.has(c.id)) throw new ServiceError(409, "Permission is stale");
            const option = args.optionId === null ? null : string(args.optionId);
            if (option !== null && !p.options.some(o => o.id === option)) throw new ServiceError(400, "Unknown permission option");
            this.store.permission(c.id, { ...p, state: "resolved", resolved: option ?? "cancelled" });
            this.store.append(c.id, { t: "permission", turn: p.turn, id: p.id, title: p.title, kind: p.kind, input: p.input, options: p.options, resolved: option ?? "cancelled" });
            launch = async () => { this.sessions.get(c.id)!.respondPermission(p.rawId, option); };
            break;
          }
          case "cancel": {
            fields(args, ["turnRequestId"]);
            if (!c.activeRequest || args.turnRequestId !== c.activeRequest || this.store.command(c.activeRequest).operation !== "submit") throw new ServiceError(409, "Turn is no longer active");
            // Queue even while starting: run() observes this durable cancellation before prompting.
            this.store.append(c.id, { t: "notice", level: "info", message: "Cancellation requested." });
            cmd.result = { turnRequestId: c.activeRequest };
            launch = async () => { await this.sessions.get(c.id)?.cancel(); };
            break;
          }
          case "unload": {
            fields(args, []);
            if (c.activeRequest) throw new ServiceError(409, "Conversation is busy");
            cmd.state = "accepted";
            this.store.save({ ...c, activeRequest: requestId, status: "running" });
            launch = async () => {
              await this.closeSession(c.id);
              this.finish(c.id, requestId, "completed");
            };
            break;
          }
          case "settings": {
            fields(args, ["model", "mode", "effort"]);
            if (c.activeRequest) throw new ServiceError(409, "Conversation is busy");
            if (!Object.keys(args).length) throw new ServiceError(400, "No settings supplied");
            for (const value of Object.values(args)) string(value);
            cmd.state = "accepted";
            this.store.save({ ...c, activeRequest: requestId, status: "running" });
            launch = () => this.settings(c.id, requestId, args as Record<string, string>);
            break;
          }
          default: throw new ServiceError(400, "Unsupported operation");
        }
      }
      this.store.accept(cmd, body);
      return cmd;
    });
    if (launch) {
      // Defer backend calls until the acceptance transaction is durable, independently of HTTP lifetime.
      const task = Promise.resolve().then(launch).catch(e => {
        // Non-storage failures release ownership; a broken persistence layer remains a fatal error.
        const current = this.store.get(result.conversationId);
        if (current.activeRequest === requestId) this.finish(current.id, requestId, "uncertain", String(e));
        else this.store.update({ ...this.store.command(requestId), state: "failed", result: String(e) });
      });
      this.tasks.add(task);
      void task.finally(() => this.tasks.delete(task));
    }
    return result;
  }
  private validateContext(input: Submission): void {
    for (const c of input.context) if (c.library.kind === "user" && c.library.id !== this.opts.userLibraryId) throw new ServiceError(400, "Personal library does not match server account");
    for (const a of new Set([...input.imageAssetIds, ...input.context.flatMap(c => c.imageAssetId ? [c.imageAssetId] : [])])) this.assets.get(a);
  }
  private async session(c: Conversation): Promise<AgentSession> {
    const live = this.sessions.get(c.id);
    if (live) return live;
    const b = this.registration(c.backendId);
    if (c.nativeSessionId && !b.resumeQualified) throw new ServiceError(409, "Native resume is not qualified for this backend installation");
    const cwd = join(this.opts.directory, "workspaces", c.id);
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    await this.opts.prepare?.(cwd);
    const archive = join(this.opts.directory, "archives");
    mkdirSync(archive, { recursive: true, mode: 0o700 });
    let recording = true;
    const session = await this.opts.runtime.start({ recordAgentFrame: line => { if (recording) appendFileSync(join(archive, `${c.id}.jsonl`), JSON.stringify({ at: Date.now(), line }) + "\n", { mode: 0o600, flush: true }); }, ...b.options, backend: b.backend, cwd, brief: this.opts.brief,
      ...(c.nativeSessionId ? { resumeSessionId: c.nativeSessionId, requireLoadSession: true } : {}),
      ...(c.model ? { model: c.model } : {}), ...(c.mode ? { mode: c.mode } : {}), ...(c.effort ? { effort: c.effort } : {}) });
    this.sessions.set(c.id, session);
    this.remember(c.id, session);
    const unsubscribe = session.on(ev => {
      if (this.sessions.get(c.id) !== session) return;
      try { this.event(c.id, ev); }
      catch (e) {
        // ACP listeners isolate UI exceptions. Persistence failures must instead stop server work.
        this.closing = true;
        void Promise.all([...this.sessions.values()].map(s => s.close().catch(() => {})));
        throw e;
      }
    });
    this.detach.set(c.id, () => { recording = false; unsubscribe(); });
    return session;
  }
  private async closeSession(id: string): Promise<void> {
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    this.detach.get(id)?.();
    this.detach.delete(id);
    await session?.close();
  }
  private remember(id: string, session: AgentSession): void {
    const c = this.store.get(id);
    this.store.save({ ...c, nativeSessionId: session.sessionId, model: session.currentModel(), mode: session.currentMode(), effort: session.currentEffort(), catalog: catalogOf(session, { resumeSessionId: c.nativeSessionId }) });
  }
  private event(id: string, event: ChatEvent): void {
    this.store.transaction(() => {
      const c = this.store.get(id);
      const request = c.activeRequest;
      if (event.t === "session_title" && !c.titleLocked) this.store.save({ ...c, title: event.title.slice(0, 256), updatedAt: Date.now() });
      if (("turn" in event && !request) || event.t === "turn_start") return;
      // ACP turn/tool/permission counters may restart at 1 after a native load.
      const mapped = { ...event, ...("turn" in event ? { turn: `turn:${request!}` } : {}), ...("id" in event ? { id: `${request}:${event.id}` } : {}) } as ChatEvent;
      if (mapped.t === "permission" && event.t === "permission") {
        const previous = this.store.permissions(id).find(p => p.id === mapped.id);
        this.store.permission(id, { ...mapped, rawId: event.id, requestId: request!, state: mapped.resolved ? "resolved" : previous?.state ?? "pending" });
      }
      this.store.append(id, mapped);
      if (mapped.t === "turn_end") this.stops.set(request!, mapped.stop);
    });
  }
  private cancelled(c: string, requestId: string): boolean {
    return !!this.store.db.prepare("SELECT id FROM commands WHERE json_extract(json,'$.conversationId')=? AND json_extract(json,'$.operation')='cancel' AND json_extract(json,'$.result.turnRequestId')=? LIMIT 1").get(c, requestId);
  }
  private async run(id: string, requestId: string, input: Submission): Promise<void> {
    let prompted = false;
    try {
      this.store.update({ ...this.store.command(requestId), state: "running" });
      const conversation = this.store.get(id);
      // Native resumes retain the old first-prompt brief. Refresh it once after an upgrade,
      // including legacy records, without replaying history or creating a new native session.
      const refreshBrief = !!conversation.nativeSessionId && conversation.briefHash !== this.briefHash;
      const session = await this.session(conversation);
      if (this.closing || this.cancelled(id, requestId)) {
        this.store.append(id, { t: "turn_end", turn: `turn:${requestId}`, stop: "cancelled" });
      } else {
        const images = [...new Set([...input.imageAssetIds, ...input.context.flatMap(c => c.imageAssetId ? [c.imageAssetId] : [])])].map(a => {
          const { asset, bytes } = this.assets.get(a); return { mime: asset.mime, data: bytes.toString("base64") };
        });
        if (images.length && !session.supportsImages) throw new ServiceError(400, "Backend cannot accept images; submitted assets remain in history");
        const context = input.context.length ? `<zotero-context>\n${JSON.stringify(input.context)}\n</zotero-context>` : "";
        const history = conversation.branchThrough
          ? branchContext(this.store.prefix(id, conversation.branchThrough), conversation.branchThrough)
          : "";
        const text = [scopePrompt(conversation.scope), history, context, quoteContext(input.quotes), input.text].filter(Boolean).join("\n\n");
        const topic = conversation.nativeSessionId ? undefined : openingTopic(input.text, conversation.scope);
        prompted = true;
        await session.prompt({ topic, text: refreshBrief ? withBrief(this.opts.brief, text) : text, ...(images.length ? { images } : {}) });
        if (this.stops.get(requestId) !== "error" && this.stops.get(requestId) !== "cancelled") {
          this.store.save({ ...this.store.get(id), briefHash: this.briefHash, branchThrough: undefined });
        }
      }
      this.finish(id, requestId, this.stops.get(requestId) === "error" ? "failed" : "completed");
    } catch (e) {
      const c = this.store.get(id);
      const uncertain = prompted;
      this.store.append(id, { t: "turn_end", turn: `turn:${requestId}`, stop: "error" });
      this.store.append(id, { t: "notice", level: "error", message: `${uncertain ? "Outcome uncertain" : c.nativeSessionId ? "Resume/start failed" : "Start failed"}: ${String(e)}` });
      this.finish(id, requestId, uncertain ? "uncertain" : "failed", String(e), !!c.nativeSessionId && !prompted);
      await this.closeSession(id).catch(() => {});
    }
  }
  private async settings(id: string, request: string, args: Record<string, string>): Promise<void> {
    try {
      const s = await this.session(this.store.get(id));
      // Validate the whole patch before applying any setting.
      const efforts = (args.model ? s.models().find(m => m.id === args.model)?.efforts : undefined) ?? s.efforts();
      if ((args.model && !s.models().some(m => m.id === args.model)) || (args.mode && !s.modes().some(m => m.id === args.mode)) || (args.effort && !efforts.some(m => m.id === args.effort))) throw new ServiceError(400, "Unsupported setting");
      if (args.model) await s.setModel(args.model);
      if (args.mode) await s.setMode(args.mode);
      if (args.effort) await s.setEffort(args.effort);
      this.remember(id, s);
      this.finish(id, request, "completed");
    } catch (e) {
      const s = this.sessions.get(id);
      if (s) this.remember(id, s); // A multi-option patch may have partially succeeded.
      this.finish(id, request, "failed", String(e));
    }
  }
  private finish(id: string, request: string, state: Command["state"], error?: string, resumeError = false): void {
    this.stops.delete(request);
    this.store.transaction(() => {
      this.store.update({ ...this.store.command(request), state, ...(error ? { result: error } : {}) });
      for (const p of this.store.permissions(id)) if (p.state === "pending") {
        this.store.permission(id, { ...p, state: "expired" });
        this.store.append(id, { t: "permission", turn: p.turn, id: p.id, title: p.title, kind: p.kind, options: p.options, resolved: "expired" });
      }
      this.store.save({ ...this.store.get(id), activeRequest: undefined, status: resumeError ? "resume_error" : state === "uncertain" ? "uncertain" : "idle", error, updatedAt: Date.now() });
    });
  }
  async close(): Promise<void> {
    this.closing = true;
    await Promise.all([...this.sessions.values()].map(s => s.close().catch(() => {})));
    await Promise.all(this.tasks);
    await Promise.allSettled(this.catalogs.values());
    // A start that was still in progress at shutdown may have produced a new session.
    await Promise.all([...this.sessions.values()].map(s => s.close().catch(() => {})));
    this.store.close();
  }
}
