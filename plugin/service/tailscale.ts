import { lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isIP } from "node:net";

/** A single Tailscale address, never a proxy chain, subnet, LAN or loopback IP. */
export function tailscaleAddress(value: string): string | undefined {
  if (isIP(value) === 4) {
    const [first, second] = value.split(".").map(Number);
    return first === 100 && second! >= 64 && second! <= 127 ? value : undefined;
  }
  if (isIP(value) === 6) {
    const normalized = new URL(`http://[${value}]`).hostname.slice(1, -1);
    return normalized.startsWith("fd7a:115c:a1e0:") ? normalized : undefined;
  }
  return undefined;
}

/** Call only while holding the service data-directory lock (service/start.sh).
 * Serve runs as root and can reach this socket; other local accounts cannot.
 * Same-user processes and root are already trusted with the service's data.
 */
export function prepareTailscaleSocket(directory: string): string {
  const dataStat = lstatSync(directory);
  if (!dataStat.isDirectory() || dataStat.uid !== process.getuid?.() || (dataStat.mode & 0o777) !== 0o700) {
    throw new Error("Tailscale service data directory must be owned by the service user with mode 0700");
  }
  const parent = join(directory, "tailscale");
  mkdirSync(parent, { mode: 0o700, recursive: true });
  const stat = lstatSync(parent);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) {
    throw new Error("Tailscale socket directory must be owned by the service user with mode 0700");
  }
  const socket = join(parent, "agent.sock");
  if (Buffer.byteLength(socket) > 103) throw new Error("Tailscale socket path is too long; use a shorter service data directory");
  try {
    const old = lstatSync(socket);
    if (!old.isSocket() || old.uid !== process.getuid?.()) throw new Error("Refusing to replace a non-socket or foreign-owned Tailscale socket");
    unlinkSync(socket); // stale after a crash; the service lock excludes another owner
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return socket;
}
