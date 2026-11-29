export type EntryType = "income" | "expense";
export type Confidence = "high" | "medium" | "low";
export type Intent =
  | "log" | "confirm_yes" | "confirm_no" | "query_today" | "query_week" | "delete_last" | "unclear";

export interface ParsedEntry {
  type: EntryType;
  category: string;
  amount: number | null;
  note: string;
}
export interface ListenResult {
  heard_text: string;
  confidence: Confidence;
  intent: Intent;
  entries: ParsedEntry[];
  clarify_question?: string | null;
}
export interface Totals { income: number; expense: number; net: number }

export const INCOME_CATEGORIES = ["Uber", "Ola", "Rapido", "cash", "tip"] as const;
export const EXPENSE_CATEGORIES = [
  "fuel", "EMI", "challan", "repair", "food", "toll", "parking", "commission", "other",
] as const;
export const LARGE_AMOUNT = 20000;
export const MAX_AMOUNT = 200000;
export const DUPLICATE_WINDOW_MS = 60_000;

const BRAND_MAP: Record<string, string> = {
  uber: "Uber", ubar: "Uber", oober: "Uber", ola: "Ola", oola: "Ola", olla: "Ola",
  rapido: "Rapido", rapeedo: "Rapido", repido: "Rapido",
};

const EXPENSE_WORDS: Record<string, string> = {
  cng: "fuel", petrol: "fuel", diesel: "fuel", gas: "fuel", fuel: "fuel",
  chai: "food", khana: "food", nashta: "food", food: "food",
  kist: "EMI", kista: "EMI", emi: "EMI",
  puncture: "repair", tyre: "repair", tire: "repair", service: "repair", mistri: "repair", repair: "repair",
  toll: "toll", fastag: "toll", commission: "commission", cut: "commission",
};

/** Map a model category to a known one; anything unknown becomes "other". */
export function normalizeCategory(type: EntryType, raw: string): string {
  const key = raw.trim().toLowerCase();
  if (type === "income") {
    const brand = BRAND_MAP[key];
    if (brand) return brand;
    const hit = INCOME_CATEGORIES.find((c) => c.toLowerCase() === key);
    return hit ?? "other";
  }
  const word = EXPENSE_WORDS[key];
  if (word) return word;
  const hit = EXPENSE_CATEGORIES.find((c) => c.toLowerCase() === key);
  return hit ?? "other";
}

/** Integer rupees 1..MAX_AMOUNT, otherwise null (never guessed). */
export function cleanAmount(a: unknown): number | null {
  return typeof a === "number" && Number.isInteger(a) && a >= 1 && a <= MAX_AMOUNT ? a : null;
}

function digitsIn(text: string): number[] {
  const ascii = text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/(\d),(?=\d)/g, "$1");
  return (ascii.match(/\d+/g) ?? []).map(Number);
}

/** Code-side validation of whatever the model returned. */
export function sanitizeResult(p: Partial<ListenResult> & { entries?: Partial<ParsedEntry>[] }): ListenResult {
  const entries: ParsedEntry[] = (p.entries ?? []).map((e) => {
    const type: EntryType = e.type === "income" ? "income" : "expense";
    return { type, category: normalizeCategory(type, e.category ?? ""), amount: cleanAmount(e.amount), note: e.note ?? "" };
  });
  const heard = p.heard_text ?? "";
  let confidence: Confidence = p.confidence === "high" || p.confidence === "medium" ? p.confidence : "low";
  const nums = digitsIn(heard);
  if (confidence === "high" && nums.some((n) => !entries.some((e) => e.amount === n))) confidence = "medium";
  return {
    heard_text: heard,
    confidence,
    intent: p.intent ?? "unclear",
    entries,
    clarify_question: p.clarify_question?.trim() || null,
  };
}

const YES_WORDS = ["हाँ", "हां", "हा", "haan", "han", "ha", "haa", "जी", "ji", "ji haan", "सही", "sahi", "ठीक है", "ठीक", "theek hai", "thik hai", "bilkul", "बिल्कुल", "ok", "okay", "yes", "correct"];
const NO_WORDS = ["नहीं", "नही", "nahi", "nahin", "na", "ना", "nah", "गलत", "ग़लत", "galat", "mat", "मत", "cancel", "dobara", "दोबारा", "no"];

/** Fast yes/no from a (possibly interim) transcript. "No" wins so "ji nahi" is no. */
export function matchYesNo(text: string): "yes" | "no" | null {
  const s = ` ${text.normalize("NFC").toLowerCase().replace(/[.,!?।'"]/g, " ").replace(/\s+/g, " ").trim()} `;
  const has = (w: string) => s.includes(` ${w} `);
  if (NO_WORDS.some(has)) return "no";
  if (YES_WORDS.some(has)) return "yes";
  return null;
}

export function computeTotals(rows: { type: string; amount: number | string }[]): Totals {
  let income = 0, expense = 0;
  for (const r of rows) {
    const a = Number(r.amount) || 0;
    if (r.type === "income") income += a; else expense += a;
  }
  return { income, expense, net: income - expense };
}

export function formatINR(n: number): string {
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n);
}

const HI_CAT: Record<string, string> = {
  Uber: "उबर", Ola: "ओला", Rapido: "रैपिडो",
  fuel: "सीएनजी / पेट्रोल", cash: "कैश", tip: "टिप", food: "खाना", repair: "रिपेयर",
  toll: "टोल", parking: "पार्किंग", commission: "कमीशन", other: "अन्य", challan: "चालान", EMI: "किस्त",
};
export function categoryLabel(c: string): string { return HI_CAT[c] ?? c; }

export function distinctNote(category: string, note: string | null): string | null {
  if (!note?.trim()) return null;
  const n = note.trim();
  const normalized = n.toLowerCase().replace(/[\s/]/g, "");
  if ([category, categoryLabel(category)].some((s) => s.toLowerCase().replace(/[\s/]/g, "").includes(normalized))) return null;
  if ((category !== "other" && normalizeCategory("income", n) === category) || (category === "fuel" && normalizeCategory("expense", n) === "fuel")) return null;
  const aliases: Record<string, string[]> = { toll: ["टोल", "toll"], EMI: ["किस्त", "emi", "kist"], food: ["खाना", "food", "khana"], repair: ["रिपेयर", "repair"], parking: ["पार्किंग", "parking"], commission: ["कमीशन", "commission"] };
  return aliases[category]?.includes(n.toLowerCase()) ? null : n;
}

export function istDate(offsetDays = 0, now = Date.now()): string {
  return new Date(now + 5.5 * 3600_000 - offsetDays * 86400_000).toISOString().slice(0, 10);
}

export function formatISTTime(value: string): string {
  return new Date(value).toLocaleTimeString("hi-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
}

/** Short read-back, at most 12 words. */
export function confirmSpeech(entries: ParsedEntry[]): string {
  const parts = entries.map((e) =>
    e.type === "income"
        ? `${e.category} ${e.amount} कमाई`
      : `${e.note || categoryLabel(e.category)} ${e.amount} खर्चा`,
  );
  const full = `समझा: ${parts.join(", ")}। सही है?`;
  if (full.split(/\s+/).length <= 12) return full;
  const t = computeTotals(entries.map((e) => ({ type: e.type, amount: e.amount ?? 0 })));
  return `समझा: ${entries.length} एंट्री, कमाई ${t.income}, खर्चा ${t.expense}। सही है?`;
}

export function totalsSpeech(t: Totals, period: "today" | "week"): string {
  const p = period === "today" ? "आज" : "इस हफ़्ते";
  return `${p} कमाई ${t.income}, खर्चा ${t.expense}, बचत ${t.net}।`;
}

/** What to do with a parsed "log" utterance before confirming. */
export type LogCheck =
  | { kind: "unclear" }
  | { kind: "missing_amount"; entry: ParsedEntry; index: number }
  | { kind: "ok"; large: boolean };

export function checkLog(r: ListenResult): LogCheck {
  if (r.confidence === "low" || r.entries.length === 0) return { kind: "unclear" };
  const valid = r.entries.filter((e) => e.amount != null && e.amount > 0);
  if (valid.length === 0) return { kind: "unclear" };
  const idx = r.entries.findIndex((e) => e.amount == null || !(e.amount > 0));
  const missing = r.entries[idx];
  if (missing) return { kind: "missing_amount", entry: missing, index: idx };
  return { kind: "ok", large: r.entries.some((e) => (e.amount ?? 0) > LARGE_AMOUNT) };
}

export function isDuplicate(
  entries: ParsedEntry[],
  recent: { type: string; category: string; amount: number | string; created_at: string }[],
  now: number,
): boolean {
  return duplicateIndices(entries, recent, now).length > 0;
}

export function duplicateIndices(entries: ParsedEntry[], recent: { type: string; category: string; amount: number | string; created_at: string }[], now: number): number[] {
  return entries.flatMap((e, i) =>
    recent.some(
      (r) =>
        r.type === e.type && r.category === e.category && Number(r.amount) === e.amount &&
        now - new Date(r.created_at).getTime() >= 0 && now - new Date(r.created_at).getTime() < DUPLICATE_WINDOW_MS,
    ) ? [i] : [],
  );
}
