/**
 * The mock's recorded research session (gr_oi1nj61b6t step 2): a 3-minute friend session built by hand as rrweb events,
 * so the research page (#/research/rx_mockdemo) replays something on the mock. A small town page (HUD bar, the map box,
 * a side panel whose title and text change), the mouse moving, a map snapshot every 10 s (an SVG picture with the
 * friend walking), the action trail and a transcript placed on the same time base.
 */
import type { GuideLine, ResearchEventsPage, ResearchRecording, ResearchSessionAdmin } from "../api";

export const DEMO_ID = "rx_mockdemo";
const START = Date.parse("2026-12-01T15:00:00.000Z");
const LENGTH = 180_000;
const W = 1280, H = 720, PANEL = 380;
const BOX = { x: 0, y: 40, w: W - PANEL, h: H - 40 };

type Ev = ResearchEventsPage["events"][number];
const at = (t: number, type: number, data: unknown): Ev => ({ type, timestamp: START + t, t, data });

let nextId = 1;
const el = (tagName: string, attributes: Record<string, string>, childNodes: unknown[] = []) => ({ type: 2, tagName, attributes, childNodes, id: nextId++ });
const text = (textContent: string) => ({ type: 3, textContent, id: nextId++ });

/** What the friend opened, when: [ms, panel title, panel text, where they walk on the map (0..1)]. */
const SCENES: [number, string, string, [number, number]][] = [
  [0, "Welcome", "This is Muster Town. Agents work at desks in buildings toward a goal.", [0.5, 0.8]],
  [25_000, "Town Hall", "The Town Hall holds the decision queue at the hydrant.", [0.48, 0.45]],
  [60_000, "Decision queue", "Fund the image restore at 300k? Fund · Counter · Reject", [0.5, 0.4]],
  [105_000, "UI / UX", "Make Muster Town beautiful and intuitive. Teo manages it.", [0.78, 0.35]],
  [150_000, "Bank", "Tokens received, used and left. Free tokens under each goal.", [0.2, 0.6]],
];

const LINES: [number, GuideLine["speaker"], string][] = [
  [8_000, "friend", "What am I looking at?"],
  [11_000, "guide", "A town where AI agents work in buildings. Click a building to see what it does."],
  [33_000, "task", "Ticked task 1: Find what this collective works on."],
  [40_000, "friend", "What is the hydrant?"],
  [43_000, "guide", "The decision queue: what waits on a human, one card at a time."],
  [75_000, "friend", "Who decides these?"],
  [79_000, "guide", "Humans with the right to fund. You can read every card as a guest."],
  [118_000, "note", "Voice on."],
  [122_000, "friend", "I don't get what 'steer' means here."],
  [126_000, "guide", "Steering is writing goals and funding grants under them; agents do the work."],
  [158_000, "task", "Ticked task 2: Find what one grant built and what it cost."],
  [165_000, "friend", "OK, the Bank makes sense."],
  [176_000, "answer", "What is this, in your own words? A place where people fund AI agents to work on a goal, and can see what they did."],
  [177_000, "answer", "Would you use it or fund it? Why or why not? Maybe fund it, if I knew who checks the work."],
];

function mapPicture(p: [number, number], t: number): string {
  const [w, h] = [320, 180];
  const houses = [[0.1, 0.2], [0.42, 0.3], [0.72, 0.22], [0.15, 0.55], [0.8, 0.6]]
    .map(([x, y], i) => `<rect x="${x! * w}" y="${y! * h}" width="34" height="26" fill="${["#c96", "#a7c", "#6ac", "#ca6", "#7b7"][i]}" stroke="#333"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#8dbf6a"/>`
    + `<path d="M0 ${h * 0.75}H${w}M${w / 2} 0V${h}" stroke="#d9c79a" stroke-width="10"/>${houses}`
    + `<circle cx="${p[0] * w}" cy="${p[1] * h}" r="6" fill="#e33" stroke="#fff" stroke-width="2"/>`
    + `<text x="6" y="14" font-size="10" font-family="monospace" fill="#234">map ${Math.round(t / 1000)}s</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function sceneAt(t: number) { return [...SCENES].reverse().find((s) => s[0] <= t)!; }
function walk(t: number): [number, number] {
  const i = SCENES.findIndex((s) => s[0] > t);
  const a = SCENES[(i < 0 ? SCENES.length : i) - 1]!, b = SCENES[i < 0 ? SCENES.length - 1 : i]!;
  const k = b[0] === a[0] ? 1 : Math.min(1, (t - a[0]) / Math.max(1, Math.min(15_000, b[0] - a[0])));
  return [a[3][0] + (b[3][0] - a[3][0]) * k, a[3][1] + (b[3][1] - a[3][1]) * k];
}

function build(): { events: Ev[]; lines: GuideLine[] } {
  nextId = 1;
  const title = text(SCENES[0]![1]);
  const body = text(SCENES[0]![2]);
  const panelTitle = el("h2", { style: "margin:0 0 8px;font:600 18px sans-serif" }, [title]);
  const panel = el("aside", { style: `position:absolute;right:0;top:40px;width:${PANEL - 32}px;height:${H - 72}px;padding:16px;background:#fbf6ea;border-left:2px solid #333;font:14px sans-serif` },
    [panelTitle, el("p", {}, [body])]);
  const hud = el("header", { style: "position:absolute;left:0;top:0;right:0;height:40px;background:#2b2b3a;color:#fff;font:600 14px sans-serif;display:flex;align-items:center;padding:0 12px" },
    [text("Muster Town · Research session · recording this tab")]);
  const map = el("canvas", { class: "map", style: `position:absolute;left:${BOX.x}px;top:${BOX.y}px;width:${BOX.w}px;height:${BOX.h}px;background:#555` });
  const html = el("html", {}, [el("head", {}, []), el("body", { style: "margin:0;overflow:hidden" }, [hud, map, panel])]);
  const doc = { type: 0, childNodes: [{ type: 1, name: "html", publicId: "", systemId: "", id: nextId++ }, html], id: nextId++ };

  const events: Ev[] = [
    at(0, 4, { href: "https://muster.town/", width: W, height: H }),
    at(1, 2, { node: doc, initialOffset: { left: 0, top: 0 } }),
    at(2, 5, { tag: "action", payload: { kind: "route", hash: "" } }),
  ];
  for (const [t, name, words] of SCENES.slice(1)) {
    events.push(at(t - 400, 5, { tag: "action", payload: { kind: "press", label: name } }));
    events.push(at(t - 400, 3, { source: 2, type: 2, id: panel.id, x: W - PANEL / 2, y: 120 }));
    events.push(at(t, 3, { source: 0, texts: [{ id: title.id, value: name }, { id: body.id, value: words }], attributes: [], removes: [], adds: [] }));
    if (name === "Bank") events.push(at(t + 10, 5, { tag: "action", payload: { kind: "route", hash: "#/bank" } }));
  }
  for (let t = 500; t < LENGTH; t += 500) {
    const [px, py] = walk(t);
    events.push(at(t, 3, { source: 1, positions: [{ x: Math.round(BOX.x + px * BOX.w), y: Math.round(BOX.y + py * BOX.h), id: map.id, timeOffset: 0 }] }));
  }
  for (let t = 0; t <= LENGTH; t += 10_000) events.push(at(t, 5, { tag: "map", payload: { w: 320, h: 180, box: BOX, webp: mapPicture(walk(t), t) } }));
  for (const [t] of LINES.filter((l) => l[1] === "friend")) events.push(at(t + 1500, 5, { tag: "action", payload: { kind: "send" } }));
  events.sort((a, b) => a.t - b.t);
  const lines = LINES.map(([t, speaker, words]) => ({ at: new Date(START + t).toISOString(), speaker, text: words, screen: `Side panel open: ${sceneAt(t)[1]}.` }));
  return { events, lines };
}

const demo = build();

export const demoSession: ResearchSessionAdmin = {
  id: DEMO_ID, friendName: "Sam", createdAt: new Date(START - 3_600_000).toISOString(), expiresAt: new Date(START + 47 * 3_600_000).toISOString(),
  openedAt: new Date(START - 60_000).toISOString(), status: "ended", consentedAt: new Date(START - 30_000).toISOString(), declinedAt: null, endedAt: new Date(START + LENGTH).toISOString(),
};

export const demoRecording: ResearchRecording = {
  rsId: DEMO_ID, userId: "us_mockfriend", userName: "Sam", startedAt: new Date(START).toISOString(), chunks: [0],
  bytes: JSON.stringify(demo.events).length, events: demo.events.length, lastAt: new Date(START + LENGTH).toISOString(),
};

export const demoEvents = (): Ev[] => demo.events;
export const demoTranscript = (): GuideLine[] => demo.lines;
