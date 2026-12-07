// Opt-in live spike: no library writes, isolated workspace; starts real billable Codex or Cursor sessions.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createRuntime } from "../src/agent/runtime.ts";
import { BACKENDS } from "../src/agent/backends.ts";
import { createNodeSpawner } from "./node-spawner.ts";
import type { AgentSession, ChatEvent, Spawner } from "../src/types.ts";

if (process.env.ZOTERO_AGENT_LIVE !== "1") throw new Error("Set ZOTERO_AGENT_LIVE=1 to run a real backend qualification prompt");
const backend = process.env.ZOTERO_AGENT_QUALIFY_BACKEND ?? "codex";
if (backend !== "codex" && backend !== "cursor") throw new Error("Choose codex or cursor");
const mode = backend === "cursor" ? "ask" : "read-only";
const directory = process.env.ZOTERO_AGENT_QUALIFY_DIR ? resolve(process.env.ZOTERO_AGENT_QUALIFY_DIR) : mkdtempSync(join(tmpdir(), "zotero-agent-qualification-"));
const cwd = join(directory, "workspace");
mkdirSync(cwd, { recursive: true });
const nodeSpawner = createNodeSpawner();
const launches: { entry: string | undefined; codexOverride: string | null }[] = [];
const spawner: Spawner = { ...nodeSpawner, spawn(command, args, options) {
  launches.push({ entry: args[0], codexOverride: options.env.CODEX_PATH ?? null });
  return nodeSpawner.spawn(command, args, options);
} };
const rt = createRuntime({ spawner, bridgeDir: join(directory, "bridges"), nodePath: process.execPath, initTimeoutMs: 60_000 });
const nonce = `remember-${randomUUID()}`;
const report: Record<string, unknown> = { node: process.version, backend, bridge: backend === "codex" ? `${BACKENDS.codex.pkg}@${BACKENDS.codex.version}` : "native ACP", directory, passed: false };
let session: AgentSession | undefined;
const timer = setTimeout(() => { console.error("Qualification timed out"); void session?.close(); }, 180_000);
try {
  const env = await spawner.baseEnv();
  report.cliOnPath = (await spawner.run(backend === "cursor" ? "agent" : "codex", ["--version"], { env, timeoutMs: 10000 })).stdout.trim();
  session = await rt.start({ backend, cwd, brief: "Follow the user's instructions. Never use tools or write files during this test.", auth: "subscription", mode });
  session.on(ev => { if (ev.t === "permission" && !ev.resolved) session!.respondPermission(ev.id, null); });
  await session.prompt({ text: `Remember this exact token in this conversation: ${nonce}. Reply only ACK. Do not use any tools.` });
  report.launches = launches;
  try { report.bundledCodexVersion = JSON.parse(readFileSync(join(directory, "bridges", "node_modules", "@openai", "codex", "package.json"), "utf8")).version; } catch { /* native override or alternate package layout */ }
  const nativeSessionId = session.sessionId;
  report.nativeSessionId = nativeSessionId;
  await session.close(); session = undefined;
  session = await rt.start({ backend, cwd, brief: "", auth: "subscription", mode, resumeSessionId: nativeSessionId, requireLoadSession: true });
  const events: ChatEvent[] = [];
  session.on(ev => { events.push(ev); if (ev.t === "permission" && !ev.resolved) session!.respondPermission(ev.id, null); });
  await session.prompt({ text: "What exact token did I ask you to remember? Reply with only that token, without tools." });
  const answer = events.filter((e): e is Extract<ChatEvent, { t: "text" }> => e.t === "text").map(e => e.delta).join("");
  assert.ok(answer.includes(nonce), "Native context did not survive process restart");
  assert.equal(session.sessionId, nativeSessionId);
  report.passed = true;
  report.checks = ["create", "prompt", "stream", "process restart", "native session/load", "retained token"];
} catch (e) { report.error = String(e); process.exitCode = 1; }
finally {
  clearTimeout(timer);
  await session?.close();
  writeFileSync(join(directory, "qualification.json"), JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
}
