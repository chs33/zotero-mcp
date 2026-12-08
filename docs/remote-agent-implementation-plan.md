# Centralized Zotero Agent implementation plan

Extend this project so the existing Zotero Agent panels on two Macs connect to an always-on Ubuntu service. Ubuntu owns the conversation index, history, agent sessions, workspaces, and research tools. Keep the current Zotero interface and reuse the ACP implementation wherever possible.

Start with Codex and design the service for multiple backends. Qualify Cursor separately against its installed ACP implementation. A shared index does not imply that internal agent context can be transferred losslessly between backends.

Status: experimental remote Codex slice implemented December 5, 2026. See [installation and protocol documentation](remote-agent.md). The service, opt-in panel adapter, durable history, permissions, portable context and image uploads are implemented. Automated acceptance tests and the focused isolated Zotero authentication check pass; real Codex context survived a process restart. This is not completion of every phase: two-Mac, synced-PDF and full native-restore acceptance remain open.

### Implementation checkpoint — December 5, 2026 (transport updated December 7)

- Package layout: `plugin/service/` shares the plugin toolchain and imports the existing pure `src/agent/` runtime. The production Node spawner is shared back into the test harness. No Python tools were rewritten.
- Transport: authenticated HTTP commands/assets plus cursor polling. A real isolated Zotero test verified Gecko `fetch`; its window's AbortController/crypto/timers must be injected. Physical Mac testing over Tailscale Serve is still pending.
- Durability: SQLite WAL/FULL, transactional command deduplication and active-turn ownership, per-event commits, original image assets, complete incoming ACP frame archives, fail-closed native resume, uncertain crash recovery and expired approvals. Client detach never owns/cancels the subprocess.
- Panel: explicit experimental Local/Ubuntu connection setting, automatic Tailscale identity authentication, server-owned index/history/settings, live reconnect, full portable context and remote image upload. Local full-text prefetch is disabled remotely; local citation and note APIs remain in place. Connection-mode changes require a Zotero restart.
- Exact versions exercised: Node 24.22.3, npm 9.2.0, Zotero 10.0.6 (Gecko 140.17.0esr), system Codex CLI 0.137.0, bridge-selected bundled Codex 0.159.3, `@agentclientprotocol/codex-acp` 2.1.1. The default shell Node was 22.22.1 and was not used for the passing checks. `npm ci` installed the unchanged lockfile.
- Live Codex probe: two read-only/no-tool prompts in an isolated workspace; random test phrase retained after process close and native `session/load` in a new process. The qualification harness is `npm run qualify:remote` with `ZOTERO_AGENT_LIVE=1`; it writes a versioned report beside its temporary workspace.
- Automated coverage: fake ACP subprocesses, simultaneous sends, lost response/retry, ordered reconnect, no-client permissions, stale permission replies, cancellation during startup, backend death/partial output, missing/unqualified resume, command recovery, settings/unload, stopped application backup/restore, images, two existing Chat controllers and device-specific personal/group reference mapping.
- Initial Gecko smoke (December 5): `ZMC_ZOTERO_BIN=/usr/bin/zotero npm run test:remote:zotero`, using the existing isolated-profile/data guards. Authenticated streaming, detach with continued work, history reload, explicit cancel and rendered remote chat/settings passed; screenshots were inspected. It did not use the real library or verify physical Macs.
- Authentication follow-up (December 7): the focused Gecko check verifies automatic Tailscale sign-in, rejection of other accounts, removal of the retired credential, and connection settings with no credential field. The broader chat UI smoke currently times out on its distinct user/assistant DOM assertion; see the setup guide for current validation limits.
- Existing local citation harness also passed in an isolated Zotero library: quote highlight, neighboring-page match, and missing-quote page fallback. Physical Mac navigation remains unverified.
- Cursor follow-up: installed/authenticated CLI 2026.12.04-3564be9, added opt-in native ACP registration and remote selector. Live context retention across process restart and actual permission denial passed. The generic custom-agent resume restriction remains unchanged. See the setup guide for the separate Cursor enable/qualification flags.
- Explicitly deferred features: remote Translate/compaction/custom skill management, arbitrary workspace downloads, deletion, automatic idle eviction, cross-backend handoff and historical migration. UI/API operations reject or disable these rather than operating on Mac resources. Save as note and rendered diagram saves remain local.
- Deployment update (December 7): the user-systemd service and persistent Tailscale Serve route are installed on mini-server. Next, connect both Macs through Tailscale and run the Mac/PDF/group/page-label scenarios below. A full backend-native-state disaster restore is still needed; the automated restore covers the application store/assets/archive/workspaces only.


## User requirements and boundaries

- Mac A and Mac B show the same conversations and complete recorded history.
- Switching Macs continues the same server-owned agent session.
- Closing Zotero or losing a client connection does not stop an active server turn.
- Ubuntu is authoritative; Mac caches are disposable. Do not synchronize independent agent databases between Macs.
- Ubuntu already has Zotero and a library with attachments synchronized through Zotero/WebDAV. Reuse its existing CLI/MCP tools.
- Context crosses the network as portable Zotero references, selected text, and image content when needed. Mac filesystem paths are not agent inputs.
- Citation clicks open the corresponding item/page in the Mac where the click occurs.
- Preserve local mode and avoid rewriting the UI, the Python research tools, or the agent harness.
- Initial scope is one user, two desktop clients, and one active turn per conversation. Different conversations may run independently.
- Mobile clients, offline message submission, transparent backend switching, and importing all historical Mac sessions are later work.

## Architecture and ownership

```text
Mac A Zotero panel ──┐
                    ├── application API over Tailscale Serve HTTPS
Mac B Zotero panel ──┘                  │
                                      ▼
                         Ubuntu conversation service
                           ├── index and event history
                           ├── submitted assets and artifacts
                           ├── session ownership and approvals
                           └── reused TypeScript ACP runtime
                                 ├── Codex adapter
                                 ├── Cursor adapter when qualified
                                 └── other registered ACP adapters
                                      │
                           Ubuntu workspaces and backend state
                           Ubuntu Zotero CLI/MCP and synced PDFs
```

Add a Node/TypeScript service alongside the plugin. Reuse the pure `plugin/src/agent/` modules and their injected `Spawner`; do not copy their implementation into a second runtime. Choose the package layout after checking the current build. The existing `plugin/test/node-spawner.ts` provides a starting point, but needs review before production use.

Keep ACP between the service and its agent subprocesses. Use a small versioned application protocol between the panels and service. A WebSocket connection can carry commands and events; HTTP can handle asset upload/download and health checks. Verify Gecko networking early before settling the transport implementation.

| Responsibility | Owner |
|---|---|
| Current reader, selection, drag/drop, local item search | Mac Zotero host |
| Transcript rendering and local citation navigation | Existing Mac UI |
| Conversation identity, title, ordering, history and live status | Ubuntu service |
| Backend choice, model/mode settings and workspace for a conversation | Ubuntu service |
| Agent processes, credentials, skills and native session storage | Ubuntu |
| PDF lookup, extraction and research tools | Ubuntu library and existing tools |
| Appearance and other device presentation preferences | Each Mac |

The service must record events even with zero connected clients. Client detach, turn cancellation, idle-session unloading, and conversation deletion are distinct operations.

## Code to inspect before implementation

Read `plugin/DESIGN.md`, `plugin/src/types.ts`, applicable `AGENTS.md` files, and `docs/for-agents.md` first. Recheck the following observations against the current checkout before editing.

| File | Relevant behavior and planned change |
|---|---|
| `plugin/src/types.ts` | Reuse `AgentRuntime`, `AgentSession`, `ChatEvent`, and `PanelHost`; introduce portable network types without exposing local Zotero IDs. |
| `plugin/src/agent/runtime.ts` | Pure runtime with injected spawning. Custom agents currently reject `resumeSessionId`; replace blanket restrictions only for qualified capabilities. |
| `plugin/src/agent/acp.ts` | ACP v1 process transport and shutdown. Keep subprocess ownership on Ubuntu. |
| `plugin/src/agent/session.ts` | Resume uses `session/load`; replay is excluded from live events. Tool output is capped. Preserve replay separation and define archival fidelity. |
| `plugin/src/agent/backends.ts` | Existing vendor differences and pinned bridges. Extend registration without scattering vendor checks. |
| `plugin/src/ui/chat.ts` | UI owns session lifecycle and persistence, closes sessions on leaving, and can fall back to a fresh session on resume failure. Remote mode must change these behaviors. |
| `plugin/src/ui/persist.ts` | UI batches event writes. Remote clients must not become the authoritative writers or echo server events back. |
| `plugin/src/zotero/store.ts` | Local index plus JSONL history. Keep for local mode; provide central storage for remote mode. |
| `plugin/src/zotero/host.ts` | Main integration point for remote runtime, history access, workspace preparation and settings. |
| `plugin/src/zotero/context.ts`, `describe.ts`, `paper.ts` | Capture keys and selections; full-text prefetch advertises a local file. Replace that path-dependent behavior in remote mode. |
| `plugin/src/zotero/open.ts` | Preserve local resolution and opening of Zotero links. |
| `plugin/src/agent/brief.ts` | Currently tells the agent to run `zotero-cli open`; remote brief should use citations or explicit client navigation. |
| `plugin/src/zotero/skills.ts`, `doctor.ts`, `settings-host.ts` | Audit assumptions about local binaries, skills, credentials and workspace access. Remote settings and diagnostics must report Ubuntu capabilities. |

## Data and protocol contract

Prefer a small transactional SQLite store on Ubuntu for conversation metadata, event ordering and command deduplication. Store larger assets as files referenced by ID. Preserve the existing transcript reducer by wrapping its events in a server envelope rather than redesigning rendering.

Suggested records:

- Conversation: application ID, title, stable backend configuration ID, native session ID, server workspace ID, model/mode choices, timestamps, status and schema version.
- Event: conversation ID, monotonically increasing sequence, server timestamp, event ID and existing `ChatEvent` payload where applicable.
- Command: client-generated request ID, conversation ID, operation, accepted/running/completed/failed/uncertain state and result reference.
- Asset: ID, media type, size, digest and server-managed location. Retain submitted image content, not merely chip labels.
- Permission: conversation, turn and request IDs, allowed options, pending/resolved/expired state and resolution.

Operations should cover create/list/read/rename conversations; history after a sequence; attach/detach; submit/cancel a turn; resolve permission; discover backends and capabilities; change supported session settings; and upload/download assets. Keep deletion semantics explicit: removing an index entry, deleting native agent state and deleting workspace files are different actions.

Specify these rules before building the client:

1. Persist accepted user input before acknowledging acceptance. Record received agent events before publishing them to clients. Document any streaming batch durability window.
2. Repeated requests with the same request ID return the existing result or state and do not start another turn. Reject reuse of an ID with a different payload.
3. Acquire active-turn ownership atomically. Reject a competing send as busy in the first version; do not silently queue it.
4. History replay and live subscription share a cursor boundary, so reconnecting cannot miss or duplicate events. Clients deduplicate by sequence/event ID.
5. Server status determines whether a turn is running. Do not reuse the local UI rule that treats an unfinished loaded transcript as cancelled.
6. Pending permissions can be resolved from either Mac, but only once. Reject stale replies. With no client connected, retain the request while its agent is alive or apply an explicit timeout policy; do not auto-approve it.
7. If the service crashes between durable command acceptance and backend completion, mark the result uncertain and reconcile native state where supported. Do not automatically rerun a tool-bearing prompt. Network deduplication cannot guarantee exactly-once external side effects.
8. Resume failure is an explicit state. Keep history readable, offer retry or a clearly identified new-session handoff, and never present a fresh session as the original context.

Application history and native agent state are complementary. Back up both, plus workspaces and persistent agent memory/configuration needed for recovery. The application transcript alone is not sufficient to reconstruct identical native context.

“Complete history” means all recorded user and assistant messages, context snapshots, submitted assets, permission outcomes and tool events exposed by the backend. Preserve available full payloads separately from display truncation where practical. Do not claim to record information the backend never emits, or to keep an unlimited active model context after compaction.

## Portable Zotero context

Define a network reference separate from the local `ZoteroRef`:

```typescript
type LibraryRef =
  | { kind: "user"; id: string }
  | { kind: "group"; id: string };

type RemoteZoteroContext = {
  library: LibraryRef;
  itemKey?: string;
  attachmentKey?: string;
  collectionKey?: string;
  annotationKey?: string;
  pageIndex?: number; // zero-based physical page
  pageLabel?: string; // printed label, possibly roman numerals
  selectedText?: string;
  imageAssetId?: string;
};
```

Use the Zotero user/group identity, or a configured stable account mapping verified on all devices. Do not transmit numeric local database `libraryID` as a portable identity. Resolve references independently on each host and scope attachment caches by library as well as attachment key.

Capture context at send time and associate it with that turn and originating client. Mac B's reader position must not change the context already submitted by Mac A. Rebuild the brief/context text on Ubuntu, or use an explicitly portable formatter. Send a full portable context snapshot initially; reintroduce delta optimization only with server-owned tracking.

In remote mode, skip Mac full-text file generation as agent context. Ubuntu resolves the attachment and uses existing CLI/MCP reads; add a server text cache only if needed. Retain both page index and label and test their translation through CLI reads and local reader navigation.

Handle missing or stale sync data explicitly. A newly selected passage can be sent immediately even if its annotation has not synchronized. An unavailable PDF should produce an attachment-unavailable result, not an unrelated fallback paper. Version/hash checks can identify changed PDFs; do not treat filesystem modification times across machines as a shared version identifier.

For the first release, citations are the navigation mechanism. Remove remote instructions to use `zotero-cli open` for the user's reader. A later navigation event must target a specific client and must not open windows on both Macs. Local Save as note can remain local; agent tool writes use Ubuntu's configured write path and appear elsewhere after Zotero sync.

## Phase 0 Prove the critical assumptions

- [x] Establish the current plugin build/test baseline and record Node, Zotero, Codex and ACP bridge versions.
- [x] Build a disposable Ubuntu harness using the existing ACP runtime and a Node spawner, with an isolated workspace and test conversation.
- [ ] Exercise create, prompt, streaming, permissions, cancel, process restart and native session load.
- [ ] Read a synchronized PDF by portable reference and produce a valid citation.
- [ ] Verify the Mac plugin can connect through the intended Tailscale Serve HTTPS endpoint.
- [x] Use two clients to demonstrate that disconnecting one does not end the agent turn and the other receives the recorded result. (Automated HTTP/Chat clients; physical Macs pending.)

Exit condition: Codex context survives a backend process restart, events survive a client disconnect, and a citation opens the right local paper/page on a Mac. Record actual capabilities and failures. If an adapter lacks reliable resume, investigate that boundary before building the full UI integration; do not hide failure with transcript replay into a new session.

## Phase 1 Build the authoritative service

- [x] Add the service package/entry point and reuse the existing agent modules.
- [x] Implement the store, versioned application protocol, request deduplication and event sequencing.
- [x] Implement session ownership, turn serialization, permission routing, detach and cancel as separate operations.
- [ ] Allocate server-managed workspaces and install existing research skills there.
- [x] Keep credentials and backend executable configuration on Ubuntu; clients select registered backend IDs.
- [x] Implement startup recovery, explicit resume errors and readable interrupted histories.
- [x] Add deterministic integration tests with a fake ACP process that exercises disconnects, partial streams, failures and permission requests.

Exit condition: two test clients share one conversation, receive identical ordered history and cannot duplicate a turn by retrying or sending concurrently. No connected client is required for persistence.

## Phase 2 Connect the existing Zotero panel

- [x] Add explicit local/remote connection settings without changing the default local behavior.
- [x] Implement remote runtime/history adapters at the host boundary.
- [x] Change remote chat lifecycle so leaving a chat detaches, while Stop cancels server work.
- [x] Make server events authoritative; reconcile optimistic input with acknowledged events to avoid duplicate user messages.
- [x] Add history loading, live attach, reconnect cursor handling and pending permission rendering.
- [x] Use server conversation settings when opening an existing chat; Mac preferences must not silently override its backend, model or mode.
- [ ] Route backend detection, workspace preparation and skill operations to Ubuntu in remote mode.
- [x] Show connection loss and resume errors accurately. Keep history readable without inventing a replacement session.

Exit condition: start a conversation on Mac A, close its Zotero window, open the conversation on Mac B and continue the same native session. Reopen Mac A and observe the same recorded history.

## Phase 3 Complete Zotero integration

- [x] Implement portable context serialization and host-specific reference resolution. (Personal/group fixture with different device-local IDs; real synced PDFs pending.)
- [ ] Disable local-path full-text context in remote mode and retrieve text on Ubuntu.
- [x] Persist pasted images, selected-area images and context snapshots as server assets.
- [ ] Preserve local citation opening, annotation navigation and quote highlighting.
- [x] Update the remote brief so navigation remains local to the user interface.
- [ ] Handle unsynchronized attachments, annotation lag and page-label differences.
- [x] Audit artifact downloads, Save as note, custom skills and Translate; either support their remote lifecycle or clearly mark any deferred feature.

Exit condition: the same conversation works on both Macs without relying on either Mac's filesystem paths. A personal-library reference and a group-library reference resolve correctly; use fixtures if no group library is available.

## Phase 4 Qualify additional backends

- [x] Introduce stable backend registration IDs and capability reporting while retaining existing vendor adapters.
- [x] Advertise resume only after checking negotiated capabilities and testing the actual adapter/version.
- [x] Test Cursor initialization/authentication, new/load, streaming, cancel, permissions, images, model selection and history fidelity. Initialization, streaming, native context retention, model/mode changes, permission denial, cancellation and image recognition passed live on 2026.12.04-3564be9; deterministic history/restart and isolated Zotero selector tests pass.
- [ ] Replace the current custom-agent resume prohibition only where supported; retain clear limits for unqualified agents.
- [ ] Verify conversations from different backends appear in one index and resume on their recorded backend.
- [ ] Represent an explicit cross-backend handoff as a new native session linked to the original conversation or branch. Preserve provenance and disclose summarized/transferred context.

Exit condition: Codex and a qualified second backend share the application index without sharing native session databases or assuming identical feature support. If Cursor fails qualification, report the failing version/capability and keep its durable-resume status unsupported.

## Phase 5 Operate and recover the service

- [x] Add a service supervisor configuration, health check, bounded logging and graceful shutdown.
- [x] Verify whether Ubuntu Zotero must remain running for the configured writes and synchronization; document that dependency separately from CLI reads.
- [x] Provide installation, connection, upgrade, backup and restore instructions.
- [x] Serve through a private Unix socket behind Tailscale Serve. Require an exact Tailscale login allowlist, with optional exact device-address grants for tagged clients, and preserve origin checks. No TCP listener, SSH forwarding or shared application credential is supported.
- [x] Limit uploads, validate protocol inputs and resolve assets/workspaces only through server-managed IDs. Do not expose arbitrary client-supplied executable commands or filesystem paths.
- [ ] Exercise restore from a disposable backup containing the service store, assets, workspaces and required native agent state.
- [x] Preserve local histories. Do not automatically import or merge Mac native sessions. A later import can distinguish readable transcript archives from genuinely resumable migrated sessions.

Exit condition: Ubuntu service restart and a tested restore preserve history and supported native context. Interrupted turns and lost approvals have explicit recovery states; external actions are not blindly replayed.

## Acceptance tests

| Scenario | Required outcome |
|---|---|
| Mac A sends, then Mac B opens | Same conversation, history, backend and native session identity. |
| Mac A disconnects mid-answer | Ubuntu continues; Mac B sees recorded progress and completion. |
| Reconnect repeatedly during streaming | No gaps or duplicated transcript events. |
| Retry the same send after an ambiguous connection failure | Existing command status/result returned; no duplicate turn. |
| Both Macs send simultaneously | One accepted active turn; the other gets a clear busy result. |
| Both Macs answer the same permission request | One effective resolution; stale response rejected. |
| No clients are connected when permission is requested | Pending state or documented timeout; no automatic approval. |
| Agent/service restarts between turns | Supported backend resumes its native session and retained context. |
| Service crashes during a tool-bearing turn | Interrupted/uncertain status; no automatic rerun of external side effects. |
| Native session is missing | Transcript remains readable; explicit resume failure and recovery choice. |
| PDF exists at different paths on Ubuntu and Macs | Ubuntu reads by reference; citation opens locally. |
| Roman page labels or offset pagination | Correct passage read and correct local page opened. |
| New annotation/PDF has not synchronized | Selected text still usable; missing resources reported accurately. |
| Group library has different local numeric IDs | Portable group identity resolves on each host. |
| Reopen an image-containing conversation | Original submitted asset remains accessible. |
| Change global backend preference | Existing conversation stays on its recorded backend. |
| Use local mode after installing remote support | Existing local chat and Zotero functionality still work. |

Use existing plugin unit/integration harnesses. Run `npm run typecheck`, `npm test`, and `npm run build` from `plugin/`, plus focused service tests. Run relevant Python tests only when Python tools or packaging change. Follow `plugin/DESIGN.md` for live Zotero testing; never launch a second Zotero instance against the user's active data directory. Use isolated fixtures for destructive/failure tests.

## Implementation handoff

When asked to implement, start at Phase 0 and proceed in dependency order. Keep changes focused and maintain local mode. Record completed checkpoints, exact versions tested, unresolved limitations and the next concrete step in this document. A plan checkbox is complete only when its acceptance condition has been demonstrated; distinguish automated tests from manual Mac checks still needed.

Do not spend the first milestone building mobile UI, a universal agent framework, or native database synchronization. The first reviewable deliverable is a remote Codex slice that survives disconnect, restores native context, and preserves local Zotero citation navigation.

Planning estimates for one experienced developer: 2–4 days for the spike, 2–4 weeks total for a usable two-Mac version, and 4–8 weeks total for reliable recovery and a qualified second backend. Revise after Phase 0; backend behavior is the largest uncertainty.

## Protocol references

- [ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup): capability negotiation and loading persisted sessions.
- [ACP transports](https://agentclientprotocol.com/protocol/v1/transports): subprocess stdio and custom transports.
- [Official Codex app-server documentation](https://learn.chatgpt.com/docs/app-server): native thread persistence/resume; a possible alternate adapter if the current ACP bridge proves limiting.
- [Cursor session-load support report](https://forum.cursor.com/t/cursor-acp-session-load-fails-with-session-id-not-found-breaking-persistent-sessions-acpx-openclaw-acp-runtime/155516/16): historical compatibility issue; test installed versions rather than assuming it remains unresolved.
- [Zotero team explanation of iOS plugin constraints](https://forums.zotero.org/discussion/116251/zotero-for-ipad-tools-and-pligins): plan a separate mobile client rather than assuming this desktop plugin runs on iOS.
