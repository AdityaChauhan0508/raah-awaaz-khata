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
}
export interface Totals { income: number; expense: number; net: number }

export const INCOME_CATEGORIES = ["Uber", "Ola", "Rapido", "cash", "tip"] as const;
export const EXPENSE_CATEGORIES = [
  "fuel", "EMI", "challan", "repair", "food", "toll", "parking", "commission", "other",
] as const;
export const LARGE_AMOUNT = 20000;
export const DUPLICATE_WINDOW_MS = 60_000;

const BRAND_MAP: Record<string, string> = {
  uber: "Uber", ubar: "Uber", oober: "Uber", ola: "Ola", oola: "Ola", olla: "Ola",
  rapido: "Rapido", rapeedo: "Rapido", repido: "Rapido",
};

export function normalizeCategory(type: EntryType, raw: string): string {
  const key = raw.trim().toLowerCase();
  const brand = BRAND_MAP[key];
  if (type === "income") {
    if (brand) return brand;
    const hit = INCOME_CATEGORIES.find((c) => c.toLowerCase() === key);
    return hit ?? "cash";
  }
  if (["cng", "petrol", "diesel", "gas", "fuel"].includes(key)) return "fuel";
  const hit = EXPENSE_CATEGORIES.find((c) => c.toLowerCase() === key);
  return hit ?? "other";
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
  fuel: "CNG/पेट्रोल", cash: "कैश", tip: "टिप", food: "खाना", repair: "रिपेयर",
  toll: "टोल", parking: "पार्किंग", commission: "कमीशन", other: "अन्य", challan: "चालान", EMI: "EMI",
};
export function categoryLabel(c: string): string { return HI_CAT[c] ?? c; }

export function confirmSpeech(entries: ParsedEntry[]): string {
  const parts = entries.map((e) =>
    e.type === "income"
      ? `${categoryLabel(e.category)} से ${e.amount} कमाई`
      : `${e.note || categoryLabel(e.category)} ${e.amount} खर्चा`,
  );
  return `समझा: ${parts.join(", ")}। सही है?`;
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
  if (idx >= 0) return { kind: "missing_amount", entry: r.entries[idx]!, index: idx };
  return { kind: "ok", large: r.entries.some((e) => (e.amount ?? 0) > LARGE_AMOUNT) };
}

export function isDuplicate(
  entries: ParsedEntry[],
  recent: { type: string; category: string; amount: number | string; created_at: string }[],
  now: number,
): boolean {
  return entries.some((e) =>
    recent.some(
      (r) =>
        r.type === e.type && r.category === e.category && Number(r.amount) === e.amount &&
        now - new Date(r.created_at).getTime() < DUPLICATE_WINDOW_MS,
    ),
  );
}
