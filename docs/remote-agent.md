# Remote Zotero Agent (experimental Codex and Cursor)

The existing Zotero panel can use an Ubuntu conversation service. Local mode remains the default. The server owns agent processes, native session identity, workspaces, command acceptance, ordered transcripts, permissions and submitted images. Closing a panel only detaches; **Stop** explicitly cancels the server turn.

Paper/library scope is stored with each server conversation and survives restart or reopening on another computer. A paper uses its stable Zotero user/group identity and parent item key, with an optional attachment key. Extra sources submitted with a turn do not change that subject. Existing conversations and older clients that omit scope use library chat. Update the service and plugin together before creating scoped conversations; an older service rejects the new creation field. Selected passages now also carry native reader positions for PDF, EPUB and HTML citations; update both ends before sending these selections. Unsynced local-only library identities are supported in local mode, but cannot be sent to the remote service. Scope governs context and research focus, not agent permissions.

This is the first implementation slice of [the implementation plan](remote-agent-implementation-plan.md), not certification of every phase. Automated two-client tests and the focused isolated Zotero authentication check pass. Real Codex native context survived a process restart. Two physical Macs, their Tailscale connections, personal/group PDF synchronization and a full native-state disaster restore still require qualification. Cursor is opt-in and has its own native-resume qualification flag.

## Install on Ubuntu

After updating the checkout, restart `zotero-agent.service` when conversations are idle; the running process keeps its loaded code and citation instructions until then. Install the rebuilt XPI on each client when client code changes. Existing remote chats receive updated agent instructions on their next message, preserving their native history. Previously generated links remain unchanged; ask the agent to regenerate citations to add passage targets.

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

Create private configuration and data directories, and configure the accounts:

```sh
mkdir -p "$HOME/.config/zotero-agent" "$HOME/.local/share/zotero-agent"
chmod 700 "$HOME/.config/zotero-agent" "$HOME/.local/share/zotero-agent"
export ZOTERO_AGENT_DATA="$HOME/.local/share/zotero-agent"
export ZOTERO_AGENT_TAILSCALE_USERS=YOUR_TAILSCALE_LOGIN
export ZOTERO_AGENT_USER_ID=YOUR_NUMERIC_ZOTERO_USER_ID
```

`ZOTERO_AGENT_TAILSCALE_USERS` is required: set it to the exact Tailscale login owning your Macs (for example, `you@example.com`), or a comma-separated list of allowed logins. Remote access authenticates through Tailscale Serve; there is no application credential to create, copy or enter.

`ZOTERO_AGENT_USER_ID` is the stable account ID, not the local numeric database library ID. Personal context from another account is rejected. Groups travel with their stable group ID. The Mac must be signed into Zotero sync to capture a personal account identity.

Qualify the installed Codex adapter with an isolated workspace (two real prompts, potentially billable):

```sh
ZOTERO_AGENT_LIVE=1 npm run qualify:remote
```

The script prints the location of a `qualification.json` report. It remembers a random test phrase, closes the process, loads the native session in a new process, and asks for that phrase without re-supplying it. Only after this passes:

```sh
export ZOTERO_AGENT_CODEX_RESUME_QUALIFIED=1
npm run service
```

The pinned bridge is installed under the service data directory on first use. The service listens only on the private Unix socket `$ZOTERO_AGENT_DATA/tailscale/agent.sock`; Tailscale Serve provides the HTTPS endpoint. No TCP listener is opened. Use `npm run service` or `service/start.sh`, which holds an OS lock for the process lifetime; do not run `main.ts` directly against a live store. `flock` releases after a crash, and startup removes a stale socket while holding that lock.

The data directory and its `tailscale` subdirectory must be owned by the service user with mode 0700. A missing allowlist or unsafe directory permissions stops startup. If startup cannot acquire the lock, use the existing service rather than launching another copy against the same data.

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

### Tailscale setup

Run the Ubuntu service under systemd using the [boot setup below](#start-at-boot-with-systemd). Include the account setting in `~/.config/zotero-agent/environment`:

```ini
ZOTERO_AGENT_TAILSCALE_USERS=you@example.com
```

Use your Tailscale login, not a Zotero account ID or the server's tagged-device name. Configure the route **once on Ubuntu**, substituting your actual data-directory path:

```sh
systemctl --user restart zotero-agent.service  # only when conversations are idle
sudo tailscale serve --bg --https=9443 "unix:$HOME/.local/share/zotero-agent/tailscale/agent.sock"
tailscale serve status
```

Port `9443` is the externally visible HTTPS port; choose an unused port if needed. Using an explicit port preserves other services on 443 or 8443, such as capture-bot. Do not use `tailscale serve reset`, which removes unrelated routes. Serving a Unix socket requires administrator access. Follow any HTTPS enablement link it prints.

On **each Mac**:

1. Install `plugin/dist/zotero-agent.xpi` built with `npm run build`.
2. Connect Tailscale using an account listed in the server's allowlist.
3. Open Zotero Agent Settings → **Connection** and select **Ubuntu service (experimental)**.
4. Paste the complete HTTPS origin printed by Serve, including `:9443`, without a `/v1` suffix.
5. Save and restart Zotero.

Your Tailscale account signs you in automatically. The connection settings contain no application-token field. Local histories remain on the Mac and appear again when switching back to Local and restarting. No SSH tunnel or Mac terminal process is needed.

Tailscale Serve supplies the authenticated account identity and removes client-supplied identity headers. The agent accepts requests only through its private Unix listener with an exact allowed login or explicitly allowed Tailscale device address. The private socket directory limits access to the service user and root/Tailscale. Browser-origin checks still apply: if a Mac sends an Origin, allow that exact value in comma-separated `ZOTERO_AGENT_ORIGINS`, never `*`. See [Tailscale identity-header documentation](https://tailscale.com/docs/features/tailscale-serve#identity-headers).

User-owned Macs authenticate through their allowed Tailscale login. Tagged devices have no user login header; to use Zotero on a tagged Ubuntu server, explicitly allow that device as described below. Tailnet policy must also permit access to the HTTPS port. Other users and devices remain rejected, including external users with whom the server has been shared.

The `--bg` configuration is saved by `tailscaled` and resumes after reboot. It does **not** need another custom systemd unit; ensure `tailscaled.service` is enabled. See [Tailscale's persistence documentation](https://tailscale.com/docs/reference/tailscale-cli/serve#effects-of-rebooting-and-restarting).

### Zotero on the Ubuntu server or another tagged device

A tagged Tailscale device has a device identity rather than a user login. Therefore a user-only allowlist returns HTTP 401 when Zotero on a tagged server connects to its own HTTPS endpoint.

On the trusted client device, run `tailscale ip` to obtain its IPv4 and IPv6 addresses. Add those exact addresses to the Ubuntu service environment file, then restart the service when conversations are idle:

```ini
# Example: mini-server itself
ZOTERO_AGENT_TAILSCALE_IPS=100.98.130.32,fd7a:115c:a1e0::e239:8220
```

```sh
systemctl --user restart zotero-agent.service
```

Zotero on that device uses the **same HTTPS URL and Ubuntu service mode** as the Macs, sharing the same conversations. No plugin update or extra sign-in is required for this server-side allowance. Keep `ZOTERO_AGENT_TAILSCALE_USERS` for the user-owned Macs.

A device allowance grants access to anyone able to make requests from that device; it is not tied to a particular local OS user. List only trusted devices. The service accepts individual addresses in Tailscale's IPv4/IPv6 ranges, rejects subnets and address chains, and rejects Funnel traffic. If a device is removed and re-enrolled, review its addresses and remove any obsolete entries.

This relies on Tailscale Serve replacing `X-Forwarded-For` with the actual connection source. That behavior was checked against the installed Tailscale 1.104.7 [Serve implementation](https://github.com/tailscale/tailscale/blob/v1.104.7/ipn/ipnlocal/serve.go#L1066-L1073) and verified with forged headers through the live HTTPS route. The header is trusted only on the private Unix socket; do not put an arbitrary proxy in its place or expose the socket directory to other users.

### Current mini-server setup

Configured December 7, 2026:

- Agent: user unit `zotero-agent.service`, running as `gs23`, with lingering enabled for startup before login.
- Private listener: `/home/gs23/.local/share/zotero-agent/tailscale/agent.sock`.
- Mac service URL: `https://readitlater.tail2115d2.ts.net:9443`.
- Persistent route: `sudo tailscale serve --bg --https=9443 unix:/home/gs23/.local/share/zotero-agent/tailscale/agent.sock`.
- Allowed login: the Tailscale account owning both Macs, set in the private environment file.
- Allowed device: mini-server itself (`100.98.130.32`, `fd7a:115c:a1e0::e239:8220`), so its Zotero can use the same service.
- Existing capture-bot routes on 443, the reader on 8443, and the `navigator` Tailscale service remain separate.

The HTTPS health endpoint works from both the allowed Macs and mini-server. A tagged device that is absent from `ZOTERO_AGENT_TAILSCALE_IPS` still receives HTTP 401.

### Upgrading an older remote installation

Update the service and all Mac plugins together. Preserve the data directory, user ID, backend qualification flags, and existing HTTPS origin. Configure the Tailscale allowlist and Unix-socket route above before restarting the service. Older TCP/SSH forwarding configurations are no longer supported.

Remove the retired `ZOTERO_AGENT_TOKEN_FILE`, `ZOTERO_AGENT_HOST` and `ZOTERO_AGENT_PORT` entries from the systemd environment file and delete the old `~/.config/zotero-agent/token` file. The updated plugin automatically removes the obsolete remote-service credential from Zotero's login manager when its panel or settings opens. Provider API keys are independent and remain unchanged.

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
- `submit`: `{clientId, text, context, imageAssetIds}`; captures the originating client's full portable snapshot. `context` uses the `RemoteZoteroContext` contract. An optional `quotes` array holds selected chat passages. Each entry has a `messageId` within the conversation, a `role` of `user` or `assistant`, and the selected `text`. Update the service before sending quotes from a newer plugin.
- `cancel`: `{turnRequestId}`; targets exactly the active submission, including one still starting.
- `permission`: `{permissionId, optionId}`; one allowed option, or null to deny/cancel. Duplicate request IDs return the original result; new stale answers are rejected.
- `settings`: a nonempty subset of `{model, mode, effort}`; only choices advertised by the session. A backend failure can partially apply a multi-option change; the reported catalog records what actually applied.
- `unload`: `{}`; closes an **idle** backend process while retaining application history/workspace/native identity. This differs from client detach and turn cancellation. There is no automatic idle unload policy yet.
- `branch` takes `{turn, title, rewind, lastUser}` and returns the new conversation ID in `result`. The service copies the idle chat through the selected `turn_end`, including submitted snapshots, into a new workspace identity with the same scope and backend settings. The first follow-up supplies retained dialogue as text to a fresh native session. With `rewind: true`, the service verifies that the latest user message still matches `lastUser`, commits the replacement, then runs the normal deletion procedure on the original. Update the service along with the plugin to enable these actions.
- `delete`: `{}`; deletes an **idle** shared conversation, its events and permissions, and its raw transcript archive. The service closes its backend process first. Stop a running turn and wait for completion before deleting. The Zotero history list waits for deletion to complete; other clients stop polling when the conversation disappears. Repeating the same request ID returns the recorded outcome, including after restart.

Every mutation commits command acceptance before acknowledgment. Submission acceptance, its user event and running marker, and active-turn acquisition share one SQLite `BEGIN IMMEDIATE` transaction. Another send is rejected as busy. The same request ID with the same canonical payload returns its existing state; a different payload returns 409. The client retries a lost response with the same ID. If both attempts fail, it reports the ambiguity and keeps the pending ID while attached; inspect shared history before deliberately sending a new request after restarting a client.

SQLite uses WAL and `synchronous=FULL`; there is **no streaming batch durability window**. Agent events commit before becoming readable. Raw incoming ACP frames are also archived in `archives/ID.jsonl` before display truncation. Display tool output still has the existing 20,000-character cap; the archive retains the emitted payload. Oversized process output/frames are bounded at 16 MiB and stop the child rather than exhausting memory. Files and directories are private to the service user. Assets are fsynced, renamed and indexed only after their bytes are durable.

Recorded history includes user input, portable context, original submitted assets, assistant/tool events, and permission outcomes. It cannot contain information a backend never emits, and is not identical to the model's active context after compaction. Asset retention is currently indefinite; there is no garbage collector or total disk quota.

**Delete chat** removes the shared application history on all devices, including the raw archive and copies of conversation content in command receipts. Content-free receipts retain request IDs and hashed payload fingerprints so delayed retries cannot recreate deleted chats. Deletion keeps native agent sessions, workspace files, uploaded assets and existing backups; it does not undo changes to Zotero notes or other files. It is not a secure erase. Clearing all remote history in one action is still unsupported. If deletion is interrupted before completion, restart marks it uncertain and keeps the remaining history available; inspect it and explicitly retry deletion with a new request ID.

At restart, accepted/running commands become **uncertain**, pending approvals expire, and unfinished turns receive an error boundary. Nothing automatically replays a tool-bearing prompt. Backend death similarly preserves partial output and marks the outcome uncertain. External actions may have completed: inspect native state and the external system before retrying. With no clients, permission requests stay pending while the process is alive; they are never auto-approved. Service shutdown stops backend processes; client shutdown does not.

## Supervision, upgrades, backup and restore

### Start at boot with systemd

Use the provided **user** systemd service with lingering. This gives the same boot/logout behavior as capture-bot's system service while running with your existing agent credentials as your own user. Run the following from the repository root as that user:

```sh
mkdir -p "$HOME/.config/systemd/user" "$HOME/.config/zotero-agent"
chmod 700 "$HOME/.config/zotero-agent"
# Only on first setup; preserve an existing environment file.
if [ ! -e "$HOME/.config/zotero-agent/environment" ]; then
  install -m 600 plugin/service/environment.example "$HOME/.config/zotero-agent/environment"
fi
install -m 644 plugin/service/zotero-agent.service "$HOME/.config/systemd/user/zotero-agent.service"
```

Edit the environment file before starting. Set absolute paths, Node 24+ in `PATH`, your numeric Zotero user ID, the **existing** data directory, and the required Tailscale login allowlist. Preserve the existing backend qualification flags when migrating a working service; enable a backend's qualification flag only after its qualification has passed. Edit `WorkingDirectory` in the unit if your checkout is elsewhere. Keep the existing data directory when moving a working service under systemd.

With nvm, run `command -v node` after `nvm use 24` to find the installed binary and include its directory in the service's PATH. Systemd does not source your interactive `.bashrc` or automatically apply `nvm use`.

Wait for any active conversations to finish, then stop the old manually launched service with Ctrl-C in its terminal. The data-directory lock prevents two processes from owning the same store. Enable boot startup:

```sh
sudo loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now zotero-agent.service
systemctl --user status zotero-agent.service --no-pager
loginctl show-user "$USER" -p Linger
systemctl is-enabled tailscaled.service
```

If `Linger=yes` already, the `loginctl enable-linger` command is unnecessary. If `tailscaled.service` is disabled, run `sudo systemctl enable --now tailscaled.service`. Configure the persistent Serve route as described above. The agent unit restarts automatically after process exit; an explicit `systemctl --user stop` keeps it stopped until started again or the next boot. `KillMode=control-group` cleans up backend descendants and journal output is rate-limited. No graphical login or open terminal is required. This starts the agent service, not Zotero Desktop: local API writes and desktop synchronization still require Zotero to be running.

Routine operations:

```sh
systemctl --user restart zotero-agent.service  # only when conversations are idle
systemctl --user stop zotero-agent.service
systemctl --user start zotero-agent.service
journalctl --user -u zotero-agent.service -n 80 --no-pager
tailscale serve status
```

From an allowed Mac or explicitly allowed device connected to Tailscale, check health without any credentials in the command:

```sh
curl --fail --show-error https://readitlater.tail2115d2.ts.net:9443/v1/health
```

Use the HTTPS origin printed by your Serve configuration. A successful response is `{"version":1,"ok":true}`. HTTP 401 means neither the Tailscale login nor the device address is allowed; verify the signed-in account, or configure the exact device addresses for a tagged client. The service has no HTTP port to probe directly.

To remove only this exposure, run `tailscale serve --https=9443 off`. To disable agent startup, run `systemctl --user disable --now zotero-agent.service`. Leave lingering and other Tailscale routes intact when other services use them.

### Upgrades and backup

Before upgrading, stop the service, back up state, update the checkout and locked dependencies, run the checks, and re-run live qualification if the Codex/bridge version changed. A store with a newer schema is refused. Schema v1 does not import Mac histories or native databases.

Take a **stopped-service** backup containing:

1. The whole service data directory: SQLite store, assets, archives, workspaces and bridge versions. If copying a live database for some other purpose, use SQLite's backup mechanism; never copy only the main `.sqlite` file while WAL is active.
2. The service account's native backend state (Codex's configured state directory, usually `~/.codex`; Cursor ACP state was measured under `~/.cursor/acp-sessions`), relevant credentials/configuration and persistent memory/skills. Protect this backup as secrets.
3. The synchronized Zotero database/attachments and their independent Zotero/WebDAV recovery configuration as appropriate.

Restore under the same service account and **same absolute workspace paths**, with compatible backend versions and native state. Restore the service environment and Tailscale Serve configuration, start the service, check history, and qualify a disposable native session before continuing real work. Application transcripts alone cannot restore identical native context. Automated tests cover a stopped application-store/assets/archive/workspace copy and simulated interrupted-command recovery; a complete real native-state disaster restore remains a manual acceptance test.

## Verification and current limits

```sh
# From plugin/
npm run typecheck
npm test
npm run build
npm run test:remote
# Isolated Zotero, using the existing data/profile guards (never the active library):
ZMC_ZOTERO_BIN=/path/to/zotero npm run test:remote:zotero
# Focused authentication, credential migration, and connection-settings check:
ZMC_ZOTERO_BIN=/path/to/zotero npm run test:remote:zotero -- --auth-only
```

Authentication update verified December 7, 2026 with Node 24.23.0: all 25 remote tests pass, including missing/unknown identities, forged TCP identity headers, rejected retired credentials, private-directory permissions, stale-socket recovery and exact tagged-device grants for IPv4/IPv6. Device checks reject proxy chains, duplicate source headers, invalid addresses and Funnel requests. The focused Gecko authentication check passes Tailscale identity sign-in, rejection of another account, deletion of the obsolete saved credential, and removal of the credential field. The retired TCP port is closed and the old server credential file was removed. Boot enablement, lingering and the saved Serve route remain configured; a machine reboot has not been exercised.

The user reports successful access from another Mac. For Zotero on mini-server, the service now explicitly allows the server's own Tailscale addresses. Live HTTPS requests succeed, including checks confirming Serve overwrites caller-supplied source headers. Requests to the private listener with an unknown source or no identity remain rejected, and the existing allowed-user path still succeeds. Conversation transcripts were preserved across the service restart. A read-only check from an isolated Zotero instance on this machine successfully fetched health, both backend entries and the shared conversation list through the same HTTPS URL. This checks Zotero networking; it does not certify the full chat UI flow.

Typechecking and the production XPI build pass. The full plugin suite finished with 408 passing tests and one skip on recheck; an initial process-group cleanup timing failure also passed its isolated rerun.

The broader Gecko chat UI smoke previously reached streaming/history/cancellation but timed out waiting for distinct user/assistant DOM messages; that UI assertion remains unresolved. The focused authentication check does not certify that full UI flow.

Earlier backend qualification on December 5 used Node 24.22.3, Zotero 10.0.6, system Codex CLI 0.137.0, bridge-selected bundled Codex 0.159.3, and codex-acp 2.1.1. The live probe demonstrated native context after process restart. Deterministic tests cover server/client disconnect, concurrent sends, permissions, partial streams, response loss, native-load errors, restart recovery, settings, image restore and two instances of the existing `Chat` controller.

Still deferred or requiring qualification:

- Two physical Macs over Tailscale Serve, local citation/quote/annotation navigation and physical-page versus printed-label checks. Existing citation-opening code is unchanged.
- Ubuntu PDF lookup and group scope, changed/missing PDFs, and new annotations with real synced libraries. Portable identity/page/selection serialization is tested; the brief instructs the existing tools to use the correct library and report missing resources, but these end-to-end cases are not certified. No server text cache or PDF hash reconciliation exists yet.
- Qualification of other backends, cross-backend handoff and native-session migration. Cursor is now opt-in alongside Codex; the custom-agent resume prohibition remains intact.
- Remote Translate, custom skill management, compaction, clearing all history, native-session/workspace deletion and arbitrary workspace artifact downloads. These are explicitly disabled/rejected. Individual shared chats can be deleted from History when idle. Research skills are installed on Ubuntu; rendered diagrams and Save as note retain their existing local behavior. Submitted images can be downloaded by asset ID, but there is not yet an inline original-image viewer for reopened histories.
- Full native-state restore, richer backend readiness diagnostics, idle process eviction, account mappings for unsigned-in Macs and localized strings for the experimental connection UI.

New chats carry the model, mode and effort selected before the first prompt. Cursor reasoning effort is a separate choice, limited to the levels advertised for the selected model. Other native model parameters, such as context size and Fast, keep their Cursor-configured values. Existing chats retain their server-side settings.

Cursor uses the `clientCapabilities._meta.parameterizedModelPicker` capability to expose separate model parameters. The plugin enables it, reads per-model choices through `cursor/list_available_models`, and uses `session/set_config_option` for model and effort changes. When both a thinking toggle and effort are offered, the effort control selects the reasoning level. Older agents that return only model variants retain the variant mapping fallback.
