import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ insert: vi.fn(), recent: [] as { type: string; category: string; amount: number; created_at: string }[] }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({ inputValidator: (validate: (data: unknown) => unknown) => ({ handler: (handler: (args: { data: unknown }) => unknown) => async (args: { data: unknown }) => handler({ data: validate(args.data) }) }) }),
}));
vi.mock("./gemini.server", () => ({ geminiListen: vi.fn(), geminiConfirm: vi.fn(), geminiSpeak: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {
  from: () => ({ insert: db.insert, select: () => ({ eq: () => ({ gte: async () => ({ data: db.recent, error: null }) }) }) }),
} }));
import { saveEntries } from "./ledger.functions";

const entries = [{ type: "income" as const, category: "Uber", amount: 1800, note: "" }, { type: "expense" as const, category: "fuel", amount: 600, note: "CNG" }];
const data = { deviceId: "11111111-1111-4111-8111-111111111111", transcript: "Uber 1800 CNG 600", entries, duplicateConfirmed: false };

describe("whole-batch saves", () => {
  beforeEach(() => { db.recent = []; db.insert.mockReset().mockResolvedValue({ error: null }); });
  it("saves all card entries in one insert", async () => {
    await saveEntries({ data });
    expect(db.insert).toHaveBeenCalledTimes(1);
    expect(db.insert.mock.calls[0]?.[0]).toEqual(entries.map((e) => expect.objectContaining({ ...e, device_id: data.deviceId })));
  });
  it("does not insert any rows until a recent duplicate is confirmed", async () => {
    db.recent = [{ type: "expense", category: "fuel", amount: 600, created_at: new Date(Date.now() - 1000).toISOString() }];
    expect(await saveEntries({ data })).toEqual({ ok: false, duplicates: [1] });
    expect(db.insert).not.toHaveBeenCalled();
    expect(await saveEntries({ data: { ...data, duplicateConfirmed: true } })).toEqual({ ok: true, duplicates: [] });
    expect(db.insert).toHaveBeenCalledTimes(1);
    expect(db.insert.mock.calls[0]?.[0]).toHaveLength(2);
  });
  it("rejects an invalid item without saving the valid part", async () => {
    await expect(saveEntries({ data: { ...data, entries: [...entries, { type: "expense", category: "food", amount: 0, note: "" }] } })).rejects.toThrow();
    expect(db.insert).not.toHaveBeenCalled();
  });
});