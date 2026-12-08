import assert from "node:assert/strict";
import { test } from "node:test";
import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { execFileSync } from "node:child_process";
import type { Server } from "node:http";
import { createHttpServer } from "../../service/http.ts";
import { prepareTailscaleSocket } from "../../service/tailscale.ts";
import type { ConversationService } from "../../service/service.ts";
import { RemoteClient } from "../../src/remote/client.ts";

const user = "owner@example.com";
const service = { execute: (body: unknown) => body } as ConversationService;
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
}
function unix(socketPath: string, headers: Record<string, string | string[]> = {}, method = "GET") {
  return new Promise<number>((resolve, reject) => {
    const req = request({ socketPath, path: method === "POST" ? "/v1/commands" : "/v1/health", method, headers }, res => {
      res.resume(); res.on("end", () => resolve(res.statusCode!));
    });
    req.on("error", reject);
    req.end(method === "POST" ? "{}" : undefined);
  });
}

test("Tailscale identity authenticates only allowlisted users on the private Unix listener", async t => {
  const dir = mkdtempSync(join(tmpdir(), "za-auth-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const socket = prepareTailscaleSocket(dir);
  assert.equal(statSync(join(dir, "tailscale")).mode & 0o777, 0o700);
  const server = createHttpServer(service, [user]);
  await new Promise<void>(r => server.listen(socket, r));
  t.after(() => close(server));
  assert.equal(await unix(socket), 401);
  assert.equal(await unix(socket, { Cookie: "Tailscale-User-Login=" + user }), 401);
  assert.equal(await unix(socket, { "Tailscale-User-Login": "other@example.com" }), 401);
  assert.equal(await unix(socket, { "Tailscale-User-Login": user + ".evil" }), 401);
  assert.equal(await unix(socket, { "Tailscale-User-Login": [user, "other@example.com"] }), 401);
  assert.equal(await unix(socket, { "Tailscale-User-Login": user }), 200);
  assert.equal(await unix(socket, { "Tailscale-User-Login": user, Origin: "https://evil.invalid" }), 403);
  assert.equal(await unix(socket, { "Tailscale-User-Login": user, "Content-Type": "application/json" }, "POST"), 200);
  assert.equal(await unix(socket, { "Tailscale-User-Login": "other@example.com", "Content-Type": "application/json" }, "POST"), 401);
  assert.equal(await unix(socket, { Authorization: "Bearer obsolete" }), 401);
  // Retired credentials cannot grant access; only the allowed identity matters.
  assert.equal(await unix(socket, { "Tailscale-User-Login": user, Authorization: "Bearer obsolete" }), 200);
});

test("TCP requests cannot authenticate, including forged identity and retired credentials", async t => {
  const server = createHttpServer(service, [user], [], ["100.64.0.1"]);
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => close(server));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/health`;
  assert.equal((await fetch(url, { headers: { "Tailscale-User-Login": user, "X-Forwarded-For": "100.64.0.1" } })).status, 401);
  assert.equal((await fetch(url, { headers: { Authorization: "Bearer obsolete" } })).status, 401);
});

test("tagged clients need an explicit exact device address from Serve on the Unix socket", async t => {
  const dir = mkdtempSync(join(tmpdir(), "za-device-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const socket = prepareTailscaleSocket(dir);
  const ip = "100.98.130.32", ipv6 = "fd7a:115c:a1e0::e239:8220";
  const server = createHttpServer(service, [user], [], [ip, ipv6]);
  await new Promise<void>(r => server.listen(socket, r));
  t.after(() => close(server));
  assert.equal(await unix(socket), 401);
  for (const address of [ip, ipv6, "fd7a:115c:a1e0:0:0:0:e239:8220"]) {
    assert.equal(await unix(socket, { "X-Forwarded-For": address }), 200);
  }
  for (const address of ["100.98.130.33", "127.0.0.1", "::1", `${ip}, 100.98.130.33`, `100.98.130.33, ${ip}`, `${ip}:443`]) {
    assert.equal(await unix(socket, { "X-Forwarded-For": address }), 401);
  }
  assert.equal(await unix(socket, { "X-Forwarded-For": [ip, ip] }), 401);
  assert.equal(await unix(socket, { "X-Forwarded-For": ip, "Tailscale-Funnel-Request": "?1" }), 401);
  assert.equal(await unix(socket, { "Tailscale-User-Login": user, "Tailscale-Funnel-Request": "?1" }), 401);
  assert.equal(await unix(socket, { "X-Forwarded-For": ip, Origin: "https://evil.invalid" }), 403);
  assert.equal(await unix(socket, { "X-Forwarded-For": ip, "Content-Type": "application/json" }, "POST"), 200);
  assert.equal(await unix(socket, { "Tailscale-User-Login": user }), 200);
});

test("device grants reject wildcards, network ranges, and non-Tailscale addresses", () => {
  for (const ip of ["*", "", "100.64.0.0/10", "100.63.255.255", "100.128.0.1", "127.0.0.1", "192.168.1.1", "::1", "2001:db8::1", "fd7a:115c:a1e1::1", "100.98.130.32,100.98.130.33"]) {
    assert.throws(() => createHttpServer(service, [user], [], [ip]), /exact Tailscale IP/);
  }
});

test("an allowlist is required and socket recovery preserves ordinary files", async t => {
  const dir = mkdtempSync(join(tmpdir(), "za-socket-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const socket = prepareTailscaleSocket(dir);
  assert.throws(() => createHttpServer(service, []), /Tailscale login/);
  assert.throws(() => createHttpServer(service, [" "]), /Tailscale login/);
  writeFileSync(socket, "preserve me");
  assert.throws(() => prepareTailscaleSocket(dir), /non-socket/);
  rmSync(socket);
  symlinkSync("missing", socket);
  assert.throws(() => prepareTailscaleSocket(dir), /non-socket/);
  rmSync(socket);
  chmodSync(join(dir, "tailscale"), 0o755);
  assert.throws(() => prepareTailscaleSocket(dir), /0700/);
  chmodSync(join(dir, "tailscale"), 0o700);
  chmodSync(dir, 0o777);
  assert.throws(() => prepareTailscaleSocket(dir), /data directory/);
});

test("a socket left by an exited process can be recreated on restart", async t => {
  const dir = mkdtempSync(join(tmpdir(), "za-stale-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const socket = prepareTailscaleSocket(dir);
  execFileSync(process.execPath, ["-e", "require('node:net').createServer().listen(process.argv[1], () => process.exit(0))", socket]);
  assert.equal(statSync(socket).isSocket(), true);
  assert.equal(prepareTailscaleSocket(dir), socket);
  const server = createHttpServer(service, [user]);
  await new Promise<void>(r => server.listen(socket, r));
  try { assert.equal(await unix(socket, { "Tailscale-User-Login": user }), 200); }
  finally { await close(server); }
});

test("client never sends application credentials and preserves content headers", async () => {
  const seen: RequestInit[] = [];
  const fetcher: typeof fetch = async (_url, init) => {
    seen.push(init!);
    return new Response('{"ok":true}', { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const client = new RemoteClient("https://server.example", fetcher);
  await client.request("/health");
  assert.equal(new Headers(seen[0]!.headers).has("Authorization"), false);
  assert.equal(seen[0]!.credentials, "omit");
  assert.equal(seen[0]!.redirect, "error");
  await client.request("/commands", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer obsolete" }, body: "{}" });
  assert.equal(new Headers(seen[1]!.headers).has("Authorization"), false);
  assert.equal(new Headers(seen[1]!.headers).get("Content-Type"), "application/json");
});
