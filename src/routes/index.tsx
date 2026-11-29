import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Mic, Square, Check, X, RotateCcw, Trash2, Sun, Moon, TrendingUp, TrendingDown, Car, Banknote, HandCoins,
  Fuel, Landmark, FileWarning, Wrench, Coffee, Milestone, SquareParking, Percent, CircleDot, Delete, AlertTriangle,
  type LucideIcon,
} from "lucide-react";
import {
  listen, speak, getToday, getWeek, saveEntries, deleteEntry, getLast, confirmAnswer,
} from "@/lib/ledger.functions";
import {
  checkLog, computeTotals, confirmSpeech, totalsSpeech, formatINR, categoryLabel, duplicateIndices, distinctNote, formatISTTime, matchYesNo,
  LARGE_AMOUNT, MAX_AMOUNT, type ListenResult, type ParsedEntry, type Totals,
} from "@/lib/ledger";
import {
  say, stopSpeech, preloadPhrases, chime, recognizeYesNo, startRecording, blobToBase64, hasSpeechRecognition, type Recording,
} from "@/lib/audio";
import { Button } from "@/components/ui/button";
import { withinDeadline } from "@/lib/ledger-input";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "RaahKhata · राहखाता" },
      { name: "description", content: "Ola, Uber, Rapido ड्राइवरों का बोलकर कमाई और खर्चा लिखने वाला खाता। Voice-first income and expense ledger for drivers in India." },
      { property: "og:title", content: "RaahKhata · राहखाता" },
      { property: "og:description", content: "Voice-first income and expense ledger for cab drivers in India." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Home,
});

type Phase = "idle" | "listening" | "processing" | "confirming" | "saving" | "saved" | "error";
type Pending =
  | { kind: "save"; entries: ParsedEntry[]; transcript: string; heard: string; medium: boolean; duplicates: number[] }
  | { kind: "delete"; id: string; label: string; heard: string };
type Row = { id: string; type: string; category: string; amount: number; note: string | null; created_at: string };
type Dbg = { heard?: string; intent?: string; confidence?: string; recEnd?: number; parsed?: number; speech?: number; answer?: number; answerVia?: string };

const P = {
  greet: "राहखाता में स्वागत है, बोलिए",
  unclear: "आवाज़ साफ़ नहीं आई, दोबारा बोलिए।",
  notMoney: "हिसाब समझ नहीं आया",
  discard: "ठीक है, दोबारा बोलिए।",
  error: "कुछ गड़बड़ हुई, दोबारा बोलिए",
  nudge: "बोलिए, मैं सुन रहा हूँ",
  dup: "दोबारा जोड़ा? हाँ या नहीं?",
  yesno: "हाँ या नहीं बोलिए।",
  buttons: "बटन दबाइए।",
  nothing: "कोई एंट्री नहीं है।",
};
const FIXED = new Set(Object.values(P));

const SAMPLES = [
  "Aaj Uber se 1800 kamaye, CNG 600 ka bharwaya",
  "Rapido se dhai sau aur chai pe pachaas kharcha",
  "Aaj ka hisaab batao",
  "Last wala hata do",
];

const CAPTION: Record<Phase, string> = {
  idle: "दबाइए और बोलिए",
  listening: "सुन रहा हूँ…",
  processing: "समझ रहा हूँ…",
  confirming: "सही है?",
  saving: "सेव हो रहा है…",
  saved: "सेव हो गया ✓",
  error: "कुछ गड़बड़ हुई — फिर दबाइए",
};

const ICONS: Record<string, LucideIcon> = {
  Uber: Car, Ola: Car, Rapido: Car, cash: Banknote, tip: HandCoins, fuel: Fuel, EMI: Landmark, challan: FileWarning,
  repair: Wrench, food: Coffee, toll: Milestone, parking: SquareParking, commission: Percent, other: CircleDot,
};
const iconFor = (c: string) => ICONS[c] ?? CircleDot;

function Home() {
  const listenFn = useServerFn(listen);
  const speakFn = useServerFn(speak);
  const todayFn = useServerFn(getToday);
  const weekFn = useServerFn(getWeek);
  const saveFn = useServerFn(saveEntries);
  const deleteFn = useServerFn(deleteEntry);
  const lastFn = useServerFn(getLast);
  const confirmFn = useServerFn(confirmAnswer);

  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [pending, setPending] = useState<Pending | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState<{ label: string; t: Totals } | null>(null);
  const [micIssue, setMicIssue] = useState<"denied" | "missing" | "unsupported" | null>(null);
  const [limitedRecognition, setLimitedRecognition] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [answerMic, setAnswerMic] = useState(false);
  const [highlight, setHighlight] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [dark, setDark] = useState(false);
  const [debug, setDebug] = useState(false);
  const [dbg, setDbg] = useState<Dbg>({});

  const greeted = useRef(false);
  const preloaded = useRef(false);
  const recRef = useRef<Recording | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const rowsRef = useRef<Row[]>([]);
  const missingRef = useRef<{ entries: ParsedEntry[]; index: number; transcript: string } | null>(null);
  const lastInput = useRef<{ text: string } | { audio: string; mimeType: string } | null>(null);
  const tokenRef = useRef(0);
  const inputToken = useRef(0);
  const savingRef = useRef(false);
  const reConfirmRef = useRef<((next: Pending, speech: string) => void) | null>(null);
  const stopAnswerRef = useRef<(() => void) | null>(null);
  const t0 = useRef(0);
  pendingRef.current = pending;
  rowsRef.current = rows;

  const mark = (k: "recEnd" | "parsed" | "speech" | "answer") =>
    setDbg((d) => ({ ...d, [k]: Math.round(performance.now() - t0.current) }));

  useEffect(() => {
    let id = localStorage.getItem("raahkhata-device");
    if (!id) { id = crypto.randomUUID(); localStorage.setItem("raahkhata-device", id); }
    setDeviceId(id);
    if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) setMicIssue("unsupported");
    setLimitedRecognition(!hasSpeechRecognition());
    setDark(document.documentElement.classList.contains("dark"));
    setDebug(new URLSearchParams(window.location.search).get("debug") === "1");
  }, []);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("rk-theme", next ? "dark" : "light");
  };

  const refresh = useCallback(async (id: string) => {
    const r = await withinDeadline(todayFn({ data: { deviceId: id } }));
    setRows(r);
    return r;
  }, [todayFn]);

  useEffect(() => {
    if (!deviceId) return;
    setLoading(true);
    void refresh(deviceId).then(() => setLoadFailed(false)).catch(() => setLoadFailed(true)).finally(() => setLoading(false));
  }, [deviceId, refresh]);

  const tts = useCallback(async (t: string) => {
    const result = await speakFn({ data: { text: t } });
    if ("error" in result) throw new Error(result.error);
    return result.pcm;
  }, [speakFn]);

  const talk = useCallback(async (text: string, markStart = false) => {
    setStatus(text);
    await say(text, tts, { cache: FIXED.has(text), onStart: markStart ? () => mark("speech") : undefined });
  }, [tts]);

  const warmUp = () => {
    if (preloaded.current) return;
    preloaded.current = true;
    // Free Gemini voice quota is tiny, so only warm the two retry phrases.
    void preloadPhrases([P.yesno, P.buttons], tts);
  };

  const clearPending = () => { setPending(null); pendingRef.current = null; setEditing(null); setHighlight(false); };

  /** Stop all confirm-time listening/speaking. */
  const haltConfirm = () => {
    tokenRef.current++;
    stopSpeech();
    stopAnswerRef.current?.();
    stopAnswerRef.current = null;
    setAnswerMic(false);
  };

  const answer = useCallback(async (yes: boolean) => {
    if (savingRef.current) return;
    haltConfirm();
    const p = pendingRef.current;
    if (!p || !deviceId) return;
    if (!yes) { clearPending(); setPhase("idle"); void talk(P.discard); return; }
    savingRef.current = true;
    setFailed(false);
    setPhase("saving");
    try {
      if (p.kind === "save") {
        const result = await saveFn({ data: { deviceId, transcript: p.transcript, entries: p.entries.map((e) => ({ ...e, amount: e.amount ?? 0 })), duplicateConfirmed: p.duplicates.length > 0 } });
        if (!result.ok) {
          const next = { ...p, duplicates: result.duplicates };
          reConfirmRef.current?.(next, P.dup);
          return;
        }
      } else {
        await deleteFn({ data: { deviceId, id: p.id } });
      }
      clearPending();
      setPhase("saved");
      setStatus(p.kind === "save" ? "सेव हो गया ✓" : "हटा दिया ✓");
      chime();
      await refresh(deviceId);
      window.setTimeout(() => setPhase((ph) => (ph === "saved" ? "idle" : ph)), 1800);
    } catch {
      setPhase("confirming");
      setFailed(true);
      void talk(P.error);
    } finally { savingRef.current = false; }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, saveFn, deleteFn, refresh, talk]);

  /** One yes/no attempt: browser recognition first, then a short recording checked on the server. */
  const listenYesNo = useCallback(async (tok: number): Promise<"yes" | "no" | "unclear"> => {
    setAnswerMic(true);
    const sr = recognizeYesNo(matchYesNo, 4000);
    stopAnswerRef.current = sr.stop;
    const r = await sr.done;
    if (tokenRef.current !== tok) return "unclear";
    if (r.answer) { setDbg((d) => ({ ...d, answerVia: `browser: ${r.text}` })); return r.answer; }
    const rec = await startRecording({ maxMs: 3000, silenceMs: 800, minMs: 0, noSpeechMs: 3000 });
    if ("kind" in rec || tokenRef.current !== tok) { if (!("kind" in rec)) rec.stop(); return "unclear"; }
    stopAnswerRef.current = rec.stop;
    setAnalyser(rec.analyser);
    const out = await rec.done;
    setAnalyser(null);
    if (tokenRef.current !== tok || out.kind !== "audio") return "unclear";
    try {
      const res = await withinDeadline(confirmFn({ data: { audio: await blobToBase64(out.blob), mimeType: out.mimeType } }));
      setDbg((d) => ({ ...d, answerVia: `server: ${res.answer}` }));
      return res.answer;
    } catch { return "unclear"; }
  }, [confirmFn]);

  const startConfirm = useCallback((next: Pending, speech: string) => {
    haltConfirm();
    setPending(next); pendingRef.current = next;
    setPhase("confirming"); setHighlight(false); setEditing(null);
    const tok = tokenRef.current;
    void (async () => {
      let unclear = 0;
      await talk(speech, true);
      if (micIssue === "unsupported" || micIssue === "denied" || micIssue === "missing") { setHighlight(true); return; }
      while (tokenRef.current === tok) {
        const a = await listenYesNo(tok);
        if (tokenRef.current !== tok) return;
        setAnswerMic(false);
        if (a !== "unclear") { mark("answer"); await answer(a === "yes"); return; }
        unclear++;
        if (unclear >= 2) { setHighlight(true); await talk(P.buttons); return; }
        await talk(P.yesno);
      }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [talk, listenYesNo, answer, micIssue]);
  reConfirmRef.current = startConfirm;

  // eslint-disable-next-line prefer-const
  let record: (auto?: boolean) => Promise<void>;

  /** Returns true when the app should listen again right away. */
  const handleResult = useCallback(async (r: ListenResult, transcript: string): Promise<boolean> => {
    if (!deviceId) return false;
    setDbg((d) => ({ ...d, heard: r.heard_text || transcript, intent: r.intent, confidence: r.confidence }));
    const heard = r.heard_text || transcript;

    const miss = missingRef.current;
    if (miss) {
      missingRef.current = null;
      const amt = r.entries.find((e) => e.amount)?.amount ?? null;
      if (!amt || r.confidence === "low") { await talk(P.unclear); return false; }
      const entries = miss.entries.map((e, i) => (i === miss.index ? { ...e, amount: amt } : e));
      return handleResult({ ...r, intent: "log", confidence: "high", entries }, miss.transcript);
    }

    setQuery(null);
    switch (r.intent) {
      case "log": {
        const c = checkLog(r);
        if (c.kind === "unclear") { await talk(P.unclear); return false; }
        if (c.kind === "missing_amount") {
          missingRef.current = { entries: r.entries, index: c.index, transcript };
          await talk(r.clarify_question || `${c.entry.note || categoryLabel(c.entry.category)} कितने का था?`);
          return true;
        }
        const duplicates = duplicateIndices(r.entries, rowsRef.current, Date.now());
        startConfirm(
          { kind: "save", entries: r.entries, transcript, heard, medium: r.confidence === "medium", duplicates },
          duplicates.length ? P.dup : (c.large ? "बड़ी रकम। " : "") + confirmSpeech(r.entries),
        );
        return false;
      }
      case "query_today":
      case "query_week": {
        const today = r.intent === "query_today";
        const data = today ? await refresh(deviceId) : await withinDeadline(weekFn({ data: { deviceId } }));
        const t = computeTotals(data);
        setQuery({ label: today ? "आज" : "इस हफ़्ते (7 दिन)", t });
        await talk(totalsSpeech(t, today ? "today" : "week"));
        return false;
      }
      case "delete_last": {
        const last = await withinDeadline(lastFn({ data: { deviceId } }));
        if (!last) { await talk(P.nothing); return false; }
        const label = `${categoryLabel(last.category)} ₹${formatINR(last.amount)}`;
        startConfirm({ kind: "delete", id: last.id, label, heard }, `आख़िरी एंट्री ${label} हटाऊँ?`);
        return false;
      }
      default:
        await talk(r.confidence === "low" ? P.unclear : P.notMoney);
        return false;
    }
  }, [deviceId, talk, refresh, weekFn, lastFn, startConfirm]);

  const runInput = useCallback(async (input: { text: string } | { audio: string; mimeType: string }) => {
    const tok = ++inputToken.current;
    lastInput.current = input;
    setFailed(false);
    setPhase("processing");
    setStatus("");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const work = (async () => {
        const r = await listenFn({ data: input });
        if (inputToken.current !== tok) return;
        if ("error" in r) throw new Error(r.error);
        mark("parsed");
        const again = await handleResult(r, "text" in input ? input.text : r.heard_text);
        if (inputToken.current !== tok) return;
        setPhase((p) => p === "processing" ? "idle" : p);
        if (again && "audio" in input) void record(true);
      })();
      await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 15000); })]);
    } catch {
      if (inputToken.current !== tok) return;
      inputToken.current++;
      stopSpeech();
      setFailed(true);
      setPhase("idle");
      setStatus(P.error);
    } finally { clearTimeout(timer); }
  }, [listenFn, handleResult]);

  record = async (auto = false) => {
    t0.current = performance.now();
    setDbg({});
    setPhase("listening");
    setStatus("");
    const rec = await startRecording();
    if ("kind" in rec) {
      setPhase("idle");
      if (["denied", "missing", "unsupported"].includes(rec.kind)) setMicIssue(rec.kind as "denied" | "missing" | "unsupported"); else { setFailed(true); setPhase("error"); await talk(P.error); }
      return;
    }
    recRef.current = rec;
    setAnalyser(rec.analyser);
    const out = await rec.done;
    recRef.current = null;
    setAnalyser(null);
    mark("recEnd");
    if (out.kind === "audio") {
      await runInput({ audio: await blobToBase64(out.blob), mimeType: out.mimeType });
      return;
    }
    setPhase("idle");
    if (out.kind === "nospeech" && !auto) await talk(P.nudge);
  };

  const onMic = async () => {
    if (phase === "listening") { recRef.current?.stop(); return; }
    if (phase === "processing" || phase === "saving") return;
    warmUp();
    if (!greeted.current) { greeted.current = true; await talk(P.greet); }
    await record();
  };

  const runSample = (s: string) => {
    greeted.current = true;
    warmUp();
    t0.current = performance.now();
    setDbg({});
    void runInput({ text: s });
  };

  const deleteRow = (id: string) => {
    const row = rowsRef.current.find((r) => r.id === id);
    if (!row || !deviceId) return;
    const label = `${categoryLabel(row.category)} ₹${formatINR(row.amount)}`;
    startConfirm({ kind: "delete", id, label, heard: label }, `यह एंट्री ${label} हटाऊँ?`);
  };

  const editAmount = (i: number) => { haltConfirm(); setEditing(i); };
  const setAmount = (i: number, amount: number) => {
    setPending((p) => {
      if (!p || p.kind !== "save") return p;
      const n = { ...p, medium: false, duplicates: [], entries: p.entries.map((e, j) => (j === i ? { ...e, amount } : e)) };
      pendingRef.current = n;
      return n;
    });
    setEditing(null);
  };


  const totals = computeTotals(rows);
  const busy = phase === "processing" || phase === "saving";
  const today = new Date().toLocaleDateString("hi-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long" });

  return (
    <div className="min-h-screen sm:py-6">
      <main className="paper mx-auto flex min-h-screen w-full max-w-[430px] flex-col gap-5 px-4 pb-10 pt-5 text-foreground sm:min-h-[calc(100vh-3rem)] sm:rounded-[2rem] sm:shadow-[var(--shadow-soft)]">
        <header className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
          <div className="min-w-0">
            <h1 className="font-display text-3xl font-extrabold leading-tight">
              राहखाता <span className="align-middle text-sm font-semibold text-muted-foreground">RaahKhata</span>
            </h1>
            <p className="text-base text-muted-foreground">बोलो, खाता बन जाए</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-base font-semibold">{today}</span>
            <Button variant="unstyled" onClick={toggleTheme} aria-label={dark ? "Light mode" : "Dark mode"}
              className="flex h-14 w-14 items-center justify-center rounded-full border border-border bg-card shadow-[var(--shadow-soft)]">
              {dark ? <Sun className="h-6 w-6" /> : <Moon className="h-6 w-6" />}
            </Button>
          </div>
        </header>

        <SummaryCard t={totals} />
        {micIssue ? <MicNotice issue={micIssue} onRetry={() => { setMicIssue(null); void record(); }} /> : limitedRecognition ? <p className="text-base text-muted-foreground">इस ब्राउज़र में हाँ/नहीं के बटन भी इस्तेमाल करें। Voice recognition is limited; the buttons and samples still work.</p> : null}

        <section className="flex flex-col items-center gap-2 py-2" aria-live="polite">
          <Button variant="unstyled"
            onClick={() => void onMic()}
            disabled={busy || !!pending || micIssue === "unsupported"}
            aria-label={phase === "listening" ? "रुकिए" : "बोलिए"}
            className={`relative flex h-44 w-44 items-center justify-center rounded-full text-primary-foreground shadow-[var(--shadow-glow)] transition active:scale-95 disabled:opacity-70 ${phase === "error" ? "bg-destructive text-destructive-foreground" : "bg-primary"}`}
          >
            {phase === "listening" ? (
              <>
                <span className="absolute inset-0 rounded-full bg-primary/50 motion-safe:animate-ping" />
                <span className="absolute -inset-3 rounded-full border-4 border-primary/40" />
              </>
            ) : null}
            {phase === "processing" ? <span className="absolute -inset-2 rounded-full border-4 border-primary/30 border-t-primary motion-safe:animate-spin" /> : null}
            <span className="relative">
              {phase === "listening" ? <Square className="h-16 w-16" /> : phase === "saved" ? <Check className="h-20 w-20" /> : phase === "error" ? <AlertTriangle className="h-20 w-20" /> : <Mic className="h-20 w-20" />}
            </span>
          </Button>
          {analyser ? <div className="h-12"><Waveform analyser={analyser} /></div> : null}
          <p className={`font-display text-2xl font-bold ${phase === "error" ? "text-destructive" : phase === "saved" ? "text-income" : ""}`}>{CAPTION[phase]}</p>
          {status && status !== CAPTION[phase] ? <p className="text-center text-base text-muted-foreground">{status}</p> : null}
          {failed && lastInput.current ? (
            <Button variant="unstyled" onClick={() => lastInput.current && void runInput(lastInput.current)}
              className="flex min-h-14 items-center justify-center gap-2 rounded-2xl bg-destructive px-6 text-lg font-semibold text-destructive-foreground">
              <RotateCcw className="h-6 w-6" /> फिर से कोशिश करें
            </Button>
          ) : null}
        </section>

        {query ? (
          <section className="rounded-3xl border border-border bg-card p-4 shadow-[var(--shadow-soft)]">
            <h2 className="mb-2 font-display text-xl font-bold">{query.label} का हिसाब</h2>
            <div className="grid grid-cols-3 gap-2 text-center">
              <Stat label="कमाई" value={query.t.income} cls="text-income" />
              <Stat label="खर्चा" value={query.t.expense} cls="text-expense" />
              <Stat label="बचत" value={query.t.net} cls={query.t.net >= 0 ? "text-income" : "text-expense"} />
            </div>
          </section>
        ) : null}

        <section>
          <h2 className="mb-2 text-base font-semibold text-muted-foreground">नमूना आज़माएँ · Try a sample</h2>
          <div className="samples-scroll -mx-4 flex snap-x gap-2 overflow-x-auto px-4 pb-2">
            {SAMPLES.map((s) => (
              <Button variant="unstyled" key={s} disabled={busy || phase === "listening" || !!pending} onClick={() => runSample(s)}
                className="min-h-14 max-w-[16rem] shrink-0 snap-start rounded-2xl border border-border bg-card px-4 py-3 text-left text-base shadow-[var(--shadow-soft)] disabled:opacity-50">
                “{s}”
              </Button>
            ))}
          </div>
        </section>

        <section>
          <h2 className="mb-2 font-display text-xl font-bold">आज की एंट्री <span className="text-sm font-semibold text-muted-foreground">· Today's entries</span></h2>
          {loading ? <div role="status" aria-label="आज की एंट्री लोड हो रही हैं" className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-20 rounded-2xl bg-muted motion-safe:animate-pulse" />)}</div> : loadFailed ? <div className="space-y-2"><p>{P.error}</p><Button onClick={() => { if (!deviceId) return; setLoading(true); void refresh(deviceId).then(() => setLoadFailed(false)).catch(() => setLoadFailed(true)).finally(() => setLoading(false)); }}>फिर से कोशिश करें · Retry</Button></div> : rows.length === 0 ? (
            <p className="rounded-3xl border border-dashed border-border bg-card/60 p-5 text-center text-base text-muted-foreground">अभी कोई एंट्री नहीं। माइक दबाकर बोलिए।</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {rows.map((r) => {
                const Icon = iconFor(r.category);
                const inc = r.type === "income";
                return (
                  <li key={r.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 rounded-2xl border border-border bg-card px-2 py-2 shadow-[var(--shadow-soft)]">
                    <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${inc ? "bg-income/15 text-income" : "bg-expense/15 text-expense"}`}><Icon className="h-5 w-5" /></span>
                    <div className="min-w-0">
                      <p className="break-words text-base font-semibold">{categoryLabel(r.category)}</p>
                      {distinctNote(r.category, r.note) ? <p className="break-words text-sm text-muted-foreground">{distinctNote(r.category, r.note)}</p> : null}
                      <p className="text-sm text-muted-foreground">{formatISTTime(r.created_at)}</p>
                    </div>
                    <span className={`shrink-0 text-lg font-bold ${inc ? "text-income" : "text-expense"}`}>{inc ? "+" : "−"}₹{formatINR(r.amount)}</span>
                    <Button variant="unstyled" onClick={() => void deleteRow(r.id)} aria-label={`${categoryLabel(r.category)} ₹${formatINR(r.amount)} हटाएँ`} className="flex h-14 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground">
                      <Trash2 className="h-5 w-5" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {debug ? <DebugPanel d={dbg} /> : null}
      </main>

      <Drawer open={!!pending} onOpenChange={(o) => { if (!o && pendingRef.current && phase !== "saving") void answer(false); }} shouldScaleBackground={false}>
        <DrawerContent className="mx-auto max-w-[430px] border-border bg-card">
          {pending ? (
            <div className="flex flex-col gap-4 px-4 pb-6 pt-2">
              <DrawerTitle className="font-display text-2xl font-bold">{pending.kind === "save" ? "क्या यह सही है?" : "यह एंट्री हटाएँ?"}</DrawerTitle>
              <DrawerDescription className="text-base text-muted-foreground">मैंने सुना: “{pending.heard}”</DrawerDescription>
              {pending.kind === "save" ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    {pending.entries.map((e, i) => {
                      const Icon = iconFor(e.category);
                      const inc = e.type === "income";
                      return (
                        <Button variant="unstyled" key={i} onClick={() => editAmount(i)} aria-label={`${categoryLabel(e.category)} रकम बदलें`}
                          className={`flex min-h-14 items-center gap-2 rounded-full border-2 px-4 text-lg font-semibold ${editing === i ? "border-primary" : "border-border"} ${inc ? "bg-income/10" : "bg-expense/10"}`}>
                          <Icon className={`h-5 w-5 ${inc ? "text-income" : "text-expense"}`} />
                          <span className="min-w-0 break-words">{e.note && e.type === "expense" ? e.note : categoryLabel(e.category)}{pending.duplicates.includes(i) ? <span className="block text-sm text-expense">पहले से जुड़ा है?</span> : null}</span>
                          <span className={inc ? "text-income" : "text-expense"}>{inc ? "+" : "−"}₹{formatINR(e.amount ?? 0)}</span>
                        </Button>
                      );
                    })}
                  </div>
                  {pending.entries.some((e) => (e.amount ?? 0) > LARGE_AMOUNT) ? (
                    <p className="flex items-center gap-2 text-base font-semibold text-expense"><AlertTriangle className="h-5 w-5" /> बड़ी रकम — ध्यान से देखिए</p>
                  ) : null}
                  {pending.medium ? <p className="text-base text-muted-foreground">रकम ग़लत हो तो उस पर दबाकर बदलिए · tap to fix</p> : null}
                  {editing !== null ? (
                    <NumPad initial={pending.entries[editing]?.amount ?? 0} onDone={(n) => setAmount(editing, n)} onCancel={() => setEditing(null)} />
                  ) : null}
                </>
              ) : (
                <p className="flex items-center gap-2 text-2xl font-bold"><Trash2 className="h-7 w-7" /> {pending.label}</p>
              )}
              {answerMic ? <p className="flex items-center gap-2 text-base text-primary"><Mic className="h-5 w-5 motion-safe:animate-pulse" /> सुन रहा हूँ… हाँ या नहीं</p> : null}
              {failed ? <p role="alert" className="text-base text-expense">{P.error}</p> : null}
              {highlight ? <p className="text-base font-semibold">बटन दबाइए · tap a button</p> : null}
              <div className={`grid grid-cols-2 gap-3 rounded-3xl ${highlight ? "ring-4 ring-primary ring-offset-4 ring-offset-card motion-safe:animate-pulse" : ""}`}>
                <Button variant="unstyled" aria-label="हाँ, पुष्टि करें" disabled={phase === "saving" || editing !== null} onClick={() => void answer(true)}
                  className="flex min-h-20 items-center justify-center gap-2 rounded-2xl bg-income confirm-action font-display text-3xl font-bold disabled:opacity-60">
                  हाँ <Check className="h-8 w-8" />
                </Button>
                <Button variant="unstyled" aria-label="नहीं, रद्द करें" disabled={phase === "saving"} onClick={() => void answer(false)}
                  className="flex min-h-20 items-center justify-center gap-2 rounded-2xl bg-expense confirm-action font-display text-3xl font-bold disabled:opacity-60">
                  नहीं <X className="h-8 w-8" />
                </Button>
              </div>
            </div>
          ) : null}
        </DrawerContent>
      </Drawer>
    </div>
  );
}

function Stat({ label, value, cls }: { label: string; value: number; cls: string }) {
  return <div><p className="text-sm text-muted-foreground">{label}</p><p className={`text-xl font-bold ${cls}`}>₹{formatINR(value)}</p></div>;
}

function SummaryCard({ t }: { t: Totals }) {
  const share = t.income > 0 ? Math.min(100, Math.round((t.expense / t.income) * 100)) : t.expense > 0 ? 100 : 0;
  return (
    <section aria-label="आज" className="rounded-3xl border border-border bg-card p-5 shadow-[var(--shadow-soft)]">
      <p className="text-base font-semibold text-muted-foreground">आज की बचत · Today</p>
      <p className={`font-display text-5xl font-extrabold ${t.net >= 0 ? "text-foreground" : "text-expense"}`}>₹{formatINR(t.net)}</p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div className="flex items-center gap-2">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-income/15 text-income"><TrendingUp className="h-5 w-5" /></span>
          <div className="min-w-0"><p className="text-base text-muted-foreground">कमाई</p><p className="truncate text-lg font-bold text-income">₹{formatINR(t.income)}</p></div>
        </div>
        <div className="flex items-center gap-2">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-expense/15 text-expense"><TrendingDown className="h-5 w-5" /></span>
          <div className="min-w-0"><p className="text-base text-muted-foreground">खर्चा</p><p className="truncate text-lg font-bold text-expense">₹{formatINR(t.expense)}</p></div>
        </div>
      </div>
      <div className="mt-4 h-2 overflow-hidden rounded-full bg-income/25" role="img" aria-label={`खर्चा कमाई का ${share}%`}>
        <div className="h-full rounded-full bg-expense transition-[width]" style={{ width: `${share}%` }} />
      </div>
      <p className="mt-1 text-sm text-muted-foreground">खर्चा कमाई का {share}%</p>
    </section>
  );
}

function NumPad({ initial, onDone, onCancel }: { initial: number; onDone: (n: number) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial ? String(initial) : "");
  const n = Number(v);
  const ok = Number.isInteger(n) && n >= 1 && n <= MAX_AMOUNT;
  const press = (d: string) => setV((x) => (x + d).replace(/^0+/, "").slice(0, 6));
  return (
    <div className="rounded-2xl border border-border bg-background p-3">
      <p className="mb-2 text-center font-display text-3xl font-bold">₹{v ? formatINR(n) : "0"}</p>
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <Button variant="unstyled" key={d} onClick={() => press(d)} className="min-h-14 rounded-xl bg-secondary text-2xl font-bold">{d}</Button>
        ))}
        <Button variant="unstyled" onClick={() => setV((x) => x.slice(0, -1))} aria-label="मिटाएँ" className="flex min-h-14 items-center justify-center rounded-xl bg-secondary"><Delete className="h-6 w-6" /></Button>
        <Button variant="unstyled" onClick={() => press("0")} className="min-h-14 rounded-xl bg-secondary text-2xl font-bold">0</Button>
        <Button variant="unstyled" disabled={!ok} onClick={() => onDone(n)} aria-label="ठीक" className="flex min-h-14 items-center justify-center rounded-xl bg-primary text-primary-foreground disabled:opacity-50"><Check className="h-7 w-7" /></Button>
      </div>
      <Button variant="unstyled" onClick={onCancel} className="mt-2 min-h-14 w-full rounded-xl text-base text-muted-foreground">रहने दें · cancel</Button>
    </div>
  );
}

function DebugPanel({ d }: { d: Dbg }) {
  return (
    <details className="rounded-2xl border border-border bg-card p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Debug</summary>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono">
        <dt>heard_text</dt><dd className="break-words">{d.heard ?? "—"}</dd>
        <dt>intent</dt><dd>{d.intent ?? "—"}</dd>
        <dt>confidence</dt><dd>{d.confidence ?? "—"}</dd>
        <dt>recording end</dt><dd>{d.recEnd ?? "—"} ms</dd>
        <dt>parse done</dt><dd>{d.parsed ?? "—"} ms</dd>
        <dt>speech start</dt><dd>{d.speech ?? "—"} ms</dd>
        <dt>answer detected</dt><dd>{d.answer ?? "—"} ms</dd>
        <dt>answer via</dt><dd className="break-words">{d.answerVia ?? "—"}</dd>
      </dl>
    </details>
  );
}

function Waveform({ analyser }: { analyser: AnalyserNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const g = c.getContext("2d"); if (!g) return;
    const color = getComputedStyle(c).color;
    const buf = new Uint8Array(analyser.fftSize);
    const bars = 28;
    const levels = new Array<number>(bars).fill(0);
    let raf = 0;
    const draw = () => {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (const b of buf) { const x = (b - 128) / 128; sum += x * x; }
      levels.shift(); levels.push(Math.min(1, Math.sqrt(sum / buf.length) * 6));
      g.clearRect(0, 0, c.width, c.height);
      g.fillStyle = color;
      const w = c.width / bars;
      levels.forEach((v, i) => {
        const h = Math.max(4, v * c.height);
        g.fillRect(i * w + 2, (c.height - h) / 2, w - 4, h);
      });
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [analyser]);
  return <canvas ref={ref} width={240} height={48} className="text-primary" aria-hidden />;
}

function MicNotice({ issue, onRetry }: { issue: "denied" | "missing" | "unsupported"; onRetry: () => void }) {
  return <section role="alert" className="space-y-3 border-y border-border py-4">
    <h2 className="font-display text-xl font-bold">{issue === "denied" ? "माइक की इजाज़त नहीं मिली" : issue === "missing" ? "माइक नहीं मिला" : "इस ब्राउज़र में माइक उपलब्ध नहीं है"}</h2>
    <p className="text-base">{issue === "denied" ? "पता-पट्टी में साइट की अनुमति खोलें और माइक्रोफ़ोन को Allow करें।" : issue === "missing" ? "माइक जोड़ें और फिर कोशिश करें।" : "माइक के लिए Chrome या Safari में खोलें।"}</p>
    <p className="text-sm text-muted-foreground">{issue === "denied" ? "Open site permissions in the address bar and allow Microphone, then retry." : issue === "missing" ? "Connect a microphone and retry." : "Recording is unavailable. Try Chrome or Safari."} Samples and Yes/No buttons still work.</p>
    {issue !== "unsupported" ? <Button onClick={onRetry} className="min-h-14 text-base">फिर से कोशिश करें · Retry</Button> : null}
  </section>;
}
