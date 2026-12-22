// Host boundary: Zotero IDs are resolved here, never transmitted to Ubuntu.
import type { ContextChip, PanelHost } from "../types.ts";
import { RemoteClient, RemoteSession, savedConversation } from "../remote/client.ts";
import type { HistoryPage } from "../remote/client.ts";
import type { Conversation, Envelope, RemoteZoteroContext } from "../remote/protocol.ts";
import { conversationScope } from "../remote/protocol.ts";
import { contextRefLabel } from "./context.ts";

export function remoteHost(local: PanelHost, win: any): PanelHost {
  const connection = local.getSettings().connection!;
  const client = new RemoteClient(connection.url, win.fetch.bind(win), win);
  const loaded = new Map<string, HistoryPage>();
  const clientId = win.crypto.randomUUID();
  const unavailable = async (): Promise<never> => { throw new Error("This operation is not yet supported in remote mode. Manage server files and skills on Ubuntu."); };
  const host: PanelHost = {
    ...local,
    getSettings: () => ({ ...local.getSettings(), backend: local.getSettings().connection?.backendId === "cursor" ? "cursor" : "codex", translate: false }),
    async setSettings(patch) {
      if (patch.backend) {
        const registered = await client.backends();
        if (!registered.some(b => b.id === patch.backend)) throw new Error("Backend is not registered on Ubuntu");
        const { backend, ...rest } = patch;
        await local.setSettings({ ...rest, connection: { ...local.getSettings().connection!, backendId: backend } });
      } else await local.setSettings(patch);
    },
    runtime: {
      detect: () => client.backends(),
      catalog: backend => client.catalog(backend),
      start: async () => { throw new Error("Use the server conversation lifecycle"); },
    },
    remote: {
      async start(id, scope) {
        let page = id ? loaded.get(id) : undefined;
        if (id) loaded.delete(id);
        const settings = host.getSettings();
        const selections = Object.fromEntries((["model", "mode", "effort"] as const).flatMap(key => settings[key][settings.backend] ? [[key, settings[key][settings.backend]]] : []));
        const c = id ? page?.conversation ?? await client.request<Conversation>(`/conversations/${id}`)
          : (await client.wait(await client.command("create", { backendId: local.getSettings().connection?.backendId ?? "codex", title: "New conversation", scope: conversationScope(scope), ...selections }))).result as Conversation;
        const session = new RemoteSession(client, c, page?.cursor ?? 0, displayEvent);
        return { session, saved: savedConversation(c) };
      },
      async submit(session, text, chips, quotes) {
        const context: RemoteZoteroContext[] = [];
        const imageAssetIds: string[] = [];
        // Always send the full snapshot, independent of device-local context delta caches.
        for (const chip of chips) {
          const imageAssetId = chip.image ? await client.upload(chip.image.data, chip.image.mime) : undefined;
          if (imageAssetId) imageAssetIds.push(imageAssetId);
          if (chip.kind === "image") continue;
          context.push(portableContext(chip, imageAssetId));
        }
        await (session as RemoteSession).submit({ clientId, text, context, imageAssetIds, ...(quotes?.length ? { quotes } : {}) });
      },
    },
    async sessions() {
      const conversations = await client.request<Conversation[]>("/conversations");
      if (!Array.isArray(conversations)) throw new Error("This URL did not return a Zotero Agent chat list. Check that the service URL and port in Connection settings belong to Zotero Agent.");
      return conversations.map(savedConversation);
    },
    async loadEvents(id) { const page = await client.readAll(id); loaded.set(id, page); return page.events.map(displayEvent); },
    appendEvent: async () => {}, // server events must never be echoed into local storage
    async branchSession(id, request) {
      const cmd = await client.wait(await client.command("branch", request, id));
      if (request.rewind) loaded.delete(id);
      return savedConversation(await client.request<Conversation>(`/conversations/${cmd.result}`));
    },
    async deleteSession(id) {
      await client.wait(await client.command("delete", {}, id));
      loaded.delete(id);
    },
    clearHistory: unavailable,
    renameSession: async (id, title) => { await client.command("rename", { title }, id); },
    paperContext: async () => [],
    describeContext: () => ({ text: "", images: [] }),
    prepareSession: async () => ({ cwd: "", brief: "", env: {} }),
    resumeCommand: () => null,
    revealWorkspace: unavailable,
    about: () => ({ ...local.about(), workspace: "Managed on Ubuntu" }),
    skills: { ...local.skills, list: async () => [], pick: unavailable, inspect: unavailable, add: unavailable, use: unavailable },
    async doctor() {
      await client.request("/health");
      return [{ id: "backend", ok: true, label: "Ubuntu conversation service", detail: "Connected. Backend startup and library access are checked when a turn starts. Remote Translate, skill management, clearing all history and arbitrary file downloads are not yet supported." }];
    },
  };
  return host;
}

export function portableContext(chip: ContextChip, imageAssetId?: string): RemoteZoteroContext {
  const { libraryID, ...ref } = chip.ref;
  const personal = libraryID === Zotero.Libraries.userLibraryID;
  const stable = personal ? Zotero.Users.getCurrentUserID() : Zotero.Libraries.get(libraryID)?.groupID;
  if (!stable) throw new Error("Sign into Zotero sync to resolve a stable library identity before sending context");
  return { library: { kind: personal ? "user" : "group", id: String(stable) }, ...ref,
    ...(chip.text ? { selectedText: chip.text } : {}), ...(imageAssetId ? { imageAssetId } : {}) };
}

/** Resolve every history reference on the Mac displaying it, never reuse another Mac's numeric IDs. */
export function displayEvent(envelope: Envelope) {
  if (envelope.event.t !== "user" || !envelope.submission) return envelope.event;
  return { ...envelope.event, chips: envelope.submission.context.flatMap((c, i) => {
    const libraryID = c.library.kind === "user" ? Zotero.Libraries.userLibraryID : Zotero.Groups.getLibraryIDFromGroupID(Number(c.library.id));
    if (!libraryID) return []; // The snapshot is retained server-side even when this library has not synced here.
    const { library: _library, selectedText, imageAssetId: _asset, ...ref } = c;
    return [{ id: `${envelope.eventId}-${i}`, kind: c.selectedText ? "selection" as const : "reader" as const,
      label: `${contextRefLabel({ libraryID, ...ref })}${c.pageLabel ? ` · p.${c.pageLabel}` : c.pageIndex !== undefined ? ` · p.${c.pageIndex + 1}` : ""}`,
      ref: { libraryID, ...ref }, ...(selectedText ? { text: selectedText } : {}) }];
  }) };
}
