import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { canonical, ServiceError } from "./protocol.ts";
import type { Command, Conversation, Envelope, Permission, Submission } from "./protocol.ts";
import type { ChatEvent } from "../src/types.ts";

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
  get(id: string): Conversation {
    const row = this.db.prepare("SELECT json FROM conversations WHERE id=?").get(id);
    if (!row) throw new ServiceError(404, "Conversation not found");
    return JSON.parse(row.json as string);
  }
  list(): Conversation[] {
    return this.db.prepare("SELECT json FROM conversations").all().map(r => JSON.parse(r.json as string) as Conversation).sort((a,b) => b.updatedAt - a.updatedAt);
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
  existing(requestId: string, payload: unknown): Command | undefined {
    const row = this.db.prepare("SELECT * FROM commands WHERE id=?").get(requestId);
    if (!row) return;
    if (row.fingerprint !== canonical(payload)) throw new ServiceError(409, "Request ID reused with different payload");
    return JSON.parse(row.json as string);
  }
  command(id: string): Command {
    const row = this.db.prepare("SELECT json FROM commands WHERE id=?").get(id);
    if (!row) throw new ServiceError(404, "Command not found");
    return JSON.parse(row.json as string);
  }
  accept(command: Command, payload: unknown): void {
    this.db.prepare("INSERT INTO commands VALUES (?,?,?)").run(command.requestId, canonical(payload), JSON.stringify(command));
  }
  update(command: Command): void {
    this.db.prepare("UPDATE commands SET json=? WHERE id=?").run(JSON.stringify(command), command.requestId);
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
