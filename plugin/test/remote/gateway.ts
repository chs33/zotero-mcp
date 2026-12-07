// Test-only stand-in for Tailscale Serve, forwarding to the real private listener.
// Never used by production. The HTTP gateway exposes only hermetic test services.
import { createServer, request } from "node:http";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpServer } from "../../service/http.ts";
import { prepareTailscaleSocket } from "../../service/tailscale.ts";
import type { ConversationService } from "../../service/service.ts";

export const TEST_USER = "owner@example.com";
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(r => server.close(() => r()));
}
export async function startTestGateway(service: ConversationService, options: { login?: string; origins?: string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "za-gateway-"));
  const socketPath = prepareTailscaleSocket(dir);
  const backend = createHttpServer(service, [TEST_USER], options.origins);
  await new Promise<void>(r => backend.listen(socketPath, r));
  const proxy = createServer((req, res) => {
    const headers = { ...req.headers };
    delete headers["tailscale-user-login"];
    const login = options.login ?? headers["x-test-login"];
    delete headers["x-test-login"];
    if (login) headers["tailscale-user-login"] = login;
    const upstream = request({ socketPath, path: req.url, method: req.method, headers }, reply => {
      res.writeHead(reply.statusCode!, reply.headers); reply.pipe(res);
    });
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>(r => proxy.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
  const authenticatedFetch: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers); headers.set("X-Test-Login", TEST_USER);
    return fetch(input, { ...init, headers });
  };
  return { url, authenticatedFetch, async close() {
    await close(proxy); await close(backend); rmSync(dir, { recursive: true, force: true });
  } };
}
