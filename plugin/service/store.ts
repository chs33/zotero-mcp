import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { canonical, ServiceError } from "./protocol.ts";
import type { Command, Conversation, Envelope, Permission, Submission } from "./protocol.ts";
import type { ChatEvent } from "../src/types.ts";
import { cleanTitle, genericAgentTitle } from "../src/chat-title.ts";

/** One service process owns the database. Every published event has a FULL synchronous commit. */
export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`);
    const version = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version.user_version > 1) throw new Error("Store schema is newer than this service");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (conversation TEXT NOT NULL REFERENCES conversations(id), seq INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY(conversation, seq));
      CREATE TABLE IF NOT EXISTS commands (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS permissions (conversation TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(conversation,id));
      CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      PRAGMA user_version=1;
    `);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); return r; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  private conversation(json: string): Conversation {
    const c: Conversation = JSON.parse(json);
    if (!c.titleLocked && genericAgentTitle(c.title)) {
      const first = this.db.prepare("SELECT json_extract(json,'$.event.text') AS question FROM events WHERE conversation=? AND json_extract(json,'$.event.t')='user' ORDER BY seq LIMIT 1").get(c.id);
      if (typeof first?.question === "string") c.title = cleanTitle(first.question, 80) || c.title;
    }
    return c;
  }
  get(id: string): Conversation {
    const row = this.db.prepare("SELECT json FROM conversations WHERE id=?").get(id);
    if (!row) throw new ServiceError(404, "Conversation not found");
    return this.conversation(row.json as string);
  }
  list(): Conversation[] {
    return this.db.prepare("SELECT json FROM conversations").all().map(r => this.conversation(r.json as string)).sort((a,b) => b.updatedAt - a.updatedAt);
  }
  save(c: Conversation): void {
    this.db.prepare("INSERT INTO conversations VALUES (?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json").run(c.id, JSON.stringify(c));
  }
  append(c: string, event: ChatEvent, submission?: Submission): Envelope {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq),0)+1 AS seq FROM events WHERE conversation=?").get(c)!;
    const e: Envelope = { conversationId: c, seq: Number(row.seq), eventId: randomUUID(), timestamp: Date.now(), event, ...(submission ? { submission } : {}) };
    this.db.prepare("INSERT INTO events VALUES (?,?,?)").run(c, e.seq, JSON.stringify(e));
    return e;
  }
  history(c: string, after = 0): Envelope[] {
    this.get(c);
    return this.db.prepare("SELECT json FROM events WHERE conversation=? AND seq>? ORDER BY seq LIMIT 500").all(c, after).map(r => JSON.parse(r.json as string));
  }
  /** Iterate past the HTTP page limit without loading the whole log at once. */
  *prefix(id: string, turn: string): Generator<Envelope> {
    const rows = this.db.prepare("SELECT json FROM events WHERE conversation=? ORDER BY seq");
    for (const row of rows.iterate(id)) {
      const envelope: Envelope = JSON.parse(row.json as string);
      yield envelope;
      if (envelope.event.t === "turn_end" && envelope.event.turn === turn) return;
    }
    throw new ServiceError(409, "Saved turn not found");
  }
  lastUser(id: string): string | undefined {
    const row = this.db.prepare("SELECT json_extract(json,'$.event.id') AS id FROM events WHERE conversation=? AND json_extract(json,'$.event.t')='user' ORDER BY seq DESC LIMIT 1").get(id);
    return row?.id as string | undefined;
  }
  existing(requestId: string, payload: unknown): Command | undefined {
    const row = this.db.prepare("SELECT * FROM commands WHERE id=?").get(requestId);
    if (!row) return;
    const fingerprint = canonical(payload);
    if (row.fingerprint !== fingerprint && row.fingerprint !== this.digest(fingerprint)) throw new ServiceError(409, "Request ID reused with different payload");
    return JSON.parse(row.json as string);
  }
  command(id: string): Command {
    const row = this.db.prepare("SELECT json FROM commands WHERE id=?").get(id);
    if (!row) throw new ServiceError(404, "Command not found");
    return JSON.parse(row.json as string);
  }
  accept(command: Command, payload: unknown): void {
    // A rewind receipt outlives the original conversation. Keep only a digest of the supplied title.
    const fingerprint = canonical(payload);
    this.db.prepare("INSERT INTO commands VALUES (?,?,?)").run(command.requestId, command.operation === "branch" ? this.digest(fingerprint) : fingerprint, JSON.stringify(command));
  }
  update(command: Command): void {
    this.db.prepare("UPDATE commands SET json=? WHERE id=?").run(JSON.stringify(command), command.requestId);
  }
  private digest(payload: string): string { return `sha256:${createHash("sha256").update(payload).digest("hex")}`; }
  /** Called inside the deletion transaction. Keep content-free receipts so retries cannot recreate a chat. */
  deleteConversation(id: string, requestId: string): void {
    for (const row of this.db.prepare("SELECT id, fingerprint, json FROM commands WHERE json_extract(json,'$.conversationId')=? AND id<>?").all(id, requestId)) {
      const cmd: Command = JSON.parse(row.json as string);
      const fingerprint = row.fingerprint as string;
      this.db.prepare("UPDATE commands SET fingerprint=?, json=? WHERE id=?").run(
        fingerprint.startsWith("sha256:") ? fingerprint : this.digest(fingerprint),
        JSON.stringify({ requestId: cmd.requestId, conversationId: id, operation: cmd.operation, state: "failed", result: "Conversation deleted" }), cmd.requestId);
    }
    this.db.prepare("DELETE FROM permissions WHERE conversation=?").run(id);
    this.db.prepare("DELETE FROM events WHERE conversation=?").run(id);
    this.db.prepare("DELETE FROM conversations WHERE id=?").run(id);
  }
  permissions(c: string): Permission[] {
    return this.db.prepare("SELECT json FROM permissions WHERE conversation=?").all(c).map(r => JSON.parse(r.json as string));
  }
  permission(c: string, p: Permission): void {
    this.db.prepare("INSERT INTO permissions VALUES (?,?,?) ON CONFLICT(conversation,id) DO UPDATE SET json=excluded.json").run(c, p.id, JSON.stringify(p));
  }
  recover(): void {
    this.transaction(() => {
      for (const c of this.list()) {
        if (!c.activeRequest) continue;
        const cmd = this.command(c.activeRequest);
        this.update({ ...cmd, state: "uncertain", result: "Service stopped before completion; do not retry with a new ID without checking external effects." });
        for (const p of this.permissions(c.id)) if (p.state === "pending") {
          this.permission(c.id, { ...p, state: "expired" });
          this.append(c.id, { ...p, resolved: "expired" });
        }
        if (cmd.operation === "submit") this.append(c.id, { t: "turn_end", turn: `turn:${cmd.requestId}`, stop: "error" });
        this.append(c.id, { t: "notice", level: "error", message: "Interrupted command: outcome uncertain. External actions may have completed. No prompt was replayed." });
        this.save({ ...c, status: "uncertain", activeRequest: undefined, updatedAt: Date.now() });
      }
    });
  }
  close(): void { this.db.close(); }
}
