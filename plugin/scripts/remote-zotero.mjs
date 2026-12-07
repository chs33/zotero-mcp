// The existing dev harness enforces data/profile/port isolation. This wrapper owns only its fake service.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { ConversationService } from "../service/service.ts";
import { createHttpServer } from "../service/http.ts";
import { createRuntime } from "../src/agent/runtime.ts";
import { cleanupTemp, fakeBridgeDir, fakeBin, hermeticSpawner } from "../test/agent/helpers.ts";
const directory = mkdtempSync(join(tmpdir(), "zotero-remote-gecko-"));
const token = randomBytes(32).toString("hex");
const cursorBin = fakeBin({ agent: `export MOCK_VARIANT=cursor
exec '${process.execPath}' '${join(process.cwd(), "test/mock-agent.mjs")}' "$@"` });
const service = new ConversationService({ directory, userLibraryId: "42", brief: "test", runtime: createRuntime({ spawner: hermeticSpawner({ MOCK_VARIANT: "codex" }, [cursorBin]), bridgeDir: fakeBridgeDir(), nodePath: process.execPath }), backends: [{ id: "codex", backend: "codex", label: "Codex", resumeQualified: true }, { id: "cursor", backend: "cursor", label: "Cursor", resumeQualified: true }] });
const server = createHttpServer(service, token, ["chrome://zotero"]);
await new Promise(r => server.listen(0, "127.0.0.1", r));
try {
  const child = spawn(process.execPath, ["scripts/dev.mjs", "--script", "test/zotero/remote.js", "--build", "--debug", "--timeout", "60"], { stdio: "inherit", env: { ...process.env, ZMC_REMOTE_URL: `http://127.0.0.1:${server.address().port}`, ZMC_REMOTE_TOKEN: token } });
  process.exitCode = await new Promise(r => child.on("exit", code => r(code ?? 1)));
} finally { server.closeAllConnections(); await new Promise(r => server.close(r)); await service.close(); cleanupTemp(); rmSync(directory, { recursive: true, force: true }); }
