import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Square, Check, X, RotateCcw, Trash2 } from "lucide-react";
import {
  listen, speak, getToday, getWeek, saveEntries, deleteEntry, getLast,
} from "@/lib/ledger.functions";
import {
  checkLog, computeTotals, confirmSpeech, totalsSpeech, formatINR, categoryLabel, isDuplicate,
  type ListenResult, type ParsedEntry, type Totals,
} from "@/lib/ledger";
import { say, startRecording, blobToBase64, type Recording } from "@/lib/audio";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "RaahKhata राहखाता — ड्राइवरों का आवाज़ वाला हिसाब" },
      { name: "description", content: "Ola, Uber, Rapido ड्राइवरों के लिए बोलकर कमाई और खर्चा लिखने वाला खाता।" },
      { property: "og:title", content: "RaahKhata राहखाता" },
      { property: "og:description", content: "Voice-first income and expense ledger for cab drivers in India." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Home,
});

type Phase = "idle" | "listening" | "processing" | "confirming" | "saving";
type Pending =
  | { kind: "save"; entries: ParsedEntry[]; transcript: string }
  | { kind: "delete"; id: string; label: string };
type Row = { id: string; type: string; category: string; amount: number; note: string | null; created_at: string };

const P = {
  greet: "राहखाता में स्वागत है, बोलिए",
  unclear: "आवाज़ साफ़ नहीं आई, दोबारा बोलिए।",
  notMoney: "हिसाब समझ नहीं आया",
  saved: "सेव हो गया।",
  discard: "ठीक है, दोबारा बोलिए।",
  error: "कुछ गड़बड़ हुई, दोबारा बोलिए",
  nudge: "बोलिए, मैं सुन रहा हूँ",
  dup: "दोबारा जोड़ा? हाँ या नहीं?",
  yesno: "हाँ या नहीं बोलिए।",
  deleted: "आख़िरी एंट्री हटा दी।",
  nothing: "कोई एंट्री नहीं है।",
};
const FIXED = new Set(Object.values(P));

const SAMPLES = [
  "Aaj Uber se 1800 kamaye, CNG 600 ka bharwaya",
  "Rapido se dhai sau aur chai pe pachaas kharcha",
  "Aaj ka hisaab batao",
];

function Home() {
  const listenFn = useServerFn(listen);
  const speakFn = useServerFn(speak);
  const todayFn = useServerFn(getToday);
  const weekFn = useServerFn(getWeek);
  const saveFn = useServerFn(saveEntries);
  const deleteFn = useServerFn(deleteEntry);
  const lastFn = useServerFn(getLast);

  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [pending, setPending] = useState<Pending | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [heard, setHeard] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState<{ label: string; t: Totals } | null>(null);
  const [denied, setDenied] = useState(false);
  const [failed, setFailed] = useState(false);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);

  const greeted = useRef(false);
  const recRef = useRef<Recording | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const missingRef = useRef<{ entries: ParsedEntry[]; index: number; transcript: string } | null>(null);
  const lastInput = useRef<{ text: string } | { audio: string; mimeType: string } | null>(null);
  pendingRef.current = pending;

  useEffect(() => {
    let id = localStorage.getItem("raahkhata-device");
    if (!id) { id = crypto.randomUUID(); localStorage.setItem("raahkhata-device", id); }
    setDeviceId(id);
  }, []);

  const refresh = useCallback(async (id: string) => {
    const r = await todayFn({ data: { deviceId: id } });
    setRows(r);
    return r;
  }, [todayFn]);

  useEffect(() => { if (deviceId) void refresh(deviceId).catch(() => {}); }, [deviceId, refresh]);

  const talk = useCallback(async (text: string) => {
    setStatus(text);
    await say(text, async (t) => (await speakFn({ data: { text: t } })).pcm, FIXED.has(text));
  }, [speakFn]);

  // eslint-disable-next-line prefer-const
  let record: (auto?: boolean) => Promise<void>;

  const handleResult = useCallback(async (r: ListenResult, transcript: string): Promise<boolean> => {
    if (!deviceId) return false;
    setHeard(r.heard_text || transcript);
    const p = pendingRef.current;

    // Answering "how much was X?"
    const miss = missingRef.current;
    if (miss && !p) {
      missingRef.current = null;
      const amt = r.entries.find((e) => e.amount)?.amount ?? null;
      if (!amt || r.confidence === "low") { await talk(P.unclear); return false; }
      const entries = miss.entries.map((e, i) => (i === miss.index ? { ...e, amount: amt } : e));
      return handleResult({ ...r, intent: "log", confidence: "high", entries }, miss.transcript);
    }

    if (p) {
      if (r.intent === "confirm_yes") {
        setPhase("saving");
        if (p.kind === "save") {
          await saveFn({ data: { deviceId, transcript: p.transcript, entries: p.entries.map((e) => ({ ...e, amount: e.amount ?? 0 })) } });
          await refresh(deviceId);
          setPending(null); pendingRef.current = null; setPhase("idle");
          await talk(P.saved);
        } else {
          await deleteFn({ data: { deviceId, id: p.id } });
          await refresh(deviceId);
          setPending(null); pendingRef.current = null; setPhase("idle");
          await talk(P.deleted);
        }
        return false;
      }
      if (r.intent === "confirm_no") { setPending(null); await talk(P.discard); return false; }
      await talk(P.yesno);
      return true;
    }

    setQuery(null);
    switch (r.intent) {
      case "log": {
        const c = checkLog(r);
        if (c.kind === "unclear") { await talk(P.unclear); return false; }
        if (c.kind === "missing_amount") {
          missingRef.current = { entries: r.entries, index: c.index, transcript };
          await talk(`${c.entry.note || categoryLabel(c.entry.category)} कितने का था?`);
          return true;
        }
        const next: Pending = { kind: "save", entries: r.entries, transcript };
        setPending(next); pendingRef.current = next; setPhase("confirming");
        const recent = await refresh(deviceId);
        if (isDuplicate(r.entries, recent, Date.now())) { await talk(P.dup); return true; }
        await talk((c.large ? "रकम बड़ी है, ध्यान से सुनिए। " : "") + confirmSpeech(r.entries));
        return true;
      }
      case "query_today":
      case "query_week": {
        const today = r.intent === "query_today";
        const data = today ? await refresh(deviceId) : await weekFn({ data: { deviceId } });
        const t = computeTotals(data);
        setQuery({ label: today ? "आज" : "इस हफ़्ते (7 दिन)", t });
        await talk(totalsSpeech(t, today ? "today" : "week"));
        return false;
      }
      case "delete_last": {
        const last = await lastFn({ data: { deviceId } });
        if (!last) { await talk(P.nothing); return false; }
        const label = `${categoryLabel(last.category)} ₹${formatINR(last.amount)}`;
        const next: Pending = { kind: "delete", id: last.id, label };
        setPending(next); pendingRef.current = next; setPhase("confirming");
        await talk(`आख़िरी एंट्री ${label} हटाऊँ? हाँ या नहीं?`);
        return true;
      }
      case "confirm_yes":
      case "confirm_no":
      case "unclear":
      default:
        await talk(r.confidence === "low" ? P.unclear : P.notMoney);
        return false;
    }
  }, [deviceId, talk, saveFn, deleteFn, refresh, weekFn, lastFn]);

  const runInput = useCallback(async (input: { text: string } | { audio: string; mimeType: string }) => {
    lastInput.current = input;
    setFailed(false);
    setPhase("processing");
    setStatus("समझ रहा हूँ…");
    try {
      const r = await listenFn({ data: input });
      const again = await handleResult(r, "text" in input ? input.text : r.heard_text);
      setPhase(pendingRef.current ? "confirming" : "idle");
      if (again && "audio" in input) void record(true);
    } catch {
      setFailed(true);
      setPhase(pendingRef.current ? "confirming" : "idle");
      await talk(P.error);
    }
  }, [listenFn, handleResult, talk]);

  record = async (auto = false) => {
    const prev = pendingRef.current ? "confirming" : "idle";
    setPhase("listening");
    setStatus("सुन रहा हूँ…");
    const rec = await startRecording();
    if ("kind" in rec) {
      setPhase(prev);
      if (rec.kind === "denied") setDenied(true); else { setFailed(true); await talk(P.error); }
      return;
    }
    recRef.current = rec;
    setAnalyser(rec.analyser);
    const out = await rec.done;
    recRef.current = null;
    setAnalyser(null);
    if (out.kind === "audio") {
      await runInput({ audio: await blobToBase64(out.blob), mimeType: out.mimeType });
      return;
    }
    setPhase(pendingRef.current ? "confirming" : "idle");
    if (out.kind === "nospeech" && !auto) await talk(P.nudge);
    else if (out.kind === "nospeech" || out.kind === "short") setStatus(pendingRef.current ? "हाँ / नहीं दबाइए" : "बोलने के लिए दबाइए");
  };

  const onMic = async () => {
    if (phase === "listening") { recRef.current?.stop(); return; }
    if (phase === "processing" || phase === "saving") return;
    if (!greeted.current) { greeted.current = true; await talk(P.greet); }
    await record();
  };

  const confirmBtn = (yes: boolean) =>
    void handleResult(
      { heard_text: yes ? "हाँ" : "नहीं", confidence: "high", intent: yes ? "confirm_yes" : "confirm_no", entries: [] },
      "",
    ).then(() => setPhase("idle")).catch(async () => { setFailed(true); setPhase("confirming"); await talk(P.error); });

  if (denied) return <DeniedScreen onRetry={() => { setDenied(false); void record(); }} />;

  const totals = computeTotals(rows);
  const busy = phase === "processing" || phase === "saving";

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col gap-4 bg-background px-4 pb-8 pt-4 text-foreground">
      <header className="flex items-baseline justify-between">
        <h1 className="text-2xl font-bold">राहखाता <span className="text-base font-medium text-muted-foreground">RaahKhata</span></h1>
        <span className="text-sm text-muted-foreground">{new Date().toLocaleDateString("hi-IN", { day: "numeric", month: "short" })}</span>
      </header>

      <TodayStrip t={totals} />

      {pending ? (
        <ConfirmCard pending={pending} disabled={busy} onYes={() => confirmBtn(true)} onNo={() => confirmBtn(false)} />
      ) : (
        <button
          onClick={() => void onMic()}
          disabled={busy}
          aria-label={phase === "listening" ? "रुकिए" : "बोलिए"}
          className="relative flex min-h-[42vh] w-full flex-col items-center justify-center gap-4 rounded-3xl border-2 border-primary/40 bg-card shadow-[var(--shadow-glow)] transition active:scale-[0.98] disabled:opacity-70"
        >
          <span className={`flex h-36 w-36 items-center justify-center rounded-full bg-primary text-primary-foreground ${phase === "listening" ? "animate-pulse" : ""}`}>
            {phase === "listening" ? <Square className="h-14 w-14" /> : <Mic className="h-20 w-20" />}
          </span>
          {analyser ? <Waveform analyser={analyser} /> : null}
          <span className="text-2xl font-semibold">
            {phase === "listening" ? "सुन रहा हूँ…" : busy ? "समझ रहा हूँ…" : "दबाइए और बोलिए"}
          </span>
        </button>
      )}

      {pending && phase !== "listening" && !busy ? (
        <button onClick={() => void record(true)} className="flex min-h-14 items-center justify-center gap-2 rounded-2xl border border-border bg-secondary text-lg font-semibold">
          <Mic className="h-6 w-6" /> बोलकर जवाब दें
        </button>
      ) : null}
      {pending && phase === "listening" ? <p className="text-center text-xl">सुन रहा हूँ…</p> : null}

      {status ? <p className="text-center text-lg text-muted-foreground" aria-live="polite">{status}</p> : null}
      {heard ? <p className="text-center text-base">सुना: “{heard}”</p> : null}

      {failed && lastInput.current ? (
        <button onClick={() => lastInput.current && void runInput(lastInput.current)} className="flex min-h-14 items-center justify-center gap-2 rounded-2xl bg-destructive text-lg font-semibold text-destructive-foreground">
          <RotateCcw className="h-6 w-6" /> फिर से कोशिश करें
        </button>
      ) : null}

      {query ? (
        <section className="rounded-2xl border border-border bg-card p-4">
          <h2 className="mb-2 text-lg font-semibold">{query.label} का हिसाब</h2>
          <TotalsGrid t={query.t} />
        </section>
      ) : null}

      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">Try a sample · नमूना आज़माएँ</h2>
        <div className="flex flex-col gap-2">
          {SAMPLES.map((s) => (
            <button key={s} disabled={busy || phase === "listening"} onClick={() => { greeted.current = true; void runInput({ text: s }); }}
              className="min-h-14 rounded-2xl border border-border bg-secondary px-4 py-3 text-left text-base disabled:opacity-50">
              “{s}”
            </button>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">आज की एंट्री</h2>
        {rows.length === 0 ? <p className="text-muted-foreground">अभी कोई एंट्री नहीं।</p> : (
          <ul className="flex flex-col divide-y divide-border rounded-2xl border border-border bg-card">
            {rows.map((r) => (
              <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-lg font-medium">{categoryLabel(r.category)}</p>
                  <p className="text-sm text-muted-foreground">{new Date(r.created_at).toLocaleTimeString("hi-IN", { hour: "numeric", minute: "2-digit" })}{r.note ? ` · ${r.note}` : ""}</p>
                </div>
                <span className={`shrink-0 text-xl font-bold ${r.type === "income" ? "text-income" : "text-expense"}`}>
                  {r.type === "income" ? "+" : "−"}₹{formatINR(r.amount)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function TotalsGrid({ t }: { t: Totals }) {
  return (
    <div className="grid grid-cols-3 gap-2 text-center">
      <div><p className="text-sm text-muted-foreground">कमाई</p><p className="text-xl font-bold text-income">₹{formatINR(t.income)}</p></div>
      <div><p className="text-sm text-muted-foreground">खर्चा</p><p className="text-xl font-bold text-expense">₹{formatINR(t.expense)}</p></div>
      <div><p className="text-sm text-muted-foreground">बचत</p><p className={`text-xl font-bold ${t.net >= 0 ? "text-income" : "text-expense"}`}>₹{formatINR(t.net)}</p></div>
    </div>
  );
}

function TodayStrip({ t }: { t: Totals }) {
  return (
    <section aria-label="आज" className="rounded-2xl border border-border bg-card p-3">
      <p className="mb-1 text-sm font-semibold text-muted-foreground">आज</p>
      <TotalsGrid t={t} />
    </section>
  );
}

function ConfirmCard({ pending, onYes, onNo, disabled }: { pending: Pending; onYes: () => void; onNo: () => void; disabled: boolean }) {
  const t = pending.kind === "save" ? computeTotals(pending.entries.map((e) => ({ type: e.type, amount: e.amount ?? 0 }))) : null;
  return (
    <section className="flex min-h-[42vh] flex-col gap-3 rounded-3xl border-2 border-primary bg-card p-4">
      <h2 className="text-xl font-bold">{pending.kind === "save" ? "क्या यह सही है?" : "यह एंट्री हटाएँ?"}</h2>
      {pending.kind === "save" ? (
        <ul className="flex flex-col gap-2">
          {pending.entries.map((e, i) => (
            <li key={i} className="flex items-center justify-between text-lg">
              <span>{categoryLabel(e.category)}{e.note && e.note !== e.category ? <span className="text-muted-foreground"> · {e.note}</span> : null}</span>
              <span className={`text-2xl font-bold ${e.type === "income" ? "text-income" : "text-expense"}`}>{e.type === "income" ? "+" : "−"}₹{formatINR(e.amount ?? 0)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex items-center gap-2 text-2xl font-bold"><Trash2 className="h-7 w-7" /> {pending.label}</p>
      )}
      {t ? <div className="border-t border-border pt-3"><TotalsGrid t={t} /></div> : null}
      <div className="mt-auto grid grid-cols-2 gap-3">
        <button disabled={disabled} onClick={onYes} className="flex min-h-20 items-center justify-center gap-2 rounded-2xl bg-income text-3xl font-bold text-background disabled:opacity-60"><Check className="h-8 w-8" /> हाँ</button>
        <button disabled={disabled} onClick={onNo} className="flex min-h-20 items-center justify-center gap-2 rounded-2xl bg-expense text-3xl font-bold text-background disabled:opacity-60"><X className="h-8 w-8" /> नहीं</button>
      </div>
    </section>
  );
}

function Waveform({ analyser }: { analyser: AnalyserNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const g = c.getContext("2d"); if (!g) return;
    const color = getComputedStyle(c).color;
    const buf = new Uint8Array(analyser.frequencyBinCount);
    let raf = 0;
    const draw = () => {
      analyser.getByteFrequencyData(buf);
      g.clearRect(0, 0, c.width, c.height);
      g.fillStyle = color;
      const bars = 32, w = c.width / bars;
      for (let i = 0; i < bars; i++) {
        const v = (buf[i * 2] ?? 0) / 255;
        const h = Math.max(4, v * c.height);
        g.fillRect(i * w + 2, (c.height - h) / 2, w - 4, h);
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [analyser]);
  return <canvas ref={ref} width={280} height={60} className="text-primary" />;
}

function DeniedScreen({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 bg-background px-6 text-foreground">
      <Mic className="h-20 w-20 text-expense" />
      <h1 className="text-3xl font-bold">माइक की इजाज़त नहीं मिली</h1>
      <ol className="list-decimal space-y-3 pl-6 text-xl">
        <li>ऊपर पता-पट्टी में 🔒 ताले पर दबाइए।</li>
        <li>“Microphone / माइक्रोफ़ोन” को <b>Allow</b> कीजिए।</li>
        <li>पेज दोबारा खोलिए और नीचे वाला बटन दबाइए।</li>
      </ol>
      <p className="text-lg text-muted-foreground">बिना माइक के भी नीचे दिए नमूने आज़मा सकते हैं।</p>
      <button onClick={onRetry} className="min-h-16 rounded-2xl bg-primary text-2xl font-bold text-primary-foreground">फिर से कोशिश करें</button>
    </main>
  );
}
