import { readFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createRuntime } from "../src/agent/runtime.ts";
import { prepareWorkspace } from "../src/agent/workspace.ts";
import { createNodeSpawner } from "./node-spawner.ts";
import { ConversationService } from "./service.ts";
import { createHttpServer } from "./http.ts";
import { REMOTE_BRIEF } from "./brief.ts";

const directory = resolve(process.env.ZOTERO_AGENT_DATA ?? "./remote-data");
const tokenFile = process.env.ZOTERO_AGENT_TOKEN_FILE;
if (!tokenFile) throw new Error("Set ZOTERO_AGENT_TOKEN_FILE to a private file containing the application token");
const token = readFileSync(tokenFile, "utf8").trim();
if (token.length < 32) throw new Error("Application token must be at least 32 characters");
const userLibraryId = process.env.ZOTERO_AGENT_USER_ID ?? "";
if (!/^\d+$/.test(userLibraryId)) throw new Error("Set ZOTERO_AGENT_USER_ID to your stable Zotero user ID");
const host = process.env.ZOTERO_AGENT_HOST ?? "127.0.0.1";
if (host === "0.0.0.0" || host === "::") throw new Error("Use loopback or an explicit private interface address, not a wildcard listener");
const port = Number(process.env.ZOTERO_AGENT_PORT ?? 8765);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
process.umask(0o077);
mkdirSync(directory, { recursive: true, mode: 0o700 });
// Launch through start.sh (flock), including under systemd.
const spawner = createNodeSpawner({ baseEnv: Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)) });
const service = new ConversationService({ directory, userLibraryId,
  runtime: createRuntime({ spawner, bridgeDir: join(directory, "bridges"), nodePath: process.execPath }),
  backends: [{ id: "codex", backend: "codex", label: "Codex", resumeQualified: process.env.ZOTERO_AGENT_CODEX_RESUME_QUALIFIED === "1", options: { auth: "subscription" } },
    ...(process.env.ZOTERO_AGENT_CURSOR_ENABLED === "1" ? [{ id: "cursor", backend: "cursor" as const, label: "Cursor", resumeQualified: process.env.ZOTERO_AGENT_CURSOR_RESUME_QUALIFIED === "1", options: { auth: "subscription" as const } }] : [])],
  prepare: async cwd => { await prepareWorkspace(spawner, cwd); }, brief: REMOTE_BRIEF,
});
const server = createHttpServer(service, token, (process.env.ZOTERO_AGENT_ORIGINS ?? "").split(",").filter(Boolean));
server.on("error", e => { console.error(String(e)); process.exitCode = 1; void stop(); });
server.listen(port, host, () => console.log(`Zotero Agent API v1 listening on ${host}:${port}`));
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  server.closeAllConnections();
  await service.close();
}
process.on("SIGTERM", () => { void stop(); });
process.on("SIGINT", () => { void stop(); });
