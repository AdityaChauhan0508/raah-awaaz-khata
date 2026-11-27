import { describe, it, expect } from "vitest";
import { checkLog, computeTotals, formatINR, isDuplicate, normalizeCategory } from "./ledger";

describe("ledger rules", () => {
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
});
