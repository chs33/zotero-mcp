// New upstream presentation, with only the remote service's offered backends.
import assert from "node:assert/strict";
import { launch, openPanel } from "./lib.mjs";

const browser = await launch();
try {
  const page = await openPanel(browser, { params: { nohistory: 1, ctx: "none" } });
  await page.evaluate(() => {
    const { host, sim } = window.__zmc;
    host.remote = { start: async () => { throw new Error("picker must not start a remote chat"); }, submit: async () => {} };
    host.runtime.detect = async () => [
      { id: "codex", label: "Codex", available: true },
      { id: "cursor", label: "Cursor", available: true },
    ];
    sim.setSettingsElsewhere({ backend: "cursor", connection: { mode: "remote", url: "https://fixture.invalid", backendId: "cursor" } });
  });
  await page.locator(".pick--model").click();
  await page.waitForFunction(() => window.__zmc.shadow.querySelector(".mdd__cur")?.textContent.includes("Cursor"));
  assert.equal(await page.locator(".mdd__agent").count(), 0, "agents are folded behind one row");
  await page.locator(".mdd__cur").click();
  await page.waitForFunction(() => window.__zmc.shadow.querySelectorAll(".mdd__agent").length === 2);
  assert.deepEqual(await page.locator(".mdd__agent").evaluateAll(es => es.map(e => e.dataset.id)), ["codex", "cursor"]);
  assert.equal(await page.locator('.mdd__agent[aria-checked="true"]').getAttribute("data-id"), "cursor");
  await page.locator('.mdd__agent[data-id="codex"]').click();
  await page.waitForFunction(() => window.__zmc.host.getSettings().backend === "codex");
  assert.equal(await page.locator(".mdd__agent").count(), 0, "selection returns to models");
  await page.locator(".mdd__cur").click();
  await page.locator('.mdd__agent[data-id="cursor"]').click();
  await page.waitForFunction(() => window.__zmc.host.getSettings().backend === "cursor");
  await page.locator(".mdd__cur").click();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".mdd__agent").count(), 0);
  assert.equal(await page.locator(".mdd").count(), 1, "Escape closes the agent list before the dropdown");
  assert.deepEqual(page.errors, []);
  console.log("PASS remote-only agent choices, Cursor selection and nested picker navigation");
} finally { await browser.close(); }
