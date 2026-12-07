// The existing dev harness enforces data/profile/port isolation. This wrapper owns only its fake service.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationService } from "../service/service.ts";
import { startTestGateway, TEST_USER } from "../test/remote/gateway.ts";
import { createRuntime } from "../src/agent/runtime.ts";
import { cleanupTemp, fakeBridgeDir, fakeBin, hermeticSpawner } from "../test/agent/helpers.ts";
const directory = mkdtempSync(join(tmpdir(), "zotero-remote-gecko-"));
const cursorBin = fakeBin({ agent: `export MOCK_VARIANT=cursor
exec '${process.execPath}' '${join(process.cwd(), "test/mock-agent.mjs")}' "$@"` });
const service = new ConversationService({ directory, userLibraryId: "42", brief: "test", runtime: createRuntime({ spawner: hermeticSpawner({ MOCK_VARIANT: "codex" }, [cursorBin]), bridgeDir: fakeBridgeDir(), nodePath: process.execPath }), backends: [{ id: "codex", backend: "codex", label: "Codex", resumeQualified: true }, { id: "cursor", backend: "cursor", label: "Cursor", resumeQualified: true }] });
const gateway = await startTestGateway(service, { login: TEST_USER, origins: ["chrome://zotero"] });
const deniedGateway = await startTestGateway(service, { login: "other@example.com", origins: ["chrome://zotero"] });
try {
  const script = process.argv.includes("--auth-only") ? "test/zotero/remote-auth.js" : "test/zotero/remote.js";
  const child = spawn(process.execPath, ["scripts/dev.mjs", "--script", script, "--build", "--debug", "--timeout", "60"], { stdio: "inherit", env: { ...process.env, ZMC_REMOTE_URL: gateway.url, ZMC_REMOTE_DENIED_URL: deniedGateway.url } });
  process.exitCode = await new Promise(r => child.on("exit", code => r(code ?? 1)));
} finally { await gateway.close(); await deniedGateway.close(); await service.close(); cleanupTemp(); rmSync(directory, { recursive: true, force: true }); }
