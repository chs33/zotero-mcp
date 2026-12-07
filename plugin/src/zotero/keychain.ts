// API keys live in the OS keychain through Zotero's login manager, never in prefs.js.
import type { BackendId } from "../types.ts";

const ORIGIN = "chrome://zotero-chat";

/** The variable each backend reads its key from. pi has none: it runs on whatever the user configured for it. */
export const API_KEY_ENV: Partial<Record<BackendId, string>> = {
  "claude-code": "ANTHROPIC_API_KEY",
  codex: "OPENAI_API_KEY",
};

type CredentialId = BackendId;
const realm = (backend: CredentialId) => `${backend} API key`;

async function find(backend: CredentialId): Promise<any | null> {
  const logins = await Services.logins.searchLoginsAsync({ origin: ORIGIN, httpRealm: realm(backend) });
  return logins[0] ?? null;
}

export async function getApiKey(backend: CredentialId): Promise<string | null> {
  return (await find(backend))?.password ?? null;
}

export async function setApiKey(backend: CredentialId, key: string | null): Promise<void> {
  const existing = await find(backend);
  if (existing) Services.logins.removeLogin(existing);
  if (!key) return;
  const LoginInfo = Components.Constructor("@mozilla.org/login-manager/loginInfo;1", Ci.nsILoginInfo, "init");
  await Services.logins.addLoginAsync(new LoginInfo(ORIGIN, null, realm(backend), "api-key", key, "", ""));
}

/** One-way cleanup for clients upgrading from the retired remote shared secret. */
export async function removeLegacyRemoteCredential(): Promise<void> {
  const logins = await Services.logins.searchLoginsAsync({ origin: ORIGIN, httpRealm: "remote-service API key" });
  for (const login of logins) {
    try { Services.logins.removeLogin(login); }
    catch (e) {
      // Multiple windows may race to remove the same obsolete entry.
      const remaining = await Services.logins.searchLoginsAsync({ origin: ORIGIN, httpRealm: "remote-service API key" });
      if (remaining.some((entry: any) => entry.guid === login.guid)) throw e;
    }
  }
}
