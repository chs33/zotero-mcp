import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { ConversationService } from "./service.ts";
import { MAX_ASSET } from "./assets.ts";
import { ServiceError, id } from "./protocol.ts";

async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
  const length = Number(req.headers["content-length"]);
  if (length > limit) throw new ServiceError(413, "Body too large");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new ServiceError(413, "Body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function authorized(req: IncomingMessage, token: string): boolean {
  const actual = Buffer.from(req.headers.authorization ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
/** Polling is intentional: each history page is a durable cursor boundary; no live/replay race. */
export function createHttpServer(service: ConversationService, token: string, origins: string[] = []): Server {
  if (token.length < 32) throw new Error("Use an application token of at least 32 characters");
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", "application/json");
    try {
      const origin = req.headers.origin;
      if (origin && !origins.includes(origin)) throw new ServiceError(403, "Origin not allowed");
      if (origin) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); }
      if (req.method === "OPTIONS") {
        if (!origin) throw new ServiceError(403, "Missing origin");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        res.writeHead(204).end(); return;
      }
      if (!authorized(req, token)) throw new ServiceError(401, "Authentication required");
      const url = new URL(req.url ?? "/", "http://localhost");
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts[0] !== "v1") throw new ServiceError(404, "Unknown API version or route");
      let data: unknown;
      if (req.method === "GET") {
        if (url.pathname === "/v1/health") data = { version: 1, ok: true };
        else if (url.pathname === "/v1/backends") data = service.backends();
        else if (parts[1] === "backends" && parts.length === 4 && parts[3] === "catalog") data = await service.catalog(id(parts[2]));
        else if (url.pathname === "/v1/conversations") data = service.store.list();
        else if (parts[1] === "commands" && parts.length === 3) data = service.store.command(id(parts[2]));
        else if (parts[1] === "conversations" && parts.length === 3) data = service.store.get(id(parts[2]));
        else if (parts[1] === "conversations" && parts.length === 4 && parts[3] === "history") {
          const after = Number(url.searchParams.get("after") ?? "0");
          if (!Number.isSafeInteger(after) || after < 0) throw new ServiceError(400, "Invalid cursor");
          const conversationId = id(parts[2]);
          const events = service.store.history(conversationId, after);
          data = { events, cursor: events.at(-1)?.seq ?? after, conversation: service.store.get(conversationId), permissions: service.store.permissions(conversationId).filter(p => p.state === "pending") };
        } else if (parts[1] === "assets" && parts.length === 3) {
          const { asset, bytes } = service.assets.get(id(parts[2]));
          res.setHeader("Content-Type", asset.mime);
          res.setHeader("Content-Disposition", `attachment; filename="${asset.id}.${asset.mime === "image/png" ? "png" : "jpg"}"`);
          res.end(bytes); return;
        } else throw new ServiceError(404, "Unknown route");
      } else if (req.method === "POST" && url.pathname === "/v1/commands") {
        if (req.headers["content-type"] !== "application/json") throw new ServiceError(415, "Expected application/json");
        let json: unknown;
        try { json = JSON.parse((await body(req, 1024 * 1024)).toString("utf8")); }
        catch (e) { if (e instanceof ServiceError) throw e; throw new ServiceError(400, "Invalid JSON"); }
        data = service.execute(json);
      } else if (req.method === "POST" && url.pathname === "/v1/assets") {
        data = service.assets.put(await body(req, MAX_ASSET), req.headers["content-type"] ?? "");
      } else throw new ServiceError(404, "Unknown route");
      res.end(JSON.stringify(data));
    } catch (e) {
      res.statusCode = e instanceof ServiceError ? e.status : 500;
      res.end(JSON.stringify({ error: e instanceof ServiceError ? e.message : "Internal service error" }));
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.maxRequestsPerSocket = 100;
  return server;
}
