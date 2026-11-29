import { describe, it, expect } from "vitest";
import { checkLog, computeTotals, confirmSpeech, duplicateIndices, formatINR, isDuplicate, istDate, matchYesNo, normalizeCategory, sanitizeResult } from "./ledger";

describe("ledger rules", () => {
  it("today changes at IST midnight, not UTC midnight", () => {
    expect(istDate(0, Date.parse("2026-11-29T18:29:59Z"))).toBe("2026-11-29");
    expect(istDate(0, Date.parse("2026-11-29T18:30:00Z"))).toBe("2026-11-30");
  });
  it("this week starts six IST calendar days before today", () => {
    expect(istDate(6, Date.parse("2026-11-29T18:30:00Z"))).toBe("2026-11-24");
  });
  it("duplicates identify each matching item and expire at 60 seconds", () => {
    const now = Date.parse("2026-11-29T18:30:10Z");
    const entries = [{ type: "income" as const, category: "Uber", amount: 1800, note: "" }, { type: "expense" as const, category: "fuel", amount: 600, note: "" }];
    const recent = [{ type: "expense", category: "fuel", amount: 600, created_at: new Date(now - 59_999).toISOString() }];
    expect(duplicateIndices(entries, recent, now)).toEqual([1]);
    expect(duplicateIndices(entries, recent.map((r) => ({ ...r, created_at: new Date(now - 60_000).toISOString() })), now)).toEqual([]);
    expect(duplicateIndices(entries, recent.map((r) => ({ ...r, amount: 601 })), now)).toEqual([]);
    expect(duplicateIndices(entries, recent.map((r) => ({ ...r, category: "food" })), now)).toEqual([]);
    expect(duplicateIndices(entries, recent.map((r) => ({ ...r, type: "income" })), now)).toEqual([]);
  });
  it("totals computed in code", () => {
    expect(computeTotals([{ type: "income", amount: 2500 }, { type: "expense", amount: "1140" }])).toEqual({ income: 2500, expense: 1140, net: 1360 });
  });
  it("indian formatting", () => expect(formatINR(180000)).toBe("1,80,000"));
  it("brand accents map", () => {
    expect(normalizeCategory("income", "Oola")).toBe("Ola");
    expect(normalizeCategory("income", "Ubar")).toBe("Uber");
    expect(normalizeCategory("income", "Rapeedo")).toBe("Rapido");
    expect(normalizeCategory("expense", "CNG")).toBe("fuel");
  });
  const base = { heard_text: "", intent: "log" as const };
  it("low confidence is unclear", () => {
    expect(checkLog({ ...base, confidence: "low", entries: [{ type: "income", category: "Uber", amount: 100, note: "" }] }).kind).toBe("unclear");
  });
  it("no amount at all is unclear", () => {
    expect(checkLog({ ...base, confidence: "high", entries: [{ type: "expense", category: "fuel", amount: null, note: "CNG" }] }).kind).toBe("unclear");
  });
  it("one missing amount asks about that item", () => {
    const r = checkLog({ ...base, confidence: "high", entries: [
      { type: "income", category: "Uber", amount: 1800, note: "" },
      { type: "expense", category: "fuel", amount: null, note: "CNG" }] });
    expect(r.kind).toBe("missing_amount");
  });
  it("above 20000 is flagged large", () => {
    const r = checkLog({ ...base, confidence: "high", entries: [{ type: "income", category: "Uber", amount: 25000, note: "" }] });
    expect(r).toEqual({ kind: "ok", large: true });
  });
  it("duplicate within 60s", () => {
    const now = Date.now();
    const e = [{ type: "income" as const, category: "Uber", amount: 500, note: "" }];
    expect(isDuplicate(e, [{ type: "income", category: "Uber", amount: 500, created_at: new Date(now - 30_000).toISOString() }], now)).toBe(true);
    expect(isDuplicate(e, [{ type: "income", category: "Uber", amount: 500, created_at: new Date(now - 90_000).toISOString() }], now)).toBe(false);
  });
  it("vocabulary maps, unknown becomes other", () => {
    expect(normalizeCategory("expense", "chai")).toBe("food");
    expect(normalizeCategory("expense", "kist")).toBe("EMI");
    expect(normalizeCategory("expense", "puncture")).toBe("repair");
    expect(normalizeCategory("expense", "FASTag")).toBe("toll");
    expect(normalizeCategory("expense", "cut")).toBe("commission");
    expect(normalizeCategory("expense", "xyz")).toBe("other");
    expect(normalizeCategory("income", "xyz")).toBe("other");
  });
  it("amount must be integer 1..200000", () => {
    const r = sanitizeResult({ heard_text: "", confidence: "high", intent: "log", entries: [
      { type: "income", category: "Uber", amount: 250000, note: "" },
      { type: "expense", category: "fuel", amount: 99.5, note: "" },
      { type: "expense", category: "fuel", amount: 0, note: "" },
      { type: "expense", category: "fuel", amount: 200000, note: "" }] });
    expect(r.entries.map((e) => e.amount)).toEqual([null, null, null, 200000]);
  });
  it("digits not matching amounts lower confidence to medium", () => {
    const e = [{ type: "income" as const, category: "Uber", amount: 1800, note: "" }];
    expect(sanitizeResult({ heard_text: "Uber se 1800", confidence: "high", intent: "log", entries: e }).confidence).toBe("high");
    expect(sanitizeResult({ heard_text: "Uber se 1500", confidence: "high", intent: "log", entries: e }).confidence).toBe("medium");
    expect(sanitizeResult({ heard_text: "उबर से १८००", confidence: "high", intent: "log", entries: e }).confidence).toBe("high");
  });
  it("yes/no words", () => {
    expect(matchYesNo("जी हाँ")).toBe("yes");
    expect(matchYesNo("haan sahi hai")).toBe("yes");
    expect(matchYesNo("theek hai")).toBe("yes");
    expect(matchYesNo("ji nahi")).toBe("no");
    expect(matchYesNo("नहीं, गलत")).toBe("no");
    expect(matchYesNo("banana")).toBe(null);
  });
  it("short read-back", () => {
    const s = confirmSpeech([
      { type: "income", category: "Uber", amount: 1800, note: "" },
      { type: "expense", category: "fuel", amount: 600, note: "CNG" }]);
    expect(s).toBe("समझा: Uber 1800 कमाई, CNG 600 खर्चा। सही है?");
    const many = confirmSpeech(Array.from({ length: 5 }, () => ({ type: "expense" as const, category: "food", amount: 50, note: "chai" })));
    expect(many.split(/\s+/).length).toBeLessThanOrEqual(12);
  });
});
