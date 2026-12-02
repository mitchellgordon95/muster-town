// node_modules against package-lock.json (grant gr_hi2xh8kvv3): `npm run check` and the pre-push hook ran vitest 3.2.7 on a
// desk while CI ran 5.1.1, because a desk only ran `npm install` on a fresh checkout. Before its tests, check.ts compares
// every installed package's version with the lockfile and runs `npm install` when any differs or is missing.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface LockEntry { version?: string; link?: boolean; optional?: boolean; inBundle?: boolean }

/** Lockfile packages (`node_modules/...` paths) whose installed package.json is missing or has another version. */
export function stalePackages(root: string): string[] {
  const lockPath = join(root, "package-lock.json");
  if (!existsSync(lockPath)) return [];
  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { packages?: Record<string, LockEntry> };
  const stale: string[] = [];
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path.includes("node_modules/") || entry.link || entry.inBundle || !entry.version) continue;
    const pj = join(root, path, "package.json");
    if (!existsSync(pj)) {
      // an optional dependency for another platform (claude-agent-sdk-darwin-arm64 on linux) is never installed
      if (!entry.optional) stale.push(path);
      continue;
    }
    let version: string | undefined;
    try {
      version = (JSON.parse(readFileSync(pj, "utf8")) as { version?: string }).version;
    } catch {
      version = undefined;
    }
    if (version !== entry.version) stale.push(path);
  }
  return stale;
}
