import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatScope, ContextChip } from "../src/types.ts";
import { paperContext, sameScope, scopeOf } from "../src/scope.ts";
import { ChipState } from "../src/ui/context.ts";
import { FakeHost } from "../src/ui/fake-host.ts";
import { Chat } from "../src/ui/chat.ts";
import { env } from "../src/ui/dom.ts";

env.win = globalThis as typeof env.win;
const paper: ChatScope = { kind: "paper", library: { kind: "user", id: "42" }, itemKey: "PAPER001", attachmentKey: "ATT00001", label: "Paper A" };
const chip = (key = "PAPER001", libraryID = 1): ContextChip => ({ id: `reader:${key}`, kind: "reader", label: key, auto: true, pinned: false, ref: { libraryID, itemKey: key, attachmentKey: "ATT00001", pageIndex: 4 } });

test("paper scope keeps its anchor across reader changes, filters unrelated selections and respects libraries", () => {
  const own = chip();
  const selection: ContextChip = { ...own, id: "selection", kind: "selection", text: "a passage" };
  assert.deepEqual(paperContext(paper, 1, [own, selection]), [own, selection]);
  const switched = paperContext(paper, 1, [chip("PAPER002"), { ...selection, ref: { ...selection.ref, itemKey: "PAPER002" } }]);
  assert.equal(switched.length, 1);
  assert.equal(switched[0]!.ref.itemKey, "PAPER001");
  assert.equal(switched[0]!.ref.pageIndex, undefined, "don't borrow the other paper's page");
  assert.equal(paperContext(paper, 1, [chip("PAPER001", 2)])[0]!.ref.libraryID, 1);
  assert.deepEqual(paperContext(paper, undefined, [own]), [], "unavailable library must not resolve to another library");
  assert.deepEqual(paperContext({ kind: "library" }, 1, [own, selection]), []);
});

test("scope identity ignores title and attachment changes, never library identity", () => {
  assert.ok(sameScope(paper, { ...paper, label: "Renamed paper", attachmentKey: "ATT00002" }));
  assert.ok(!sameScope(paper, { ...paper, library: { kind: "group", id: "42" } }));
  assert.deepEqual(scopeOf(), { kind: "library" });
});

test("explicit attachments work in library chat and pins/dismissals cannot leak into another chat", () => {
  let current: ContextChip[] = [chip()];
  const chips = new ChipState({ currentContext: () => current });
  chips.togglePin(current[0]!);
  current = [];
  assert.equal(chips.current().length, 1);
  chips.clearAll();
  assert.deepEqual(chips.current(), []);
  chips.add(chip("PAPER002"));
  assert.equal(chips.current()[0]!.auto, false);
  chips.clearAll();
  current = [chip()];
  chips.remove(current[0]!);
  assert.deepEqual(chips.current(), []);
  chips.clearAll();
  assert.equal(chips.current().length, 1);
});

test("new and resumed chats persist scope, while old paper attachments remain library history", async t => {
  const host = new FakeHost({ speed: 0, noHistory: true });
  const chat = new Chat({ host, onChange() {}, blockReason: () => null, turnEnded() {}, setupFailed() {}, sessionChanged() {}, shownChanged() {}, expand: async text => text });
  t.after(() => chat.dispose());
  await chat.reset(paper);
  host.sim.nextAnswer = "ok";
  await chat.send("first question", []);
  assert.deepEqual(JSON.parse(host.sim.prompts[0]!.topic!), { request: "first question", paper: "Paper A" });
  const saved = (await host.sessions())[0]!;
  assert.deepEqual(saved.scope, paper);
  await chat.reset({ kind: "library" });
  await chat.load(saved);
  assert.deepEqual(chat.scope, paper);
  host.sim.nextAnswer = "ok";
  await chat.send("follow-up", []);
  assert.equal(host.sim.prompts.at(-1)!.topic, undefined);
  assert.match(host.sim.prompts.at(-1)!.text, /"kind":"paper".*"itemKey":"PAPER001"/);
  const legacy = { ...saved, id: "legacy", scope: undefined };
  await host.appendEvent(legacy, { t: "user", id: "old", text: "paper question", chips: [chip()] });
  await chat.load(legacy);
  assert.deepEqual(chat.scope, { kind: "library" });
  host.sim.nextAnswer = "ok";
  await chat.send("next question", []);
  assert.match(host.sim.prompts.at(-1)!.text, /"kind":"library"/);
  assert.equal(chat.tr.messages.filter(m => m.role === "user").length, 2);
});
