import { mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createRuntime } from "../src/agent/runtime.ts";
import { prepareWorkspace } from "../src/agent/workspace.ts";
import { createNodeSpawner } from "./node-spawner.ts";
import { ConversationService } from "./service.ts";
import { createHttpServer } from "./http.ts";
import { REMOTE_BRIEF } from "./brief.ts";
import { prepareTailscaleSocket } from "./tailscale.ts";

const directory = resolve(process.env.ZOTERO_AGENT_DATA ?? "./remote-data");
const userLibraryId = process.env.ZOTERO_AGENT_USER_ID ?? "";
if (!/^\d+$/.test(userLibraryId)) throw new Error("Set ZOTERO_AGENT_USER_ID to your stable Zotero user ID");
const tailscaleUsers = (process.env.ZOTERO_AGENT_TAILSCALE_USERS ?? "").split(",").map(s => s.trim()).filter(Boolean);
const tailscaleIPs = (process.env.ZOTERO_AGENT_TAILSCALE_IPS ?? "").split(",").map(s => s.trim()).filter(Boolean);
if (!tailscaleUsers.length) throw new Error("Set ZOTERO_AGENT_TAILSCALE_USERS to the Tailscale login owning your clients");
process.umask(0o077);
mkdirSync(directory, { recursive: true, mode: 0o700 });
const tailscaleSocket = prepareTailscaleSocket(directory);
// Launch through start.sh (flock), including under systemd.
const spawner = createNodeSpawner({ baseEnv: Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)) });
const service = new ConversationService({ directory, userLibraryId,
  runtime: createRuntime({ spawner, bridgeDir: join(directory, "bridges"), nodePath: process.execPath }),
  backends: [{ id: "codex", backend: "codex", label: "Codex", resumeQualified: process.env.ZOTERO_AGENT_CODEX_RESUME_QUALIFIED === "1", options: { auth: "subscription" } },
    ...(process.env.ZOTERO_AGENT_CURSOR_ENABLED === "1" ? [{ id: "cursor", backend: "cursor" as const, label: "Cursor", resumeQualified: process.env.ZOTERO_AGENT_CURSOR_RESUME_QUALIFIED === "1", options: { auth: "subscription" as const } }] : [])],
  prepare: async cwd => { await prepareWorkspace(spawner, cwd); }, brief: REMOTE_BRIEF,
});
const origins = (process.env.ZOTERO_AGENT_ORIGINS ?? "").split(",").filter(Boolean);
const server = createHttpServer(service, tailscaleUsers, origins, tailscaleIPs);
server.on("error", e => { console.error(String(e)); process.exitCode = 1; void stop(); });
server.listen(tailscaleSocket, () => console.log(`Zotero Agent API v1 listening on ${tailscaleSocket} via Tailscale Serve`));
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
