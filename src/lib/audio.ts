// Browser-only helpers; call only from effects or event handlers.

export function pcmToWav(b64: string, sampleRate = 24000): Blob {
  const bin = atob(b64);
  const pcm = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) pcm[i] = bin.charCodeAt(i);
  const buf = new ArrayBuffer(44 + pcm.length);
  const v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + pcm.length, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, pcm.length, true);
  new Uint8Array(buf, 44).set(pcm);
  return new Blob([buf], { type: "audio/wav" });
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

// ---- speech output (stoppable) ----
let gen = 0;
let stopCurrent: (() => void) | null = null;

/** Stop any speech now; pending say() calls resolve immediately. */
export function stopSpeech() {
  gen++;
  stopCurrent?.();
  stopCurrent = null;
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
}

function playBlob(blob: Blob, onStart?: () => void): Promise<void> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const a = new Audio(url);
    const end = () => { URL.revokeObjectURL(url); stopCurrent = null; resolve(); };
    a.onended = a.onerror = end;
    a.onplaying = () => onStart?.();
    stopCurrent = () => { a.pause(); end(); };
    a.play().catch(end);
  });
}

function browserSpeak(text: string, onStart?: () => void): Promise<void> {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "hi-IN";
    u.onstart = () => onStart?.();
    u.onend = u.onerror = () => { stopCurrent = null; resolve(); };
    stopCurrent = () => resolve();
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  });
}

const cache = new Map<string, Blob>();
const inflight = new Map<string, Promise<Blob>>();

function fetchVoice(text: string, tts: (t: string) => Promise<string>): Promise<Blob> {
  const hit = inflight.get(text);
  if (hit) return hit;
  const p = Promise.race([
    tts(text),
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 6000)),
  ]).then((pcm) => pcmToWav(pcm)).finally(() => inflight.delete(text));
  inflight.set(text, p);
  return p;
}

/** Speak with Gemini TTS, falling back to the browser voice after 6s or on error. Stoppable with stopSpeech(). */
export async function say(
  text: string,
  tts: (t: string) => Promise<string>,
  opts: { cache?: boolean; onStart?: (() => void) | undefined } = {},
): Promise<void> {
  stopSpeech();
  const my = gen;
  let blob = cache.get(text);
  if (!blob) {
    try {
      blob = await fetchVoice(text, tts);
      if (opts.cache) cache.set(text, blob);
    } catch {
      if (my !== gen) return;
      return browserSpeak(text, opts.onStart);
    }
  }
  if (my !== gen) return;
  return playBlob(blob, opts.onStart);
}

/** Warm the cache for fixed phrases, one at a time in the background. */
export async function preloadPhrases(list: string[], tts: (t: string) => Promise<string>) {
  for (const t of list) {
    if (cache.has(t)) continue;
    try { cache.set(t, await fetchVoice(t, tts)); } catch { /* browser voice will cover it */ }
  }
}

/** Short two-note chime plus a buzz, used after a save. */
export function chime() {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    [880, 1320].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, now + i * 0.12);
      g.gain.exponentialRampToValueAtTime(0.25, now + i * 0.12 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.25);
      o.connect(g).connect(ctx.destination);
      o.start(now + i * 0.12); o.stop(now + i * 0.12 + 0.3);
    });
    setTimeout(() => void ctx.close(), 800);
  } catch { /* no audio */ }
  navigator.vibrate?.([60, 40, 60]);
}

// ---- fast yes/no via browser speech recognition ----
type SR = {
  lang: string; interimResults: boolean; maxAlternatives: number; continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null; onend: (() => void) | null;
  start: () => void; abort: () => void;
};

export function hasSpeechRecognition(): boolean {
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w["SpeechRecognition"] || w["webkitSpeechRecognition"]);
}

/** Resolves on the first interim match, or null on no match / error / timeout. */
export function recognizeYesNo(
  match: (t: string) => "yes" | "no" | null,
  timeoutMs: number,
): { done: Promise<{ answer: "yes" | "no" | null; text: string }>; stop: () => void } {
  const w = window as unknown as Record<string, new () => SR>;
  const Ctor = w["SpeechRecognition"] || w["webkitSpeechRecognition"];
  if (!Ctor) return { done: Promise.resolve({ answer: null, text: "" }), stop: () => {} };
  const r = new Ctor();
  r.lang = "hi-IN"; r.interimResults = true; r.maxAlternatives = 3; r.continuous = true;
  let settle: (v: { answer: "yes" | "no" | null; text: string }) => void = () => {};
  let last = "";
  let finished = false;
  const done = new Promise<{ answer: "yes" | "no" | null; text: string }>((res) => { settle = res; });
  const finish = (answer: "yes" | "no" | null) => {
    if (finished) return;
    finished = true;
    window.clearTimeout(timer);
    try { r.abort(); } catch { /* already stopped */ }
    settle({ answer, text: last });
  };
  const timer = window.setTimeout(() => finish(null), timeoutMs);
  r.onresult = (e) => {
    for (let i = 0; i < e.results.length; i++) {
      const res = e.results[i];
      if (!res) continue;
      for (let j = 0; j < res.length; j++) {
        const t = res[j]?.transcript;
        if (!t) continue;
        last = t;
        const a = match(t);
        if (a) return finish(a);
      }
    }
  };
  r.onerror = () => finish(null);
  r.onend = () => finish(null);
  try { r.start(); } catch { finish(null); }
  return { done, stop: () => finish(null) };
}

// ---- recording ----
export type RecordOutcome =
  | { kind: "audio"; blob: Blob; mimeType: string }
  | { kind: "short" }
  | { kind: "nospeech" }
  | { kind: "denied" }
  | { kind: "error" };

export interface Recording {
  analyser: AnalyserNode;
  stop: () => void;
  done: Promise<RecordOutcome>;
}

export interface RecordOptions {
  /** Hard stop. */ maxMs?: number;
  /** Silence after speech that ends the take. */ silenceMs?: number;
  /** Never stop for silence before this. */ minMs?: number;
  /** Give up if no speech by then. */ noSpeechMs?: number;
}

/**
 * Records from the moment the mic opens (so the first syllable is never clipped),
 * calibrates the silence threshold from the first 300 ms of ambient noise.
 */
export async function startRecording(o: RecordOptions = {}): Promise<Recording | { kind: "denied" | "missing" | "unsupported" | "error" }> {
  if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) return { kind: "unsupported" };
  const { maxMs = 20000, silenceMs = 1500, minMs = 1000, noSpeechMs = 8000 } = o;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (e) {
    const name = (e as { name?: string }).name;
    return { kind: name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" || name === "DevicesNotFoundError" ? "missing" : "error" };
  }
  let ctx: AudioContext;
  let rec: MediaRecorder;
  try { ctx = new AudioContext(); rec = new MediaRecorder(stream); }
  catch { stream.getTracks().forEach((t) => t.stop()); return { kind: "unsupported" }; }
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const start = performance.now();
  let speechAt = 0, lastLoud = 0, heard = false, stopped = false;
  let floorSum = 0, floorN = 0, threshold = 0.08;
  const buf = new Uint8Array(analyser.fftSize);

  let stop = () => {};
  const done = new Promise<RecordOutcome>((resolve) => {
    let iv = 0;
    const finish = (forceNoSpeech = false) => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(iv);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
        if (forceNoSpeech || !heard) return resolve({ kind: "nospeech" });
        if (lastLoud - speechAt < 150) return resolve({ kind: "short" });
        const mimeType = rec.mimeType || "audio/webm";
        resolve({ kind: "audio", blob: new Blob(chunks, { type: mimeType }), mimeType });
      };
      rec.stop();
    };
    stop = () => finish();
    iv = window.setInterval(() => {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (const b of buf) { const x = (b - 128) / 128; sum += x * x; }
      const rms = Math.sqrt(sum / buf.length);
      const now = performance.now();
      const t = now - start;
      if (t < 300) {
        floorSum += rms; floorN++;
        threshold = Math.min(0.15, Math.max(0.02, (floorSum / floorN) * 3));
        if (rms < 0.08) return; // during calibration only clear speech counts
      }
      if (rms > threshold) { if (!heard) { heard = true; speechAt = now; } lastLoud = now; }
      if (!heard && t > noSpeechMs) finish(true);
      else if (heard && t > minMs && now - lastLoud > silenceMs) finish();
      else if (t > maxMs) finish();
    }, 50);
    rec.start(100);
  });
  return { analyser, stop: () => stop(), done };
}
