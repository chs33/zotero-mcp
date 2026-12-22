import assert from "node:assert/strict";
import { after, test } from "node:test";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRuntime } from "../../src/agent/runtime.ts";
import { ConversationService } from "../../service/service.ts";
import { startTestGateway, TEST_USER } from "./gateway.ts";
import { Store } from "../../service/store.ts";
import { submission } from "../../service/protocol.ts";
import { cleanupTemp, fakeBridgeDir, hermeticSpawner, tempDir, waitFor } from "../agent/helpers.ts";
import type { Command, Envelope, Conversation } from "../../service/protocol.ts";

after(cleanupTemp);
let counter = 0;
const req = (operation: string, args: unknown, conversationId?: string) => ({ version: 1, requestId: `request-${++counter}`, operation, args, ...(conversationId ? { conversationId } : {}) });
const input = (text: string) => ({ clientId: "mac-a", text, context: [], imageAssetIds: [] });
function fixture(directory = tempDir("remote-service-"), resumeQualified = true, brief = "remote test") {
  return new ConversationService({ directory, userLibraryId: "42", brief,
    runtime: createRuntime({ spawner: hermeticSpawner({ MOCK_VARIANT: "codex" }), bridgeDir: fakeBridgeDir(), nodePath: process.execPath }),
    backends: [{ id: "codex", backend: "codex", label: "Codex", resumeQualified }],
  });
}
function create(s: ConversationService): string { return s.execute(req("create", { backendId: "codex", title: "Test" })).conversationId; }
async function done(s: ConversationService, cmd: Command): Promise<Command> {
  return waitFor(() => { const c = s.store.command(cmd.requestId); return ["completed", "failed", "uncertain"].includes(c.state) && c; }, 10000);
}
function history(s: ConversationService, c: string): Envelope[] {
  const events: Envelope[] = [];
  while (true) {
    const next = s.store.history(c, events.at(-1)?.seq ?? 0);
    events.push(...next);
    if (next.length < 500) return events;
  }
}

test("the first question precedes the brief and a generic agent title cannot replace it", async t => {
  const s = fixture(); t.after(() => s.close());
  const c = s.execute(req("create", { backendId: "codex", title: "New conversation" })).conversationId;
  const question = "Compare callback gaps SCENARIO:echo SCENARIO:generic";
  await done(s, s.execute(req("submit", input(question), c)));
  const echo = history(s, c).flatMap(e => e.event.t === "text" ? [e.event.delta] : []).join("");
  const prompt = JSON.parse(echo).prompt;
  assert.ok(prompt.startsWith(`Conversation topic: ${JSON.stringify({ request: question })}\n\n<zotero-panel-brief>`));
  assert.ok(prompt.endsWith(question));
  assert.equal(s.store.get(c).title, question);
  assert.deepEqual(history(s, c).flatMap(e => e.event.t === "session_title" ? [e.event.title] : []), [question]);
  await done(s, s.execute(req("submit", input("SCENARIO:title"), c)));
  assert.equal(s.store.get(c).title, "Mock agent's summary title");
  const oldTitle = "Zotero Library Research Assistant";
  s.store.save({ ...s.store.get(c), title: oldTitle });
  assert.equal(s.store.list()[0]!.title, question);
  assert.equal(s.store.get(c).title, question);
  s.execute(req("rename", { title: oldTitle }, c));
  assert.equal(s.store.get(c).title, oldTitle);
});

test("updated briefs reach existing native chats once, including legacy records", async t => {
  const dir = tempDir("remote-brief-");
  let s = fixture(dir); t.after(() => s.close());
  const c = create(s);
  const echo = async () => {
    const after = history(s, c).at(-1)?.seq ?? 0;
    assert.equal((await done(s, s.execute(req("submit", input("SCENARIO:echo"), c)))).state, "completed");
    return history(s, c).filter(e => e.seq > after).flatMap(e => e.event.t === "text" ? [e.event.delta] : []).join("");
  };
  assert.match(await echo(), /remote test/);
  const native = s.store.get(c).nativeSessionId;
  assert.doesNotMatch(await echo(), /zotero-panel-brief/);
  await s.close(); s = fixture(dir, true, "Use EPUB and HTML passage citations.");
  assert.match(await echo(), /Use EPUB and HTML passage citations/);
  assert.equal(s.store.get(c).nativeSessionId, native);
  assert.doesNotMatch(await echo(), /zotero-panel-brief/);
  await s.close(); s = fixture(dir, true, "Use EPUB and HTML passage citations.");
  assert.doesNotMatch(await echo(), /zotero-panel-brief/, "unchanged brief stays delivered across restarts");
  s.store.save({ ...s.store.get(c), briefHash: undefined });
  assert.match(await echo(), /Use EPUB and HTML passage citations/, "pre-upgrade records refresh too");
});

test("paper scope survives service restart and another client; legacy chats stay library chats", async t => {
  const dir = tempDir("remote-scopes-");
  let s = fixture(dir); t.after(() => s.close());
  const scope = { kind: "paper", library: { kind: "user", id: "42" }, itemKey: "PAPER001", attachmentKey: "ATT00001", label: "Paper A" };
  const c = s.execute(req("create", { backendId: "codex", title: "Paper A", scope })).conversationId;
  await done(s, s.execute(req("submit", input("SCENARIO:echo"), c)));
  const native = s.store.get(c).nativeSessionId;
  await s.close(); s = fixture(dir);
  assert.deepEqual(savedConversation(s.store.get(c)).scope, scope);
  await done(s, s.execute(req("submit", { ...input("SCENARIO:echo"), clientId: "mac-b",
    context: [{ library: { kind: "user", id: "42" }, itemKey: "PAPER002" }] }, c)));
  assert.equal(s.store.get(c).nativeSessionId, native);
  const responses = history(s, c).flatMap(e => e.event.t === "text" ? [e.event.delta] : []).join("");
  assert.match(responses, /zotero-chat-scope/);
  assert.match(responses, /PAPER001/);
  assert.deepEqual(s.store.get(c).scope, scope, "submitted extra context does not rebind the subject");
  const legacy = create(s);
  s.store.save({ ...s.store.get(legacy), scope: undefined });
  await done(s, s.execute(req("submit", { ...input("SCENARIO:echo"), context: [{ library: { kind: "user", id: "42" }, itemKey: "PAPER001" }] }, legacy)));
  assert.deepEqual(savedConversation(s.store.get(legacy)).scope, { kind: "library" });
  assert.match(history(s, legacy).flatMap(e => e.event.t === "text" ? [e.event.delta] : []).join(""), /\\?"kind\\?":\\?"library\\?"/);
});

test("remote scope rejects local IDs, wrong accounts, malformed papers and attempts to change scope", async t => {
  const s = fixture(); t.after(() => s.close());
  const createWith = (scope: unknown) => s.execute(req("create", { backendId: "codex", title: "Test", scope }));
  assert.throws(() => createWith({ kind: "library", library: { kind: "local", id: "1" } }), /stable/);
  assert.throws(() => createWith({ kind: "library", library: { kind: "user", id: "99" } }), /account/);
  assert.throws(() => createWith({ kind: "paper", library: { kind: "user", id: "42" }, label: "Paper", itemKey: "bad" }), /key/);
  const c = create(s);
  assert.deepEqual(s.store.get(c).scope, { kind: "library" }, "old clients create library chats");
  assert.throws(() => s.execute(req("settings", { scope: { kind: "library" } }, c)), /Unknown field/);
  assert.throws(() => s.execute(req("submit", { ...input("hello"), scope: { kind: "library" } }, c)), /Unknown field/);
});

test("acceptance is durable, repeated sends deduplicate and competing sends are busy", async t => {
  const s = fixture(); t.after(() => s.close());
  const c = create(s);
  const send = req("submit", input("SCENARIO:slow"), c);
  const cmd = s.execute(send);
  assert.equal(cmd.state, "accepted");
  assert.equal(s.store.history(c)[0]?.event.t, "user");
  assert.equal(s.execute({ ...send, args: { imageAssetIds: [], context: [], text: "SCENARIO:slow", clientId: "mac-a" } }).requestId, cmd.requestId);
  assert.throws(() => s.execute({ ...send, args: input("different") }), /different payload/);
  assert.throws(() => s.execute(req("submit", input("competing"), c)), /busy/);
  await waitFor(() => s.store.history(c).some(e => e.event.t === "text"));
  s.execute(req("cancel", { turnRequestId: cmd.requestId }, c));
  await done(s, cmd);
  assert.equal(history(s, c).filter(e => e.event.t === "user").length, 1);
  assert.ok(history(s, c).some(e => e.event.t === "turn_end" && e.event.stop === "cancelled"));
  assert.equal(s.execute(send).state, "completed");
});

test("different conversations run independently; no client is required for persistence", async t => {
  const s = fixture(); t.after(() => s.close());
  const a = create(s), b = create(s);
  const slow = s.execute(req("submit", input("SCENARIO:permit"), a));
  const fast = s.execute(req("submit", input("hi"), b));
  await done(s, fast);
  await waitFor(() => s.store.permissions(a).some(p => p.state === "pending"));
  assert.equal(s.store.command(slow.requestId).state, "running");
  const p = s.store.permissions(a)[0]!;
  const answer = req("permission", { permissionId: p.id, optionId: "reject" }, a);
  s.execute(answer);
  assert.throws(() => s.execute(req("permission", { permissionId: p.id, optionId: "allow" }, a)), /stale/);
  assert.equal(s.execute(answer).state, "completed");
  await done(s, slow);
  assert.equal(s.store.permissions(a)[0]!.state, "resolved");
  assert.ok(history(s, a).some(e => e.event.t === "text" && e.event.delta.includes("permission:reject")));
});

test("restart loads recorded native identity, preserves history, and namespaces repeated tool IDs", async t => {
  const dir = tempDir("remote-restart-");
  let s = fixture(dir); t.after(() => s.close());
  const c = create(s);
  await done(s, s.execute(req("submit", input("SCENARIO:tool"), c)));
  const native = s.store.get(c).nativeSessionId;
  const before = history(s, c);
  await s.close(); s = fixture(dir);
  await done(s, s.execute(req("submit", input("SCENARIO:tool"), c)));
  assert.equal(s.store.get(c).nativeSessionId, native);
  const all = history(s, c);
  assert.deepEqual(all.slice(0, before.length), before);
  assert.equal(JSON.stringify(all).includes("REPLAYED"), false);
  assert.equal(new Set(all.filter(e => e.event.t === "tool").map(e => (e.event as { id: string }).id)).size, 4);
  assert.deepEqual(all.map(e => e.seq), all.map((_, i) => i + 1));
});

test("missing native session and unqualified backend never fall back to a new session", async t => {
  const s = fixture(); t.after(() => s.close());
  const c = create(s);
  s.store.save({ ...s.store.get(c), nativeSessionId: "missing-native" });
  const result = await done(s, s.execute(req("submit", input("hello"), c)));
  assert.equal(result.state, "failed");
  assert.equal(s.store.get(c).status, "resume_error");
  assert.equal(s.store.get(c).nativeSessionId, "missing-native");
  assert.ok(history(s, c).length > 1);
  const unqualified = fixture(undefined, false); t.after(() => unqualified.close());
  const u = create(unqualified);
  unqualified.store.save({ ...unqualified.store.get(u), nativeSessionId: "mock-1" });
  const refused = await done(unqualified, unqualified.execute(req("submit", input("hello"), u)));
  assert.match(String(refused.result), /not qualified/);
});

test("backend death retains partial output and marks external outcome uncertain", async t => {
  const s = fixture(); t.after(() => s.close());
  const c = create(s);
  const result = await done(s, s.execute(req("submit", input("SCENARIO:crash"), c)));
  assert.equal(result.state, "uncertain");
  assert.equal(s.store.get(c).status, "uncertain");
  assert.ok(history(s, c).some(e => e.event.t === "text" && e.event.delta === "about to "));
});

test("startup recovery expires approvals and marks accepted work uncertain without executing it", async t => {
  const dir = tempDir("remote-recovery-");
  const store = new Store(join(dir, "conversations.sqlite"));
  const c: Conversation = { id: "conversation", backendId: "codex", backend: "codex", title: "Interrupted", createdAt: 1, updatedAt: 1, status: "running", activeRequest: "accepted" };
  store.save(c);
  store.accept({ requestId: "accepted", conversationId: c.id, operation: "submit", state: "accepted" }, {});
  store.append(c.id, { t: "turn_start", turn: "turn:accepted" });
  store.permission(c.id, { t: "permission", turn: "turn:accepted", id: "p", rawId: "p", requestId: "accepted", title: "Write", kind: "edit", options: [], state: "pending" });
  store.close();
  const s = fixture(dir); t.after(() => s.close());
  assert.equal(s.store.command("accepted").state, "uncertain");
  assert.equal(s.store.get(c.id).activeRequest, undefined);
  assert.equal(s.store.permissions(c.id)[0]?.state, "expired");
  assert.equal(s.store.get(c.id).nativeSessionId, undefined);
  assert.ok(history(s, c.id).some(e => e.event.t === "turn_end"));
});

test("HTTP clients disconnect/reconnect using ordered cursors, with auth and validation", async t => {
  const s = fixture();
  const gateway = await startTestGateway(s);
  t.after(async () => { await gateway.close(); await s.close(); });
  const base = `${gateway.url}/v1`;
  const headers = { "X-Test-Login": TEST_USER, "Content-Type": "application/json" };
  assert.equal((await fetch(`${base}/health`)).status, 401);
  assert.equal((await fetch(`${base}/health`, { headers: { ...headers, Origin: "https://evil.invalid" } })).status, 403);
  assert.equal((await fetch(`${base}/backends/codex/catalog`)).status, 401);
  const catalogResponse = await fetch(`${base}/backends/codex/catalog`, { headers });
  assert.equal(catalogResponse.status, 200);
  assert.ok((await catalogResponse.json()).models.length);
  assert.equal(s.store.list().length, 0);
  assert.equal((await fetch(`${base}/backends/missing/catalog`, { headers })).status, 400);
  const post = async (value: unknown) => { const r = await fetch(`${base}/commands`, { method: "POST", headers, body: JSON.stringify(value) }); assert.equal(r.status, 200); return r.json() as Promise<Command>; };
  const c = (await post(req("create", { backendId: "codex", title: "Two clients" }))).conversationId;
  const cmd = await post(req("submit", input("SCENARIO:slow"), c));
  // Client A discards its connection. With no subscribed clients, the process keeps streaming.
  await waitFor(() => s.store.history(c).filter(e => e.event.t === "text").length > 4);
  const seen: Envelope[] = [];
  let cursor = 0;
  const poll = async () => {
    const response = await fetch(`${base}/conversations/${c}/history?after=${cursor}`, { headers });
    const page = await response.json() as { cursor: number; events: Envelope[] };
    seen.push(...page.events); cursor = page.cursor;
  };
  await poll(); await poll();
  await post(req("cancel", { turnRequestId: cmd.requestId }, c));
  await done(s, cmd); await poll();
  assert.deepEqual(seen, history(s, c));
  assert.equal(new Set(seen.map(e => e.eventId)).size, seen.length);
  assert.equal((await fetch(`${base}/conversations/${c}/history?after=-1`, { headers })).status, 400);
  const malformed = await fetch(`${base}/commands`, { method: "POST", headers, body: JSON.stringify(req("submit", { ...input("x"), cwd: "/tmp/attack" }, c)) });
  assert.equal(malformed.status, 400);
});

test("portable identities and original image bytes survive backup/restore", async t => {
  const dir = tempDir("remote-backup-");
  const s = fixture(dir);
  const c = create(s);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64");
  const asset = s.assets.put(png, "image/png");
  const context = [{ library: { kind: "group", id: "54321" }, attachmentKey: "ABCD1234", pageIndex: 7, pageLabel: "iv", selectedText: "A new unsynchronized selection", imageAssetId: asset.id }];
  const send = req("submit", { ...input("hi"), context, imageAssetIds: [asset.id] }, c);
  await done(s, s.execute(send));
  assert.deepEqual(history(s, c)[0]?.submission?.context, context);
  assert.throws(() => submission({ ...input("x"), context: [{ libraryID: 1 }] }), /Unknown field/);
  assert.throws(() => s.execute(req("submit", { ...input("x"), context: [{ library: { kind: "user", id: "99" } }] }, c)), /server account/);
  assert.throws(() => s.assets.get("../../etc/passwd"), /Invalid ID/);
  await s.close();
  const restored = tempDir("remote-restore-");
  cpSync(dir, restored, { recursive: true });
  const r = fixture(restored); t.after(() => r.close());
  assert.deepEqual(r.assets.get(asset.id).bytes, png);
  assert.match(readFileSync(join(restored, "archives", `${c}.jsonl`), "utf8"), /agent_message_chunk/);
  assert.equal(r.execute(send).state, "completed");
  assert.deepEqual(history(r, c)[0]?.submission?.context, context);
});

// Exercise the existing Chat controller through the actual HTTP adapter, not a substitute UI.
import { RemoteClient, RemoteSession, savedConversation } from "../../src/remote/client.ts";
import { Chat } from "../../src/ui/chat.ts";
import { env } from "../../src/ui/dom.ts";
import { withDefaults } from "../../src/zotero/defaults.ts";
import type { PanelHost } from "../../src/types.ts";
import { remoteHost } from "../../src/zotero/remote.ts";
env.win = globalThis as never;

test("delete removes shared history, approvals and archives durably without recreating old requests", async t => {
  const dir = tempDir("remote-delete-");
  let s = fixture(dir); t.after(() => s.close());
  const creation = req("create", { backendId: "codex", title: "private title" });
  const c = s.execute(creation).conversationId;
  const send = req("submit", input("SCENARIO:permit"), c);
  const running = s.execute(send);
  await waitFor(() => s.store.permissions(c).some(p => p.state === "pending"));
  const p = s.store.permissions(c)[0]!;
  s.execute(req("permission", { permissionId: p.id, optionId: "reject" }, c));
  await done(s, running);
  const archive = join(dir, "archives", `${c}.jsonl`);
  assert.ok(existsSync(archive));
  const artifact = join(dir, "workspaces", c, "research.txt");
  writeFileSync(artifact, "keep my work");
  const other = create(s);
  const deletion = req("delete", {}, c);
  const command = s.execute(deletion);
  assert.equal(command.state, "accepted");
  assert.throws(() => s.execute(req("submit", input("too late"), c)), /being deleted/);
  assert.throws(() => s.execute(req("rename", { title: "too late" }, c)), /being deleted/);
  assert.equal((await done(s, command)).state, "completed");
  assert.equal(existsSync(archive), false);
  assert.equal(readFileSync(artifact, "utf8"), "keep my work");
  assert.throws(() => s.store.history(c), /not found/);
  assert.deepEqual(s.store.permissions(c), []);
  assert.equal(s.store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE conversation=?").get(c)!.n, 0);
  const receipts = JSON.stringify(s.store.db.prepare("SELECT * FROM commands WHERE json_extract(json,'$.conversationId')=?").all(c));
  assert.doesNotMatch(receipts, /private title|SCENARIO:permit/);
  assert.equal(s.execute(send).state, "failed");
  assert.equal(s.execute(creation).result, "Conversation deleted");
  assert.throws(() => s.execute({ ...send, args: input("different") }), /different payload/);
  assert.equal((await done(s, s.execute(req("submit", input("still works"), other)))).state, "completed");
  await s.close(); s = fixture(dir);
  assert.deepEqual(s.store.list().map(c => c.id), [other]);
  assert.equal(s.execute(deletion).state, "completed", "lost deletion response stays retryable after restart");
  assert.equal(s.execute(creation).state, "failed", "old create retries cannot resurrect the chat");
});

test("busy and malformed deletion requests leave the conversation intact", async t => {
  const s = fixture(); t.after(() => s.close());
  const c = create(s);
  assert.throws(() => s.execute(req("delete", { force: true }, c)), /Unknown field/);
  const turn = s.execute(req("submit", input("SCENARIO:permit"), c));
  assert.throws(() => s.execute(req("delete", {}, c)), /Stop it/);
  await waitFor(() => s.store.permissions(c).some(p => p.state === "pending"));
  assert.throws(() => s.execute(req("delete", {}, c)), /Stop it/);
  s.execute(req("cancel", { turnRequestId: turn.requestId }, c));
  await done(s, turn);
  assert.equal((await done(s, s.execute(req("delete", {}, c)))).state, "completed");
});

test("failed archive cleanup keeps history and allows an explicit deletion retry", async t => {
  const dir = tempDir("remote-delete-failure-");
  const s = fixture(dir); t.after(() => s.close());
  const c = create(s);
  const archive = join(dir, "archives", `${c}.jsonl`);
  mkdirSync(archive, { recursive: true }); // A directory cannot be unlinked as an archive file.
  const failed = await done(s, s.execute(req("delete", {}, c)));
  assert.equal(failed.state, "uncertain");
  assert.equal(s.store.get(c).activeRequest, undefined);
  rmSync(archive, { recursive: true });
  assert.equal((await done(s, s.execute(req("delete", {}, c)))).state, "completed");
});

test("interrupted deletion is recoverable without automatically deleting on restart", async t => {
  const dir = tempDir("remote-delete-recover-");
  let s = fixture(dir); t.after(() => s.close());
  const c = create(s);
  const deletion = req("delete", {}, c);
  s.store.transaction(() => {
    s.store.accept({ requestId: deletion.requestId, conversationId: c, operation: "delete", state: "accepted" }, deletion);
    s.store.save({ ...s.store.get(c), activeRequest: deletion.requestId, status: "running" });
  });
  await s.close(); s = fixture(dir);
  assert.equal(s.execute(deletion).state, "uncertain");
  assert.equal(s.store.get(c).activeRequest, undefined);
  assert.equal((await done(s, s.execute(req("delete", {}, c)))).state, "completed");
});

test("Zotero remote delete removes the HTTP history and other clients stop polling the missing chat", async t => {
  const s = fixture();
  const gateway = await startTestGateway(s);
  const client = new RemoteClient(gateway.url, gateway.authenticatedFetch);
  const c = create(s);
  const session = new RemoteSession(client, s.store.get(c));
  t.after(async () => { await session.close(); await gateway.close(); await s.close(); });
  const events: import("../../src/types.ts").ChatEvent[] = [];
  session.on(e => events.push(e));
  await session.refresh();
  const local = { getSettings: () => withDefaults({ connection: { mode: "remote", url: gateway.url, backendId: "codex" } }) } as PanelHost;
  let dropped = false;
  const fetcher: typeof fetch = async (url, init) => {
    const response = await gateway.authenticatedFetch(url, init);
    if (!dropped && init?.body && JSON.parse(String(init.body)).operation === "delete") {
      dropped = true;
      throw new Error("Deletion response lost after acceptance");
    }
    return response;
  };
  const win = { fetch: fetcher, crypto, setTimeout, clearTimeout, Headers, AbortController };
  const host = remoteHost(local, win);
  await host.deleteSession(c);
  assert.equal(dropped, true);
  assert.deepEqual(await host.sessions(), []);
  await assert.rejects(client.history(c), /not found/);
  await session.refresh();
  assert.equal(events.filter(e => e.t === "notice" && e.message.includes("was deleted")).length, 1);
  const before = events.length;
  await session.refresh();
  assert.equal(events.length, before, "404 is terminal, not an endless reconnect loop");
  await assert.rejects(session.submit(input("do not revive")), /closed or deleted/);
});

test("two existing Chat controllers share a server session; leaving detaches without cancellation or local writes", async t => {
  const s = fixture();
  const gateway = await startTestGateway(s);
  const url = gateway.url;
  const chats: Chat[] = [];
  let localWrites = 0;
  t.after(async () => { await Promise.all(chats.map(c => c.dispose())); await gateway.close(); await s.close(); });
  function chat() {
    const client = new RemoteClient(url, gateway.authenticatedFetch);
    const cursors = new Map<string, number>();
    const host = {
      getSettings: () => withDefaults({ backend: "pi" }), // Global preference must not select the resumed backend.
      remote: {
        async start(id?: string) {
          const c = id ? await client.request<Conversation>(`/conversations/${id}`) : (await client.command("create", { backendId: "codex", title: "Shared" })).result as Conversation;
          return { session: new RemoteSession(client, c, cursors.get(c.id) ?? 0), saved: savedConversation(c) };
        },
        async submit(session: RemoteSession, text: string) { await session.submit(input(text)); },
      },
      async loadEvents(id: string) { const page = await client.readAll(id); cursors.set(id, page.cursor); return page.events.map(e => e.event); },
      async appendEvent() { localWrites++; },
    } as unknown as PanelHost;
    const c = new Chat({ host, onChange() {}, blockReason: () => null, turnEnded() {}, setupFailed() {}, sessionChanged() {}, expand: async t => t, shownChanged() {} });
    chats.push(c); return c;
  }
  const a = chat();
  await a.send("SCENARIO:permit", []);
  const saved = a.saved!;
  assert.equal(a.backend, "codex");
  await waitFor(() => s.store.permissions(saved.id).some(p => p.state === "pending"));
  await a.dispose();
  assert.equal(s.store.get(saved.id).status, "running");
  const b = chat();
  await b.load(saved);
  assert.equal(b.busy, true);
  const p = s.store.permissions(saved.id)[0]!;
  b.answerPermission(p.turn, p.id, "allow");
  await waitFor(() => !b.busy);
  assert.match(JSON.stringify(b.tr), /permission:allow/);
  assert.equal(b.backend, "codex");
  const reopened = chat();
  await reopened.load(saved);
  assert.deepEqual(reopened.tr, b.tr);
  assert.equal(new Set(b.tr.messages.map(m => m.id)).size, b.tr.messages.length, "the DOM feed keys user and assistant messages by globally distinct IDs");
  assert.equal(localWrites, 0);
  assert.equal(history(s, saved.id).filter(e => e.event.t === "user").length, 1);
});

test("cancel while starting is durable; settings stay on the conversation and idle unload is distinct", async t => {
  const s = fixture(); t.after(() => s.close());
  const c = create(s);
  const send = s.execute(req("submit", input("should not run"), c));
  s.execute(req("cancel", { turnRequestId: send.requestId }, c));
  await done(s, send);
  assert.equal(history(s, c).some(e => e.event.t === "text"), false);
  assert.ok(history(s, c).some(e => e.event.t === "turn_end" && e.event.stop === "cancelled"));
  await done(s, s.execute(req("settings", { model: "gpt-6-luna", mode: "read-only", effort: "low" }, c)));
  const native = s.store.get(c).nativeSessionId;
  await done(s, s.execute(req("unload", {}, c)));
  await done(s, s.execute(req("submit", input("hello again"), c)));
  assert.equal(s.store.get(c).nativeSessionId, native);
  assert.equal(s.store.get(c).model, "gpt-6-luna");
  assert.equal(s.store.get(c).mode, "read-only");
  const error = await done(s, s.execute(req("submit", input("SCENARIO:error"), c)));
  assert.equal(error.state, "failed");
});

test("a response lost after acceptance retries the identical request without duplicating a turn", async t => {
  const s = fixture(); t.after(() => s.close());
  const c = create(s);
  let dropped = false;
  const client = new RemoteClient("https://server.example", (async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const cmd = s.execute(body);
    if (!dropped) { dropped = true; throw new Error("connection reset after commit"); }
    return new Response(JSON.stringify(cmd), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch);
  const cmd = await client.command("submit", input("hello"), c);
  await done(s, cmd);
  assert.equal(history(s, c).filter(e => e.event.t === "user").length, 1);
});

test("qualified registration still requires the live ACP loadSession capability", async () => {
  const rt = createRuntime({ spawner: hermeticSpawner({ MOCK_VARIANT: "codex", MOCK_LOAD_CAPABILITY: "0" }), bridgeDir: fakeBridgeDir(), nodePath: process.execPath });
  await assert.rejects(rt.start({ backend: "codex", cwd: tempDir(), brief: "", resumeSessionId: "mock-1", requireLoadSession: true }), /does not advertise/);
});

test("a remote branch preserves the prefix across pages and restarts, seeding a new session just once", async t => {
  const dir = tempDir("remote-branch-");
  let s = fixture(dir);
  t.after(() => s.close());
  const id = create(s);
  s.store.transaction(() => {
    for (let i = 0; i < 501; i++) s.store.append(id, { t: "notice", message: "old notice", level: "info" });
  });
  const first = await done(s, s.execute(req("submit", input("retained question"), id)));
  const prefix = history(s, id);
  const last = await done(s, s.execute(req("submit", input("discarded question"), id)));
  const args = { turn: "turn:" + first.requestId, title: "Branch", lastUser: "user:" + last.requestId, rewind: false };
  const command = req("branch", args, id);
  const branch = s.execute(command);
  assert.deepEqual(s.execute(command), branch);
  const copy = branch.conversationId;
  assert.notEqual(copy, id);
  assert.equal(s.store.get(copy).nativeSessionId, undefined);
  assert.equal(s.store.list().length, 2);
  assert.deepEqual(history(s, copy).map(e => [e.event, e.submission]), prefix.map(e => [e.event, e.submission]));
  assert.ok(history(s, copy).every(e => e.conversationId === copy));
  await s.close();
  s = fixture(dir);
  const ask = async () => {
    await done(s, s.execute(req("submit", input("SCENARIO:echo follow-up"), copy)));
    const e = history(s, copy).map(row => row.event).findLast(e => e.t === "text")!;
    return JSON.parse(e.delta).prompt;
  };
  const prompt = await ask();
  assert.match(prompt, /retained question/);
  assert.doesNotMatch(prompt, /discarded question|old notice/);
  assert.equal(s.store.get(copy).branchThrough, undefined);
  assert.doesNotMatch(await ask(), /retained question/);
});

test("remote rewind rejects stale and invalid selections, then deletes only the source via HTTP", async t => {
  const s = fixture();
  const gateway = await startTestGateway(s);
  t.after(async () => { await gateway.close(); await s.close(); });
  const local = { getSettings: () => withDefaults({ connection: { mode: "remote", url: gateway.url, backendId: "codex" } }) } as PanelHost;
  const host = remoteHost(local, { fetch: gateway.authenticatedFetch, crypto, setTimeout, clearTimeout, Headers, AbortController });
  const id = create(s);
  const first = await done(s, s.execute(req("submit", input("keep"), id)));
  const last = await done(s, s.execute(req("submit", input("omit"), id)));
  const args = { turn: "turn:" + first.requestId, title: "Rewound", lastUser: "user:" + last.requestId, rewind: true };
  await assert.rejects(host.branchSession(id, { ...args, lastUser: "user:" + first.requestId }), /changed/);
  await assert.rejects(host.branchSession(id, { ...args, turn: "missing" }), /not found/);
  assert.deepEqual(s.store.list().map(c => c.id), [id]);
  const copy = await host.branchSession(id, args);
  assert.notEqual(copy.id, id);
  assert.deepEqual(s.store.list().map(c => c.id), [copy.id]);
  assert.equal(s.store.get(copy.id).nativeSessionId, undefined);
  assert.deepEqual((await host.loadEvents(copy.id)).filter(e => e.t === "user").map(e => e.text), ["keep"]);
});

test("remote chat quotes survive history and reach the agent separately from Zotero selections", async t => {
  const s = fixture(); t.after(() => s.close());
  const c = create(s);
  const first = await done(s, s.execute(req("submit", input("A previous message"), c)));
  const quote = { messageId: "user:" + first.requestId, role: "user", text: "previous" };
  const args = { ...input("SCENARIO:echo Why?"), quotes: [quote],
    context: [{ library: { kind: "user", id: "42" }, selectedText: "from the PDF" }] };
  assert.throws(() => submission({ ...args, quotes: [{ ...quote, role: "system" }] }), /Invalid quote/);
  assert.throws(() => submission({ ...args, quotes: [{ ...quote, path: "a" }] }), /Unknown field/);
  const after = history(s, c).at(-1)!.seq;
  assert.equal((await done(s, s.execute(req("submit", args, c)))).state, "completed");
  const events = history(s, c).filter(e => e.seq > after).map(e => e.event);
  const sent = events.find(e => e.t === "user")!;
  assert.equal(sent.text, args.text);
  assert.deepEqual(sent.quotes, [quote]);
  const prompt = JSON.parse(events.flatMap(e => e.t === "text" ? [e.delta] : []).join("")).prompt;
  assert.match(prompt, /from the PDF.*<\/zotero-context>\n\nQuoted passages.*"text":"previous".*\n\nSCENARIO:echo Why\?$/s);
  assert.ok(!prompt.includes(quote.messageId));
});
