import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversationService } from "../../service/service.ts";
import { createRuntime } from "../../src/agent/runtime.ts";
import { cleanupTemp, fakeBin, fakeBridgeDir, hermeticSpawner, tempDir, waitFor } from "../agent/helpers.ts";

after(cleanupTemp);
const mock = fileURLToPath(new URL("../mock-agent.mjs", import.meta.url));

// Exercise the real runtime and mock ACP process through the service. A failed
// session/load must never take the local panel's ResumeError -> fresh-chat path.
for (const backend of ["codex", "cursor", "custom"] as const) {
  for (const failure of ["missing-session", "missing-capability"] as const) {
    test(`remote ${backend}: ${failure} preserves identity and never starts a replacement session`, async t => {
      const env = { MOCK_VARIANT: backend === "custom" ? "omp" : backend,
        ...(failure === "missing-capability" ? { MOCK_LOAD_CAPABILITY: "0" } : {}) };
      const runtime = createRuntime({
        spawner: hermeticSpawner(env, [fakeBin({ agent: `exec '${process.execPath}' '${mock}' "$@"` })]),
        bridgeDir: fakeBridgeDir(), nodePath: process.execPath,
        customAgent: () => ({ label: "Test ACP", command: process.execPath, args: [mock], env }),
      });
      const attempts: Parameters<typeof runtime.start>[0][] = [];
      const service = new ConversationService({
        directory: tempDir("resume-regression-"), userLibraryId: "42", brief: "fixture",
        runtime: { ...runtime, start: opts => { attempts.push(opts); return runtime.start(opts); } },
        backends: [{ id: backend, backend, label: backend, resumeQualified: true }],
      });
      t.after(() => service.close());
      const id = service.execute({ version: 1, requestId: "create", operation: "create", args: { backendId: backend, title: "Keep this chat" } }).conversationId;
      const nativeSessionId = failure === "missing-session" ? "missing-original" : "mock-original";
      service.store.save({ ...service.store.get(id), nativeSessionId });
      service.execute({ version: 1, requestId: "submit", conversationId: id, operation: "submit",
        args: { text: "continue", context: [], imageAssetIds: [], clientId: "test" } });
      const command = await waitFor(() => {
        const cmd = service.store.command("submit");
        return ["completed", "failed", "uncertain"].includes(cmd.state) && cmd;
      });
      assert.equal(command.state, "failed");
      assert.equal(service.store.get(id).status, "resume_error");
      assert.equal(service.store.get(id).nativeSessionId, nativeSessionId);
      assert.equal(service.store.list().length, 1);
      assert.equal(attempts.length, 1, "no second runtime start after resume fails");
      assert.equal(attempts[0]?.resumeSessionId, nativeSessionId);
      assert.equal(attempts[0]?.requireLoadSession, true);
      assert.ok(!service.store.history(id).some(e => e.event.t === "text"), "no fresh answer under the old chat");
    });
  }
}
