// Isolated Gecko regression: npm run test:remote:zotero -- --auth-only
async function main(ctx) {
  const { Zotero, win } = ctx;
  const check = (v, message) => { if (!v) throw new Error(message); };
  const url = ctx.env("ZMC_REMOTE_URL"), deniedUrl = ctx.env("ZMC_REMOTE_DENIED_URL");
  check(url && deniedUrl, "Use the remote-zotero harness");
  Zotero.Prefs.set("extensions.zotero-chat.settings", JSON.stringify({ welcomed: true, followFocus: false, connection: { mode: "remote", url, backendId: "codex" } }), true);
  // Seed the retired credential only to verify that upgrading removes it.
  const query = { origin: "chrome://zotero-chat", httpRealm: "remote-service API key" };
  for (const login of await Services.logins.searchLoginsAsync(query)) Services.logins.removeLogin(login);
  const LoginInfo = Components.Constructor("@mozilla.org/login-manager/loginInfo;1", Ci.nsILoginInfo, "init");
  await Services.logins.addLoginAsync(new LoginInfo(query.origin, null, query.httpRealm, "api-key", "obsolete", "", ""));
  await ctx.waitFor(() => typeof win.ZoteroPane.collectionsView?._requireSingleSelection === "function", "collections view initialized");
  const bundle = ctx.plugin.panel();
  check(bundle.host.remote, "remote host selected");
  await ctx.waitFor(async () => !(await Services.logins.searchLoginsAsync(query)).length, "retired credential removed");
  check((await bundle.host.doctor())[0].ok, "Tailscale identity authenticates through Gecko without a credential");
  check(Array.isArray(await bundle.host.sessions()), "conversations load");
  const rejected = await win.fetch(deniedUrl + "/v1/health", { credentials: "omit" });
  check(rejected.status === 401, "non-allowlisted identity rejected");
  ctx.plugin.windows.get(win).show();
  const root = await ctx.waitFor(() => win.document.getElementById("zmc-root")?.shadowRoot, "panel rendered");
  const settings = await ctx.waitFor(() => [...root.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "Settings"), "Settings button");
  settings.click();
  await ctx.waitFor(() => root.textContent.includes("Save connection"), "connection settings");
  check(!root.querySelector('input[aria-label="Service token"]') && !root.textContent.includes("Application token"), "credential field removed");
  check(root.textContent.includes("Your Tailscale account signs you in automatically"), "automatic sign-in explained");
  return { tailscaleIdentity: true, deniedIdentity: true, retiredCredentialRemoved: true, noCredentialField: true };
}
