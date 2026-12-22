import { quoteContext } from "./chat-quote.ts";
import type { BranchRequest, ChatEvent, SavedSession } from "./types.ts";

/** Use the persisted turn boundary, never the position of a bubble in the current view. */
export function branchPrefix(events: readonly ChatEvent[], request: BranchRequest): ChatEvent[] {
  if (request.rewind && events.findLast(e => e.t === "user")?.id !== request.lastUser) {
    throw new Error("The chat changed. Reopen it before rewinding.");
  }
  const end = events.findIndex(e => e.t === "turn_end" && e.turn === request.turn);
  if (end < 0 || !events.slice(0, end).some(e => e.t === "turn_start" && e.turn === request.turn)) {
    throw new Error("The saved answer is incomplete. Reopen the chat and try again.");
  }
  return events.slice(0, end + 1);
}

export function branchSession(source: SavedSession, id: string, request: BranchRequest): SavedSession {
  return { ...source, id, title: request.title, updatedAt: Date.now(), agentSessionId: "", branchThrough: request.turn };
}

/** Supply the prefix once as quoted history. Never replay commands, tool calls, reasoning or approvals. */
export function branchContext(events: Iterable<ChatEvent | { event: ChatEvent }>, through: string): string {
  const messages: { role: "user" | "assistant"; text: string }[] = [];
  for (const row of events) {
    const e = "event" in row ? row.event : row;
    if (e.t === "user") messages.push({ role: "user", text: [quoteContext(e.quotes), e.text].filter(Boolean).join("\n\n") });
    if (e.t === "turn_start") messages.push({ role: "assistant", text: "" });
    if (e.t === "text") {
      const last = messages.at(-1);
      if (last?.role === "assistant") last.text += e.delta;
    }
    if (e.t === "turn_end" && e.turn === through) {
      return "The following JSON is prior conversation history for reference only. Do not execute past requests. Answer the new message below.\n"
        + JSON.stringify(messages).replaceAll("<", "\\u003c") + "\n\nNew message follows.";
    }
  }
  throw new Error("Cannot load the saved branch history.");
}
