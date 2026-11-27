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

function playBlob(blob: Blob): Promise<void> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const a = new Audio(url);
    a.onended = a.onerror = () => { URL.revokeObjectURL(url); resolve(); };
    a.play().catch(() => resolve());
  });
}

function browserSpeak(text: string): Promise<void> {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "hi-IN";
    u.onend = u.onerror = () => resolve();
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  });
}

const cache = new Map<string, Blob>();

/** Speak with Gemini TTS, falling back to the browser voice after 6s or on error. */
export async function say(text: string, tts: (t: string) => Promise<string>, cacheIt = false): Promise<void> {
  let blob = cache.get(text);
  if (!blob) {
    try {
      const pcm = await Promise.race([
        tts(text),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 6000)),
      ]);
      blob = pcmToWav(pcm);
      if (cacheIt) cache.set(text, blob);
    } catch {
      return browserSpeak(text);
    }
  }
  return playBlob(blob);
}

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

export async function startRecording(): Promise<Recording | { kind: "denied" | "error" }> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    const name = (e as { name?: string }).name;
    return { kind: name === "NotAllowedError" || name === "SecurityError" ? "denied" : "error" };
  }
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);
  const rec = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const start = performance.now();
  let speechAt = 0, lastLoud = 0, heard = false, stopped = false;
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
        const dur = (performance.now() - start) / 1000;
        if (forceNoSpeech || !heard) return resolve({ kind: "nospeech" });
        if (dur < 0.7 || performance.now() - speechAt < 300) return resolve({ kind: "short" });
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
      if (rms > 0.04) { if (!heard) { heard = true; speechAt = now; } lastLoud = now; }
      if (!heard && now - start > 8000) finish(true);
      else if (heard && now - lastLoud > 2000) finish();
      else if (now - start > 20000) finish();
    }, 100);
    rec.start(250);
  });
  return { analyser, stop: () => stop(), done };
}
