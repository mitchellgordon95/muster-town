/**
 * The research recorder (gr_oi1nj61b6t step 1, design dc_yh5nowmqhp). Loaded only for a signed-in user whose
 * /api/me.researchSession is `consented` (app.tsx imports it lazily, so a plain visit never loads rrweb or posts).
 *
 * One stream of rrweb events: the DOM (inputs that hold secrets masked, the map canvas blocked), a WebP snapshot of the
 * map every 2 s as a custom "map" event (skipped when unchanged), and an action trail as custom "action" events.
 * Chunks POST every 10 s or 512 KB, the last one with fetch keepalive on pagehide; it stops at the 60 MB cap and when
 * the session is no longer consented.
 */
import { record } from "rrweb";
import type { Api, ResearchChunk } from "../api";
import { KEEPALIVE_BYTES, isSecretField, mapEveryMs, MAX_BYTES, shouldFlush, snapshotSize, thumbHash } from "./policy";

type Ev = ResearchChunk["events"][number];

let running = false;

export async function startResearchRecording(api: Api, rsId: string): Promise<void> {
  if (running) return;
  running = true;
  const t0 = Date.now();
  const start = await api.researchStart(rsId, { clientStartMs: t0, rttMs: 0 }).catch(() => null);
  if (!start) { running = false; return; }
  const clientStartMs = Date.now();
  let seq = start.chunks.length ? Math.max(...start.chunks) + 1 : 0;
  let total = start.bytes;
  let buf: Ev[] = [];
  let bufBytes = 0;
  let bufSince = Date.now();
  const pending: ResearchChunk[] = [];
  let sending = false;
  let stopped = false;

  const push = (e: Ev) => {
    if (stopped) return;
    const n = JSON.stringify(e).length;
    buf.push(e); bufBytes += n;
    if (total + bufBytes >= MAX_BYTES - 64 * 1024) stop();
  };
  const cut = () => {
    if (!buf.length) return;
    pending.push({ seq: seq++, clientStartMs, events: buf });
    total += bufBytes;
    buf = []; bufBytes = 0; bufSince = Date.now();
  };
  const send = async () => {
    if (sending) return;
    sending = true;
    try {
      while (pending.length) {
        await api.researchChunk(rsId, pending[0]!);
        pending.shift();
      }
    } catch { /* kept in `pending`, same seq: the next tick retries and the server takes it once */ } finally { sending = false; }
  };

  const stopDom = record({
    emit: (e) => push(e as Ev),
    blockSelector: "canvas.map",
    // every text-like field goes through maskInputFn, which masks only the secret ones
    maskInputOptions: { text: true, search: true, email: true, url: true, tel: true, textarea: true, password: true },
    maskInputFn: (text, el) => {
      const i = el as HTMLInputElement;
      const secret = isSecretField({ type: i.type, name: i.name, id: i.id, autocomplete: i.autocomplete, placeholder: i.placeholder, ariaLabel: i.getAttribute("aria-label"), inMask: !!i.closest(".rr-mask") }, text);
      return secret ? "*".repeat(text.length) : text;
    },
    // a mutation-heavy pixel town: sample scroll and mouse so the DOM part stays small
    sampling: { mousemove: 100, scroll: 250, input: "last" },
    slimDOMOptions: "all",
  });
  // the start call's round trip: the skew between the two clocks is at most half of it
  record.addCustomEvent("start", { rsId, startedAt: start.startedAt, rttMs: clientStartMs - t0 });

  // ---- map snapshots ----
  const thumb = document.createElement("canvas"); thumb.width = 32; thumb.height = 18;
  const small = document.createElement("canvas");
  let lastHash = "";
  let lastMap = 0;
  const snapMap = () => {
    const every = mapEveryMs(total + bufBytes);
    if (every === null || Date.now() - lastMap < every) return;
    const map = document.querySelector<HTMLCanvasElement>("canvas.map");
    if (!map || !map.width || !map.height) return;
    lastMap = Date.now();
    const tctx = thumb.getContext("2d", { willReadFrequently: true });
    if (!tctx) return;
    tctx.drawImage(map, 0, 0, thumb.width, thumb.height);
    const hash = thumbHash(tctx.getImageData(0, 0, thumb.width, thumb.height).data);
    if (hash === lastHash) return;
    lastHash = hash;
    const box = map.getBoundingClientRect();
    const size = snapshotSize(map.width, map.height);
    small.width = size.w; small.height = size.h;
    small.getContext("2d")?.drawImage(map, 0, 0, size.w, size.h);
    record.addCustomEvent("map", { w: size.w, h: size.h, box: { x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), h: Math.round(box.height) }, webp: small.toDataURL("image/webp", 0.6) });
  };

  // ---- action trail ----
  const onHash = () => record.addCustomEvent("action", { kind: "route", hash: location.hash.slice(0, 200) });
  const onClick = (e: MouseEvent) => {
    const el = (e.target as Element | null)?.closest("button, a, [role=button], [role=tab], canvas.map");
    if (!el) return;
    if (el.matches("canvas.map")) { record.addCustomEvent("action", { kind: "map", x: e.clientX, y: e.clientY }); return; }
    const label = (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
    record.addCustomEvent("action", { kind: "press", label });
  };
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (e.key === "Enter" && t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT") && !isSecretField({ type: (t as HTMLInputElement).type, name: (t as HTMLInputElement).name })) {
      record.addCustomEvent("action", { kind: "send" });
    }
  };
  window.addEventListener("hashchange", onHash);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey, true);
  onHash();

  const tick = setInterval(() => {
    snapMap();
    if (shouldFlush(bufBytes, Date.now() - bufSince)) cut();
    void send();
  }, 1000);

  // the session ended (or consent was taken back): stop and send what is left
  const check = setInterval(() => {
    api.me().then((me) => {
      const rs = (me as { researchSession?: { id: string; status: string } | null }).researchSession;
      if (rs?.id !== rsId || rs.status !== "consented") stop();
    }, () => undefined);
  }, 60_000);

  const onHide = () => {
    cut();
    // keepalive bodies are capped at 64 KB in flight: send the oldest that fit, the rest (at most a few seconds) are lost
    let room = KEEPALIVE_BYTES;
    for (const c of pending) {
      const n = JSON.stringify(c).length;
      if (n > room) break;
      room -= n;
      void api.researchChunk(rsId, c, true);
    }
  };
  window.addEventListener("pagehide", onHide);

  function stop() {
    if (stopped) return;
    stopped = true;
    stopDom?.();
    clearInterval(tick); clearInterval(check);
    window.removeEventListener("hashchange", onHash);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    cut();
    void send();
    running = false;
  }
}
