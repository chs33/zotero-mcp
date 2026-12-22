// Build the preview first. Exercises selected-item navigation without real Zotero or model calls.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, openPanel, shotsDir } from "./lib.mjs";

const browser = await launch();
mkdirSync(shotsDir, { recursive: true });
const openList = p => p.getByRole("button", { name: "Paper chat", exact: true }).click();
const titles = p => p.locator(".hrow__t").allTextContents();
const seed = p => p.evaluate(async () => {
  const host = window.__zmc.host;
  const scope = host.chatScope("paper");
  for (const [id, title, subject, time] of [
    ["a1", "First discussion", scope, 100],
    ["a2", "Recent discussion", scope, 200],
    ["b1", "Other paper discussion", { ...scope, itemKey: "PAPER002", label: "Paper B" }, 300],
    ["group", "Same key in another library", { ...scope, library: { kind: "group", id: "99" } }, 400],
    ["old", "Legacy discussion", undefined, 500],
  ]) await host.appendEvent({ id, title, scope: subject, backend: "claude-code", cwd: "", agentSessionId: id, updatedAt: Date.now() + time },
    { t: "user", id: `u-${id}`, text: title, chips: [] });
});
const selectB = p => p.evaluate(() => window.__zmc.sim.setContextChips([
  { id: "item:PAPER002", kind: "item", label: "Paper B", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "PAPER002" } },
]));

try {
  const p = await openPanel(browser, { params: { nohistory: 1 } });
  await seed(p);
  const subject = await p.locator(".scope__subject").innerText();
  await p.locator(".cin").fill("Draft about A");
  await openList(p);
  await p.waitForSelector(".hrow__main");
  assert.deepEqual(await titles(p), ["Recent discussion", "First discussion"]);
  assert.equal(await p.locator(".hist__paper-title").innerText(), subject);
  assert.equal(await p.locator(".hist__scope").count(), 0, "the paper list needs no filter selection");
  await p.getByRole("searchbox").fill("First");
  await p.evaluate(() => window.__zmc.sim.setContext("selection"));
  assert.equal(await p.getByRole("searchbox").inputValue(), "First", "selection changes within a paper preserve search");
  assert.deepEqual(await titles(p), ["First discussion"]);
  await p.evaluate(() => {
    const outside = document.createElement("button");
    outside.id = "zotero-selection";
    document.body.append(outside);
    outside.focus();
  });
  await selectB(p);
  await p.waitForFunction(() => window.__zmc.shadow.querySelector(".hrow__t")?.textContent === "Other paper discussion");
  assert.deepEqual(await titles(p), ["Other paper discussion"]);
  assert.equal(await p.evaluate(() => document.activeElement.id), "zotero-selection", "following selection must not steal focus from Zotero");
  await p.locator(".hist__paper-title button").click();
  assert.equal(await p.evaluate(() => window.__zmc.sim.opened.at(-1).itemKey), "PAPER002", "the list title targets the displayed paper");
  assert.ok(await p.locator(".hist__paper").isVisible());
  await p.getByRole("button", { name: "Back to the chat", exact: true }).click();
  assert.equal(await p.locator(".scope__subject").innerText(), subject, "browsing B does not rebind the open chat");
  await p.locator(".scope__subject button").press("Enter");
  assert.equal(await p.evaluate(() => window.__zmc.sim.opened.at(-1).itemKey), "BM2004AB", "the chat title still targets A");
  assert.equal(await p.locator(".cin").inputValue(), "Draft about A");
  await openList(p);
  await p.locator(".hrow__main").click();
  assert.equal(await p.locator(".scope__subject").innerText(), "Paper B");
  assert.equal(await p.locator(".ubub__text").innerText(), "Other paper discussion");
  await p.evaluate(() => window.__zmc.sim.setContext("item"));
  await openList(p);
  await p.locator(".hist__paper").getByRole("button", { name: "New chat", exact: true }).click();
  assert.equal(await p.locator(".scope__subject").innerText(), subject);
  assert.equal(await p.locator(".msg--user").count(), 0);
  assert.equal(await p.locator(".cin").inputValue(), "", "New chat starts a fresh draft");
  await p.evaluate(() => { window.__zmc.sim.nextAnswer = "OK"; });
  await p.locator(".cin").fill("Third discussion");
  await p.locator(".cin").press("Enter");
  await p.waitForSelector('.msg--assistant[data-state="end_turn"]');
  await openList(p);
  await p.waitForFunction(() => window.__zmc.shadow.querySelectorAll(".hrow__main").length === 3);
  assert.equal((await p.evaluate(async () => (await window.__zmc.host.sessions()).find(s => !["a1", "a2", "b1", "group", "old"].includes(s.id)))).scope.itemKey, "BM2004AB");
  await p.locator('.hrow:has([aria-current="true"]) .hrow__del').click();
  await p.locator(".hrow--confirm").getByRole("button", { name: "Delete", exact: true }).click();
  await p.waitForFunction(() => window.__zmc.shadow.querySelectorAll(".hrow__main").length === 2);
  assert.ok(await p.locator(".hist__paper").isVisible(), "deleting the open chat keeps the paper list open");
  await p.evaluate(() => window.__zmc.sim.setContext("none"));
  assert.equal(await p.locator(".hrow__main").count(), 0);
  assert.ok(await p.locator(".hist__paper button").isDisabled());
  assert.ok(await p.locator(".hd").getByRole("button", { name: "New chat", exact: true }).isDisabled(), "toolbar New chat cannot fall back to the previous paper");
  await selectB(p);
  await p.waitForSelector(".hrow__main");
  await p.locator(".hd").getByRole("button", { name: "New chat", exact: true }).click();
  assert.match(await p.locator(".scope__subject").innerText(), /PAPER002/);
  assert.deepEqual(p.errors, []);
  await p.context().close();
  console.log("PASS selected-item lists, library isolation, ordering, search, draft preservation, resume, and both New chat actions");

  const nav = await openPanel(browser, { params: { nohistory: 1 } });
  await seed(nav);
  await nav.getByRole("button", { name: "Library chat", exact: true }).click();
  await nav.waitForFunction(() => window.__zmc.shadow.querySelector('.scope__tab[aria-pressed="true"]')?.textContent === "Library chat");
  await nav.locator(".cin").fill("Library draft");
  assert.equal(await nav.locator(".scope__subject button").count(), 0, "a library label has no paper target");
  await nav.evaluate(() => window.__zmc.sim.setContext("selection"));
  assert.ok(await nav.locator(".chat").isVisible(), "same-paper selection keeps Library chat open");
  await nav.evaluate(() => {
    const outside = document.createElement("button");
    outside.id = "zotero-selection";
    document.body.append(outside);
    outside.focus();
  });
  await selectB(nav);
  assert.ok(await nav.locator(".chat").isVisible(), "a different item keeps Library chat open");
  assert.equal(await nav.evaluate(() => document.activeElement.id), "zotero-selection");
  assert.equal(await nav.locator(".cin").inputValue(), "Library draft");
  assert.equal(await nav.getByRole("button", { name: "Library chat", exact: true }).getAttribute("aria-pressed"), "true");
  await nav.getByRole("button", { name: "History", exact: true }).click();
  await nav.waitForSelector(".hrow__main");
  await nav.getByRole("searchbox").fill("Other paper");
  await nav.evaluate(() => window.__zmc.sim.setContextChips([
    { id: "reader:BM2004AB", kind: "reader", label: "Paper A", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "BM2004AB", attachmentKey: "ATT00001", pageIndex: 2 } },
  ]));
  assert.ok(await nav.locator(".hist__scope").isVisible(), "a different reader keeps History open");
  assert.equal(await nav.getByRole("searchbox").inputValue(), "Other paper");
  assert.deepEqual(await titles(nav), ["Other paper discussion"]);
  await nav.getByRole("button", { name: "Back to the chat", exact: true }).click();
  await openList(nav);
  await nav.waitForSelector(".hrow__main");
  assert.deepEqual(await titles(nav), ["Recent discussion", "First discussion"], "Paper chat opens for the current reader on request");
  assert.deepEqual(nav.errors, []);
  await nav.context().close();
  console.log("PASS item and reader changes preserve Library chat, drafts, keyboard focus and History search");

  for (const width of [320, 420, 700]) for (const dark of [false, true]) {
    const p = await openPanel(browser, { width, dark, params: { nohistory: 1 } });
    await seed(p);
    await openList(p);
    await p.waitForSelector(".hrow__main");
    assert.deepEqual(await p.evaluate(() => [...window.__zmc.shadow.querySelectorAll(".vw__body, .hist__paper, .hrow")]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)), []);
    await p.screenshot({ path: join(shotsDir, `paper-list-${width}-${dark ? "dark" : "light"}.png`) });
    assert.deepEqual(p.errors, []);
    await p.context().close();
  }
  console.log("PASS paper list light/dark layouts at 320, 420 and 700 pixels");
} finally { await browser.close(); }
