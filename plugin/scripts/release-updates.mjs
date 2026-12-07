// Regenerate updates.json, the manifest Zotero polls (addon.json "updateUrl") to find a newer version.
//   node scripts/release-updates.mjs <tag | xpi-url> [--xpi <file>]
//
// plugin-release.yml runs this after building, then publishes the XPI and updates.json together.
// Installed plugins read updates.json from the latest GitHub release.
// Hash the exact file being published, not a separate rebuild: zip output is not reproducible,
// so a rebuild hashes differently and Zotero would refuse the update. --xpi hashes that file
// locally instead of fetching an existing release. The version comes from addon.json.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const addon = JSON.parse(readFileSync(join(root, "addon.json"), "utf8"));

const args = process.argv.slice(2);
const xpiFlag = args.indexOf("--xpi");
const file = xpiFlag >= 0 ? args.splice(xpiFlag, 2)[1] : null;
const [target] = args;
if (!target || (xpiFlag >= 0 && !file)) {
  console.error("usage: node scripts/release-updates.mjs <tag | xpi-url> [--xpi <file>]");
  process.exit(2);
}
const url = /^https?:\/\//.test(target) ? target : `${addon.homepage}/releases/download/${target}/${addon.slug}.xpi`;

let bytes;
if (file) {
  bytes = readFileSync(file);
} else {
  const res = await fetch(url);
  if (!res.ok) {
    console.error(`${url}: HTTP ${res.status}. Is the release published with ${addon.slug}.xpi attached?`);
    process.exit(1);
  }
  bytes = Buffer.from(await res.arrayBuffer());
}

const manifest = {
  addons: {
    [addon.id]: {
      updates: [{
        version: addon.version,
        update_link: url,
        update_hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
        applications: { zotero: { strict_min_version: addon.minZotero } },
      }],
    },
  },
};
writeFileSync(join(root, "updates.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`updates.json: ${addon.id} ${addon.version} -> ${url}`);
