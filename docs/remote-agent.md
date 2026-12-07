# Remote Zotero Agent (experimental Codex and Cursor)

The existing Zotero panel can use an Ubuntu conversation service. Local mode remains the default. The server owns agent processes, native session identity, workspaces, command acceptance, ordered transcripts, permissions and submitted images. Closing a panel only detaches; **Stop** explicitly cancels the server turn.

Paper/library scope is stored with each server conversation and survives restart or reopening on another computer. A paper uses its stable Zotero user/group identity and parent item key, with an optional attachment key. Extra sources submitted with a turn do not change that subject. Existing conversations and older clients that omit scope use library chat. Update the service and plugin together before creating scoped conversations; an older service rejects the new creation field. Unsynced local-only library identities are supported in local mode, but cannot be sent to the remote service. Scope governs context and research focus, not agent permissions.

This is the first implementation slice of [the implementation plan](remote-agent-implementation-plan.md), not certification of every phase. Automated two-client tests and an isolated Ubuntu Zotero smoke test pass. Real Codex native context survived a process restart. Two physical Macs, their tunnels, personal/group PDF synchronization and a full native-state disaster restore still require qualification. Cursor is opt-in and has its own native-resume qualification flag.

## Install on Ubuntu

Use Node **24 or newer**, `npm`, `flock` (util-linux), a signed-in `codex`, and the existing `zotero-cli`/`zotero-mcp` installation. The service shares the plugin package and imports `src/agent/`; there is no second ACP implementation or Python tool rewrite.

Check `node --version` before installing dependencies. If Node 24+ is not available, install it for your user with [nvm](https://github.com/nvm-sh/nvm#installing-and-updating). In Bash, run these commands without `sudo` (the first command installs nvm itself):

```sh
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.41.0/install.sh | bash
source ~/.bashrc
nvm install 24
nvm alias default 24
nvm use 24
node --version
```

Confirm that the version is `v24.x` or newer. An `npm WARN EBADENGINE` warning means the active Node version does not meet the package requirement. The tests and service run TypeScript directly: `ERR_UNKNOWN_FILE_EXTENSION` for `.ts` can occur with an unsupported runtime even when typechecking passes. Some distribution Node builds lack TypeScript support entirely (`ERR_NO_TYPESCRIPT`), so adding `--experimental-strip-types` is not a substitute for installing the supported runtime.

From `plugin/`, using that Node version:

```sh
npm ci
npm run typecheck
npm run test:remote
```

Check library access separately using `zotero-cli --json get recent --limit 1`. SQLite-backed reads can work with Zotero closed. Local API writes and Zotero/WebDAV synchronization require Ubuntu Zotero to remain running; web writes require the appropriate existing web configuration. The service does not authorize writes or change your library configuration.

Create a private data directory and an application token:

```sh
mkdir -p "$HOME/.config/zotero-agent" "$HOME/.local/share/zotero-agent"
chmod 700 "$HOME/.config/zotero-agent" "$HOME/.local/share/zotero-agent"
(umask 077; openssl rand -hex 32 > "$HOME/.config/zotero-agent/token")
export ZOTERO_AGENT_DATA="$HOME/.local/share/zotero-agent"
export ZOTERO_AGENT_TOKEN_FILE="$HOME/.config/zotero-agent/token"
export ZOTERO_AGENT_USER_ID=YOUR_NUMERIC_ZOTERO_USER_ID
```

`ZOTERO_AGENT_USER_ID` is the stable account ID, not the local numeric database library ID. Personal context from another account is rejected. Groups travel with their stable group ID. The Mac must be signed into Zotero sync to capture a personal account identity.

Qualify the installed Codex adapter with an isolated workspace (two real prompts, potentially billable):

```sh
ZOTERO_AGENT_LIVE=1 npm run qualify:remote
```

The script prints the location of a `qualification.json` report. It remembers a random token, closes the process, loads the native session in a new process, and asks for that token without re-supplying it. Only after this passes:

```sh
export ZOTERO_AGENT_CODEX_RESUME_QUALIFIED=1
npm run service
```

The pinned bridge is installed under the service data directory on first use. Startup defaults to `127.0.0.1:8765`. Use `npm run service` or `service/start.sh`, which holds an OS lock for the process lifetime; do not run `main.ts` directly against a live store. `flock` releases after a crash, so recovery does not require deleting a stale PID file.

If startup reports `EADDRINUSE` for port 8765, identify the listener on Ubuntu:

```sh
ss -ltnp 'sport = :8765'
```

If it is the intended Zotero Agent service already running, connect to that instance. If another application occupies the port, choose a free port, keeping the data-directory and token exports above in the same shell:

```sh
export ZOTERO_AGENT_PORT=8766
npm run service
```

Use the matching tunnel and Zotero URL below. For a supervised service, also set `ZOTERO_AGENT_PORT=8766` in its environment file so the choice survives restarts.

The service uses the launching environment's PATH and credentials. It does not read Mac API keys or accept client-supplied executable paths, workspace paths, environment overrides or bridge commands. Workspace preparation reuses `prepareWorkspace` and the existing research-skill installer.

## Enable Cursor on Ubuntu

Install Cursor CLI and run `agent login` as the service user. The desktop editor alone is insufficient. Add `~/.local/bin` to the service PATH (use an absolute path in the systemd environment file).

```sh
ZOTERO_AGENT_LIVE=1 ZOTERO_AGENT_QUALIFY_BACKEND=cursor npm run qualify:remote
```

After qualification passes, add these to the service environment and restart it when no turn is active:

```sh
export ZOTERO_AGENT_CURSOR_ENABLED=1
export ZOTERO_AGENT_CURSOR_RESUME_QUALIFIED=1
```

Install the updated XPI on each client. In remote mode the composer lists only backends registered by Ubuntu; choose **Cursor** to start a new Cursor conversation. Settings → Connection also has **Agent for new conversations**. Existing conversations retain their original backend and native session. Changing remote selection does not change the client's local-mode backend preference. Models and Agent/Plan/Ask modes come from Cursor after the first turn; model IDs are preserved verbatim, including their parameter suffixes. Remote Translate and compaction remain unavailable.

Measured on Cursor CLI **2026.12.04-3564be9**: authenticated ACP creation, streaming, native `session/load` with retained context after process restart, model/mode changes, image-content recognition, cancellation while awaiting approval, and a real shell permission request whose denial prevented a temporary-file write. The service never passes `--force`; approval requests follow the existing shared permission flow. Cursor's own saved permissions still apply.

## Connect each Mac

For SSH forwarding, run this on **each Mac** and keep the tunnel running:

```sh
ssh -N -L 8765:127.0.0.1:8765 ubuntu-host
```

Replace `ubuntu-host` with your SSH destination, for example `gs23@mini-server`. If you selected server port 8766 above, use this tunnel instead:

```sh
ssh -N -L 8766:127.0.0.1:8766 gs23@mini-server
```

For that tunnel, set Zotero's service URL to `http://127.0.0.1:8766`. The first port in `-L` is the Mac's local port; the last is the Ubuntu service port. The Zotero URL must use the local port.

Build/install `plugin/dist/zotero-agent.xpi` using the normal plugin workflow (`npm run build`). In Zotero Agent Settings → **Connection**, choose **Ubuntu service (experimental)**, set `http://127.0.0.1:8765`, enter the shared application token, and save. Restart Zotero after changing mode or URL. The token lives in Zotero's login manager, not prefs. Local histories are retained and appear again when switching back to Local and restarting.

For Tailscale, set `ZOTERO_AGENT_HOST` to the server's specific private interface address, restrict access with your tailnet policy, and use that address on the Macs. Wildcard listeners are refused. The application token is required even on loopback. Do not expose plaintext HTTP on a public/untrusted interface. Browser origins are rejected unless explicitly listed in comma-separated `ZOTERO_AGENT_ORIGINS`; redirects and cookie credentials are disabled in the client. Privileged Zotero fetch worked in the Ubuntu smoke test without a web origin. If a Mac sends an Origin, allow that exact measured value, never `*`.

Remote mode reports server connectivity and backend registration rather than probing Mac binaries. Model/mode/effort choices belong to the server conversation; global Mac preferences do not override an existing conversation. Choices appear after the backend reports its catalog on its first turn. A missing native session leaves history readable and produces an explicit resume error; it never silently starts a replacement session.

## Protocol and durability

API version 1 uses authenticated HTTP JSON commands and cursor polling. Polling is the live subscription: there is no separately buffered WebSocket replay boundary to race. Every GET is disposable and has no effect on turn ownership. A detached client can catch up from its last sequence; clients fold only newer sequences. History pages contain up to 500 events and the current server status/pending permissions.

| Endpoint | Behavior |
| --- | --- |
| `GET /v1/health` | Authenticated service liveness (not a model/library readiness guarantee) |
| `GET /v1/backends` | Server registrations and qualified-resume flag |
| `GET /v1/conversations` | Shared conversation index |
| `GET /v1/conversations/ID` | Metadata, native identity, settings and status |
| `GET /v1/backends/ID/catalog` | Models, modes and reasoning levels available before creating a chat |
| `GET /v1/conversations/ID/history?after=N` | Events strictly after N, next cursor, status and pending permissions |
| `GET /v1/commands/REQUEST_ID` | Existing command state/result |
| `POST /v1/commands` | Versioned mutation with a client-generated request ID |
| `POST /v1/assets` | PNG/JPEG bytes, at most 10 MiB, digest-addressed |
| `GET /v1/assets/ID` | Authenticated download of the original submitted bytes |

A command is `{ "version": 1, "requestId": "unique-id", "operation": "...", "conversationId": "...", "args": {...} }`. Create omits `conversationId`. Operations are:

- `create`: `{backendId, title}`; allocates the conversation and workspace identity on the server.
- `rename`: `{title}`; locks the application title against agent changes.
- `submit`: `{clientId, text, context, imageAssetIds}`; captures the originating client's full portable snapshot. `context` uses the `RemoteZoteroContext` contract.
- `cancel`: `{turnRequestId}`; targets exactly the active submission, including one still starting.
- `permission`: `{permissionId, optionId}`; one allowed option, or null to deny/cancel. Duplicate request IDs return the original result; new stale answers are rejected.
- `settings`: a nonempty subset of `{model, mode, effort}`; only choices advertised by the session. A backend failure can partially apply a multi-option change; the reported catalog records what actually applied.
- `unload`: `{}`; closes an **idle** backend process while retaining application history/workspace/native identity. This differs from client detach and turn cancellation. There is no automatic idle unload policy yet.

Every mutation commits command acceptance before acknowledgment. Submission acceptance, its user event and running marker, and active-turn acquisition share one SQLite `BEGIN IMMEDIATE` transaction. Another send is rejected as busy. The same request ID with the same canonical payload returns its existing state; a different payload returns 409. The client retries a lost response with the same ID. If both attempts fail, it reports the ambiguity and keeps the pending ID while attached; inspect shared history before deliberately sending a new request after restarting a client.

SQLite uses WAL and `synchronous=FULL`; there is **no streaming batch durability window**. Agent events commit before becoming readable. Raw incoming ACP frames are also archived in `archives/ID.jsonl` before display truncation. Display tool output still has the existing 20,000-character cap; the archive retains the emitted payload. Oversized process output/frames are bounded at 16 MiB and stop the child rather than exhausting memory. Files and directories are private to the service user. Assets are fsynced, renamed and indexed only after their bytes are durable.

Recorded history includes user input, portable context, original submitted assets, assistant/tool events, and permission outcomes. It cannot contain information a backend never emits, and is not identical to the model's active context after compaction. Asset retention is currently indefinite; there is no garbage collector or total disk quota.

At restart, accepted/running commands become **uncertain**, pending approvals expire, and unfinished turns receive an error boundary. Nothing automatically replays a tool-bearing prompt. Backend death similarly preserves partial output and marks the outcome uncertain. External actions may have completed: inspect native state and the external system before retrying. With no clients, permission requests stay pending while the process is alive; they are never auto-approved. Service shutdown stops backend processes; client shutdown does not.

## Supervision, upgrades, backup and restore

Copy/adapt `plugin/service/zotero-agent.service` as a **user** systemd service and `plugin/service/environment.example` as a private environment file. Set absolute paths, your actual Node 24+ PATH and user ID. The example supervisor uses `KillMode=control-group` to clean up backend descendants on failure and bounds journal output. It is a template, not installed/enabled by this implementation. Use your normal systemd user-service setup and enable lingering if it must survive logout.

With nvm, run `command -v node` after `nvm use 24` to find the installed binary and include its directory in the service's PATH. Systemd does not source your interactive `.bashrc` or automatically apply `nvm use`.

Before upgrading, stop the service, back up state, update the checkout and locked dependencies, run the checks, and re-run live qualification if the Codex/bridge version changed. A store with a newer schema is refused. Schema v1 does not import Mac histories or native databases.

Take a **stopped-service** backup containing:

1. The whole service data directory: SQLite store, assets, archives, workspaces and bridge versions. If copying a live database for some other purpose, use SQLite's backup mechanism; never copy only the main `.sqlite` file while WAL is active.
2. The service account's native backend state (Codex's configured state directory, usually `~/.codex`; Cursor ACP state was measured under `~/.cursor/acp-sessions`), relevant credentials/configuration and persistent memory/skills. Protect this backup as secrets.
3. The synchronized Zotero database/attachments and their independent Zotero/WebDAV recovery configuration as appropriate.

Restore under the same service account and **same absolute workspace paths**, with compatible backend versions and native state. Restore token/configuration separately, start the service, check history, and qualify a disposable native session before continuing real work. Application transcripts alone cannot restore identical native context. Automated tests cover a stopped application-store/assets/archive/workspace copy and simulated interrupted-command recovery; a complete real native-state disaster restore remains a manual acceptance test.

## Verification and current limits

```sh
# From plugin/
npm run typecheck
npm test
npm run build
npm run test:remote
# Isolated Zotero, using the existing data/profile guards (never the active library):
ZMC_ZOTERO_BIN=/path/to/zotero npm run test:remote:zotero
```

Verified here on December 5, 2026: Node 24.22.3, Zotero 10.0.6, system Codex CLI 0.137.0, bridge-selected bundled Codex 0.159.3, codex-acp 2.1.1. The live probe demonstrated native context after process restart. Deterministic tests cover server/client disconnect, concurrent sends, permissions, partial streams, response loss, native-load errors, restart recovery, settings, image restore and two instances of the existing `Chat` controller. The isolated Gecko smoke test demonstrates authenticated streaming, detach, history, cancel, and selecting Cursor through the composer. After the Cursor addition, the full suite has 391 passing tests and one skip; all 14 remote tests pass.

Still deferred or requiring qualification:

- Two physical Macs over the intended tunnel/tailnet, local citation/quote/annotation navigation and physical-page versus printed-label checks. Existing citation-opening code is unchanged.
- Ubuntu PDF lookup and group scope, changed/missing PDFs, and new annotations with real synced libraries. Portable identity/page/selection serialization is tested; the brief instructs the existing tools to use the correct library and report missing resources, but these end-to-end cases are not certified. No server text cache or PDF hash reconciliation exists yet.
- Qualification of other backends, cross-backend handoff and native-session migration. Cursor is now opt-in alongside Codex; the custom-agent resume prohibition remains intact.
- Remote Translate, custom skill management, compaction, conversation/native/workspace deletion and arbitrary workspace artifact downloads. These are explicitly disabled/rejected. Research skills are installed on Ubuntu; rendered diagrams and Save as note retain their existing local behavior. Submitted images can be downloaded by asset ID, but there is not yet an inline original-image viewer for reopened histories.
- Full native-state restore, richer backend readiness diagnostics, idle process eviction, account mappings for unsigned-in Macs and localized strings for the experimental connection UI.

New chats carry the model, mode and effort selected before the first prompt. Cursor reasoning effort is a separate choice, limited to the levels advertised for the selected model. Other native model parameters, such as context size and Fast, keep their Cursor-configured values. Existing chats retain their server-side settings.

Cursor uses the `clientCapabilities._meta.parameterizedModelPicker` capability to expose separate model parameters. The plugin enables it, reads per-model choices through `cursor/list_available_models`, and uses `session/set_config_option` for model and effort changes. When both a thinking toggle and effort are offered, the effort control selects the reasoning level. Older agents that return only model variants retain the variant mapping fallback.
