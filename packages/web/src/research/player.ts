/**
 * rrweb's Replayer behind a small handle (gr_oi1nj61b6t step 2). Loaded lazily by ResearchSheet, so only an admin who opens
 * a replay downloads rrweb. The Replayer draws the recorded page in a sandboxed iframe (no scripts run); a map snapshot
 * <img> sits over the map's box inside the same wrapper, so the one CSS scale fits both to the stage.
 */
import { Replayer, type eventWithTime } from "rrweb";
import "rrweb/dist/style.css";
import type { RecEvent } from "./replay";

type Frame = { webp: string; box: { x: number; y: number; w: number; h: number } };

export interface Player {
  /** play from an offset (ms from the first event) */
  play(offset: number): void;
  pause(offset?: number): void;
  /** ms from the first event */
  time(): number;
  speed(n: number): void;
  /** the recorded viewport */
  view(): { w: number; h: number };
  /** show a map snapshot over its box (null hides it) */
  map(frame: Frame | null): void;
  /** scale the recorded page and centre it in a `w × h` px stage */
  fit(scale: number, stage: { w: number; h: number }): void;
  destroy(): void;
}

export function createPlayer(root: HTMLElement, events: RecEvent[], onFinish: () => void, onResize: () => void): Player {
  const meta = events.find((e) => e.type === 4)?.data as { width?: number; height?: number } | undefined;
  let view = { w: meta?.width ?? 1280, h: meta?.height ?? 720 };
  const r = new Replayer(events as unknown as eventWithTime[], { root, skipInactive: false, mouseTail: false, showWarning: false, triggerFocus: false, speed: 1 });
  r.on("finish", onFinish);
  r.on("resize", (d) => { const s = d as { width: number; height: number }; view = { w: s.width, h: s.height }; onResize(); });
  // the map snapshot: the background of the replayed (blocked, so blank) map canvas, under the HUD and panels as the friend
  // saw them; an <img> over the map's box only when the page has no such element
  const img = document.createElement("img");
  img.className = "research-map-shot";
  img.alt = "The friend's map at this moment";
  img.hidden = true;
  r.wrapper.appendChild(img);
  let frame: Frame | null = null;
  const paint = () => {
    const canvas = r.iframe.contentDocument?.querySelector<HTMLElement>(".map");
    if (canvas) {
      img.hidden = true;
      const bg = frame ? `url("${frame.webp}")` : "none";
      if (canvas.style.backgroundImage !== bg) Object.assign(canvas.style, { backgroundImage: bg, backgroundSize: "100% 100%", imageRendering: "pixelated" });
      return;
    }
    if (!frame) { img.hidden = true; return; }
    if (img.getAttribute("src") !== frame.webp) img.src = frame.webp;
    Object.assign(img.style, { left: `${frame.box.x}px`, top: `${frame.box.y}px`, width: `${frame.box.w}px`, height: `${frame.box.h}px` });
    img.hidden = false;
  };
  // a seek rebuilds the replayed page: paint again whenever it may have
  const repaint = setInterval(paint, 250);
  r.pause(0);
  return {
    play: (offset) => r.play(offset),
    pause: (offset) => r.pause(offset),
    time: () => r.getCurrentTime(),
    speed: (n) => r.setConfig({ speed: n }),
    view: () => view,
    map(f) { frame = f; paint(); },
    fit(scale, stage) {
      const left = Math.max(0, (stage.w - view.w * scale) / 2), top = Math.max(0, (stage.h - view.h * scale) / 2);
      Object.assign(r.wrapper.style, { transform: `scale(${scale})`, transformOrigin: "0 0", left: `${left}px`, top: `${top}px` });
    },
    destroy() { clearInterval(repaint); r.pause(); r.destroy(); },
  };
}
