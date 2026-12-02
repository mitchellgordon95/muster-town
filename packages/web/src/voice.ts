/**
 * The research guide's voice (grant gr_00h0bqmpiv step 3), two ways; research.tsx's mic button picks one.
 * - `startLiveVoice`: a live call to the speech service (OpenAI realtime over WebRTC) with the one-minute client key the
 *   server minted (POST /api/research/voice). The mic goes up, the guide's voice comes down; each side's words arrive on the
 *   data channel as they are written down and go to `onLine` (the caller saves them to the transcript). Before the friend
 *   speaks, what is on their screen now goes to the guide as a message, when it changed.
 * - `listenOnce` and `speak`: the browser's own speech (Chrome, Edge, Safari): one spoken question written down, then the
 *   text guide's answer read aloud. No key, no call.
 */

const CALLS_URL = "https://api.openai.com/v1/realtime/calls";

export interface LiveVoice { stop(): void }

export async function startLiveVoice(o: {
  clientKey: string;
  screen: () => string;
  onLine: (speaker: "friend" | "guide", text: string) => void;
  onState: (s: "listening" | "speaking" | "stopped") => void;
  onError: (message: string) => void;
}): Promise<LiveVoice> {
  const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
  const pc = new RTCPeerConnection();
  const out = new Audio();
  out.autoplay = true;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    try { dc.close(); } catch { /* already closed */ }
    pc.close();
    for (const t of mic.getTracks()) t.stop();
    out.srcObject = null;
    o.onState("stopped");
  };
  pc.ontrack = (e) => { out.srcObject = e.streams[0] ?? null; };
  pc.onconnectionstatechange = () => { if (pc.connectionState === "failed" || pc.connectionState === "closed") stop(); };
  for (const t of mic.getAudioTracks()) pc.addTrack(t, mic);
  const dc = pc.createDataChannel("oai-events");
  let lastScreen = "";
  const sendScreen = () => {
    const now = o.screen();
    if (now === lastScreen || dc.readyState !== "open") return;
    lastScreen = now;
    dc.send(JSON.stringify({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: `What is on the friend's screen now:\n${now}` }] } }));
  };
  dc.onopen = () => { lastScreen = o.screen(); o.onState("listening"); };
  dc.onmessage = (m) => {
    let ev: { type?: string; transcript?: string; error?: { message?: string } };
    try { ev = JSON.parse(String(m.data)); } catch { return; }
    switch (ev.type) {
      case "input_audio_buffer.speech_started": sendScreen(); break;
      case "conversation.item.input_audio_transcription.completed": if (ev.transcript?.trim()) o.onLine("friend", ev.transcript.trim()); break;
      case "response.output_audio_transcript.done": if (ev.transcript?.trim()) o.onLine("guide", ev.transcript.trim()); break;
      case "response.created": o.onState("speaking"); break;
      case "response.done": o.onState("listening"); break;
      case "error": o.onError(ev.error?.message ?? "The voice call had an error."); break;
    }
  };
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const r = await fetch(CALLS_URL, { method: "POST", body: offer.sdp, headers: { authorization: `Bearer ${o.clientKey}`, "content-type": "application/sdp" } });
    if (!r.ok) throw new Error(`The voice call could not start (${r.status}).`);
    await pc.setRemoteDescription({ type: "answer", sdp: await r.text() });
  } catch (e) {
    stop();
    throw e;
  }
  return { stop };
}

interface Recognition {
  lang: string; interimResults: boolean; maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; abort(): void;
}
type RecognitionCtor = new () => Recognition;
const recognitionCtor = (): RecognitionCtor | undefined => {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

/** Whether this browser can write down speech by itself (Chrome, Edge, Safari; not Firefox). */
export const browserSpeech = () => typeof window !== "undefined" && !!recognitionCtor() && "speechSynthesis" in window;

/** Listen for one spoken question: resolves with what was said ("" if nothing); `cancel` stops listening. */
export function listenOnce(): { result: Promise<string>; cancel: () => void } {
  const Ctor = recognitionCtor();
  if (!Ctor) return { result: Promise.reject(new Error("This browser cannot listen. Type to the guide instead.")), cancel: () => undefined };
  const rec = new Ctor();
  rec.lang = navigator.language || "en-US";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  const result = new Promise<string>((resolve, reject) => {
    let said = "";
    rec.onresult = (e) => { said = Array.from(e.results).map((r) => r[0]?.transcript ?? "").join(" ").trim(); };
    rec.onerror = (e) => { if (e.error === "no-speech" || e.error === "aborted") resolve(""); else reject(new Error(e.error === "not-allowed" ? "The microphone is blocked. Allow it in the address bar, or type instead." : `Listening failed (${e.error}).`)); };
    rec.onend = () => resolve(said);
  });
  rec.start();
  return { result, cancel: () => rec.abort() };
}

/** Read the guide's answer aloud with the browser's voice; resolves when it is done. */
export function speak(text: string): Promise<void> {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = navigator.language || "en-US";
    u.onend = () => resolve();
    u.onerror = () => resolve();
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  });
}
