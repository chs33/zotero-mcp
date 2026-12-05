import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { id, ServiceError } from "./protocol.ts";
import type { Store } from "./store.ts";
export const MAX_ASSET = 10 * 1024 * 1024;
export interface Asset { id: string; mime: string; size: number; digest: string }
export class Assets {
  private dir: string;
  private store: Store;
  constructor(dir: string, store: Store) { this.dir = dir; this.store = store; mkdirSync(dir, { recursive: true, mode: 0o700 }); }
  put(bytes: Buffer, mime: string): Asset {
    if (bytes.length === 0 || bytes.length > MAX_ASSET) throw new ServiceError(413, "Image too large or empty");
    if (!(mime === "image/png" && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) &&
        !(mime === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)) throw new ServiceError(415, "Only PNG and JPEG images are supported");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const asset = { id: digest, digest, mime, size: bytes.length };
    const path = join(this.dir, digest);
    writeFileSync(`${path}.tmp`, bytes, { mode: 0o600, flush: true });
    renameSync(`${path}.tmp`, path);
    // fsync the directory before the DB advertises a newly renamed asset.
    syncDirectory(this.dir);
    this.store.db.prepare("INSERT OR IGNORE INTO assets VALUES (?,?)").run(digest, JSON.stringify(asset));
    return asset;
  }
  get(assetId: string): { asset: Asset; bytes: Buffer } {
    id(assetId);
    const row = this.store.db.prepare("SELECT json FROM assets WHERE id=?").get(assetId);
    if (!row) throw new ServiceError(404, "Asset not found");
    const asset: Asset = JSON.parse(row.json as string);
    const bytes = readFileSync(join(this.dir, asset.id));
    if (createHash("sha256").update(bytes).digest("hex") !== asset.digest) throw new ServiceError(500, "Asset integrity check failed");
    return { asset, bytes };
  }
}
import { openSync, closeSync, fsyncSync } from "node:fs";
function syncDirectory(dir: string): void { const fd = openSync(dir, "r"); try { fsyncSync(fd); } finally { closeSync(fd); } }
