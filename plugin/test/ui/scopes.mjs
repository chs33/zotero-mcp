// Build preview first. Uses the real panel with the fake host; no model or Zotero writes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, openPanel, shotsDir } from "./lib.mjs";

const browser = await launch();
mkdirSync(shotsDir, { recursive: true });
const send = async (page, text) => {
  const count = await page.locator('.msg--assistant[data-state="end_turn"]').count();
  await page.evaluate(() => { window.__zmc.sim.nextAnswer = "A grounded answer."; });
  await page.locator(".cin").fill(text);
  await page.locator(".cin").press("Enter");
  await page.waitForFunction(n => window.__zmc.shadow.querySelectorAll('.msg--assistant[data-state="end_turn"]').length > n, count);
};
const paper = page => page.getByRole("button", { name: "Paper chat", exact: true });
const library = page => page.getByRole("button", { name: "Library chat", exact: true });
const switchToLibrary = async page => {
  await library(page).click();
  await page.waitForFunction(() => window.__zmc.shadow.querySelectorAll('.scope__tab[aria-pressed="true"]')[0]?.textContent === "Library chat");
};

try {
  const page = await openPanel(browser, { params: { nohistory: 1 } });
  assert.equal(await paper(page).getAttribute("aria-pressed"), "true");
  await send(page, "Question about A");
  const original = await page.evaluate(async () => (await window.__zmc.host.sessions())[0]);
  assert.equal(original.scope.kind, "paper");
  await page.evaluate(() => window.__zmc.sim.setContextChips([
    { id: "reader:PAPER002", kind: "reader", label: "Paper B", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "PAPER002", attachmentKey: "ATT00002", pageIndex: 9 } },
    { id: "selection:B", kind: "selection", label: "Selection B", text: "SECRET PASSAGE FROM B", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "PAPER002", attachmentKey: "ATT00002" } },
  ]));
  assert.ok(await page.locator(".chat").isVisible(), "another reader keeps the current conversation open");
  assert.equal(await page.locator(".scope__subject").innerText(), original.scope.label);
  await send(page, "Still about A");
  const prompt = await page.evaluate(() => window.__zmc.sim.prompts.at(-1).text);
  assert.match(prompt, /BM2004AB/);
  assert.doesNotMatch(prompt, /PAPER002|SECRET PASSAGE/);
  await page.getByRole("button", { name: "Save as a Zotero note", exact: true }).last().click();
  await page.waitForFunction(() => window.__zmc.sim.notes.length === 1);
  assert.equal(await page.evaluate(() => window.__zmc.sim.notes[0].scope.itemKey), "BM2004AB");

  await page.locator(".cin").fill("Unsent draft for A");
  await switchToLibrary(page);
  assert.equal(await page.locator(".msg--user").count(), 0);
  assert.equal(await page.locator(".cin").inputValue(), "");
  await send(page, "Library question");
  assert.doesNotMatch(await page.evaluate(() => window.__zmc.sim.prompts.at(-1).text), /SECRET PASSAGE|<zotero-context>/);
  await page.getByRole("button", { name: "Save as a Zotero note", exact: true }).last().click();
  await page.waitForFunction(() => window.__zmc.sim.notes.length === 2);
  assert.equal(await page.evaluate(() => window.__zmc.sim.notes[1].scope.kind), "library");

  await paper(page).click(); // current reader B: its conversation list
  await page.locator(".hist__paper").getByRole("button", { name: "New chat", exact: true }).click();
  await page.waitForFunction(() => window.__zmc.shadow.querySelector(".scope__subject").textContent.includes("PAPER002"));
  await send(page, "Question about B");
  const sessions = await page.evaluate(() => window.__zmc.host.sessions());
  assert.equal(sessions.length, 3);
  assert.equal(new Set(sessions.map(s => s.agentSessionId)).size, 3, "modes must not share native agent context");
  await page.evaluate(() => window.__zmc.sim.setContext("item"));
  assert.match(await page.locator(".scope__subject").innerText(), /PAPER002/);
  await paper(page).click();
  await page.locator(".hrow__main").first().click();
  await page.waitForFunction(() => window.__zmc.shadow.querySelectorAll(".msg--user").length === 2);
  assert.equal(await page.locator(".cin").inputValue(), "Unsent draft for A");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await send(page, "Another chat about A");
  assert.equal((await page.evaluate(() => window.__zmc.host.sessions())).filter(s => s.scope?.itemKey === "BM2004AB").length, 2);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("combobox", { name: "Filter conversations" }).selectOption("current");
  assert.equal(await page.locator(".hrow__main").count(), 2);
  await page.getByRole("combobox", { name: "Filter conversations" }).selectOption("library");
  assert.equal(await page.locator(".hrow__main").count(), 1);
  assert.deepEqual(page.errors, []);
  await page.context().close();
  console.log("PASS paper identity, context, note destinations, drafts, independent sessions and scoped history");

  const legacy = await openPanel(browser);
  await legacy.getByRole("button", { name: "History", exact: true }).click();
  await legacy.waitForSelector(".hrow__main");
  await legacy.locator(".hrow__main").first().click();
  await legacy.waitForSelector(".msg--assistant");
  assert.equal(await library(legacy).getAttribute("aria-pressed"), "true");
  await send(legacy, "Continue old chat");
  const oldPrompt = await legacy.evaluate(() => window.__zmc.sim.prompts.at(-1).text);
  assert.match(oldPrompt, /"kind":"library"/);
  assert.doesNotMatch(oldPrompt, /<zotero-context>/);
  assert.deepEqual(legacy.errors, []);
  await legacy.context().close();
  console.log("PASS existing paper-associated histories reopen as library chats");

  const busy = await openPanel(browser);
  await busy.evaluate(() => { window.__zmc.sim.speed = 20; });
  await busy.locator(".cin").fill("slow answer");
  await busy.locator(".cin").press("Enter");
  await busy.waitForSelector(".md--streaming");
  assert.ok(await library(busy).isDisabled());
  await busy.evaluate(() => window.__zmc.sim.setContext("area"));
  assert.ok(await busy.locator('.msg--assistant[data-state="running"]').isVisible(), "the answer stays in view during reader changes");
  assert.equal(await busy.locator(".scope__subject").innerText(), original.scope.label);
  await busy.locator(".cin").press("Escape");
  await busy.waitForSelector('.msg--assistant[data-state="cancelled"]');
  await busy.waitForFunction(() => !window.__zmc.shadow.querySelectorAll(".scope__tab")[1].disabled);
  assert.deepEqual(busy.errors, []);
  await busy.context().close();
  console.log("PASS reader switches do not interrupt local turns; scope switches wait for Stop");

  const note = await openPanel(browser, { params: { nohistory: 1 } });
  await note.evaluate(() => {
    window.__zmc.sim.nextAnswer = '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 100"><title>Paper diagram</title><rect width="240" height="100" fill="#eee"/><text x="20" y="50">Paper A</text></svg>\n```';
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      window.__releasePng = () => toBlob.apply(this, args);
    };
  });
  await note.locator(".cin").fill("Draw the paper");
  await note.locator(".cin").press("Enter");
  await note.waitForSelector('.msg--assistant[data-state="end_turn"]');
  await note.locator(".dg").hover();
  await note.getByRole("button", { name: "Add to a note", exact: true }).click();
  await note.waitForFunction(() => !!window.__releasePng);
  await switchToLibrary(note);
  await note.evaluate(() => window.__releasePng());
  await note.waitForFunction(() => window.__zmc.sim.notes.length === 1);
  assert.equal(await note.evaluate(() => window.__zmc.sim.notes[0].scope.itemKey), "BM2004AB", "an in-flight diagram save retains its original paper");
  assert.deepEqual(note.errors, []);
  await note.context().close();
  console.log("PASS diagram note destination survives switching chats during PNG export");

  for (const width of [320, 420, 700]) for (const dark of [false, true]) {
    const p = await openPanel(browser, { width, dark, params: { ctx: "selection" } });
    const overflow = await p.evaluate(() => {
      const root = window.__zmc.shadow;
      return [".scope", ".scope__tabs", ".chat", ".hd"].filter(s => {
        const el = root.querySelector(s); return el.scrollWidth > el.clientWidth + 1;
      });
    });
    assert.deepEqual(overflow, []);
    assert.equal(await p.locator(".empty h2").innerText(), "Ask about this paper");
    await p.screenshot({ path: join(shotsDir, `scope-paper-${width}-${dark ? "dark" : "light"}.png`) });
    await switchToLibrary(p);
    assert.equal(await p.locator(".empty h2").innerText(), "Ask your library");
    assert.equal(await p.locator(".cchips .chip").count(), 0);
    await p.screenshot({ path: join(shotsDir, `scope-library-${width}-${dark ? "dark" : "light"}.png`) });
    assert.deepEqual(p.errors, []);
    await p.context().close();
  }
  console.log("PASS light/dark layouts at 320, 420 and 700 pixels; screenshots saved");
} finally { await browser.close(); }
