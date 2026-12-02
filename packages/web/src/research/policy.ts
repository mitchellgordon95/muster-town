/**
 * The research recorder's rules (gr_oi1nj61b6t, design dc_yh5nowmqhp), pure so they are tested without a browser:
 * which fields are masked, when a chunk is sent, how often the map is snapshotted, when a frame counts as unchanged.
 */

/** Per session (kr_f17zyhemtq): the server refuses past this; the recorder stops just before. */
export const MAX_BYTES = 60 * 1024 * 1024;
/** Past this the map is snapshotted every 10 s instead of every 2 s. */
export const SLOW_MAP_BYTES = 40 * 1024 * 1024;
const CHUNK_BYTES = 512 * 1024;
const CHUNK_MS = 10_000;
/** fetch keepalive (pagehide) is capped by the browser at 64 KB in flight */
export const KEEPALIVE_BYTES = 60 * 1024;
const MAP_MAX_W = 640;

const SECRET = /pass(word)?|token|secret|api[\s_-]?key|credential|sk-ant/i;

/** Whether an input holds a secret: a password field, one named or labelled like a key or token, or under `.rr-mask`. */
export function isSecretField(f: { type?: string; name?: string; id?: string; autocomplete?: string; placeholder?: string; ariaLabel?: string | null; inMask?: boolean }, value = ""): boolean {
  if (f.inMask || (f.type ?? "").toLowerCase() === "password") return true;
  if ([f.name, f.id, f.autocomplete, f.placeholder, f.ariaLabel].some((s) => s && SECRET.test(s))) return true;
  return /^sk-[a-z]{2,4}-/i.test(value);
}

/** A chunk goes when it is big enough or old enough (and has something in it). */
export function shouldFlush(bytes: number, ageMs: number): boolean {
  return bytes > 0 && (bytes >= CHUNK_BYTES || ageMs >= CHUNK_MS);
}

/** How often the map is snapshotted given what is recorded so far; null = stop (at the cap). */
export function mapEveryMs(totalBytes: number): number | null {
  if (totalBytes >= MAX_BYTES - CHUNK_BYTES) return null;
  return totalBytes >= SLOW_MAP_BYTES ? 10_000 : 2_000;
}

/** The snapshot's size: the canvas scaled down to at most 640 px wide, never up. */
export function snapshotSize(w: number, h: number): { w: number; h: number } {
  if (w <= MAP_MAX_W) return { w: Math.round(w), h: Math.round(h) };
  return { w: MAP_MAX_W, h: Math.max(1, Math.round((h * MAP_MAX_W) / w)) };
}

/** A cheap hash of a small thumbnail's pixels (RGBA), coarse enough that unchanged frames match. */
export function thumbHash(rgba: ArrayLike<number>): string {
  let h = 2166136261;
  for (let i = 0; i < rgba.length; i += 4) {
    // drop the low bits so compression noise and antialiasing flicker don't count as change
    const px = ((rgba[i]! >> 3) << 10) | ((rgba[i + 1]! >> 3) << 5) | (rgba[i + 2]! >> 3);
    h = Math.imul(h ^ px, 16777619) >>> 0;
  }
  return h.toString(36);
}
