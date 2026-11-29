import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { geminiConfirm, geminiListen, geminiSpeak } from "./gemini.server";
import { duplicateIndices, istDate } from "./ledger";
import { audioInput, listenInput } from "./ledger-input";

const device = z.string().uuid();
function validate<T>(schema: z.ZodType<T>, input: unknown) {
  const result = schema.safeParse(input);
  return result.success ? { ok: true as const, data: result.data } : { ok: false as const, error: "Invalid input" };
}
const entrySchema = z.object({
  type: z.enum(["income", "expense"]),
  category: z.string().min(1).max(40),
  amount: z.number().int().min(1).max(200_000),
  note: z.string().max(200),
});

async function admin() {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin;
}

export const listen = createServerFn({ method: "POST" })
  .inputValidator((d) => validate(listenInput, d))
  .handler(async ({ data }) => { if (!data.ok) return { error: data.error }; try { return await geminiListen(data.data); } catch { return { error: "Service unavailable" } as const; } });

export const confirmAnswer = createServerFn({ method: "POST" })
  .inputValidator((d) => validate(audioInput, d))
  .handler(async ({ data }) => { if (!data.ok) return { answer: "unclear" as const, error: data.error }; try { return { answer: await geminiConfirm(data.data.audio, data.data.mimeType) }; } catch { return { answer: "unclear" as const }; } });

export const speak = createServerFn({ method: "POST" })
  .inputValidator((d) => validate(z.object({ text: z.string().min(1).max(300) }), d))
  .handler(async ({ data }) => { if (!data.ok) return { error: data.error }; try { return { pcm: await geminiSpeak(data.data.text) }; } catch { return { error: "Service unavailable" } as const; } });

export const getToday = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ deviceId: device }).parse(d))
  .handler(async ({ data }) => {
    const db = await admin();
    const { data: rows, error } = await db
      .from("entries")
      .select("id,type,category,amount,note,created_at")
      .eq("device_id", data.deviceId)
      .eq("entry_date", istDate())
      .order("created_at", { ascending: false });
    if (error) throw new Error("Unable to access ledger");
    return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
  });

export const getWeek = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ deviceId: device }).parse(d))
  .handler(async ({ data }) => {
    const db = await admin();
    const { data: rows, error } = await db
      .from("entries")
      .select("type,amount")
      .eq("device_id", data.deviceId)
      .gte("entry_date", istDate(6))
      .lte("entry_date", istDate());
    // Seven IST calendar days, excluding future-dated records.
    if (error) throw new Error("Unable to access ledger");
    return rows.map((r) => ({ type: r.type, amount: Number(r.amount) }));
  });

export const saveEntries = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z.object({ deviceId: device, transcript: z.string().max(1000), entries: z.array(entrySchema).min(1).max(10), duplicateConfirmed: z.boolean().default(false) }).parse(d),
  )
  .handler(async ({ data }) => {
    const db = await admin();
    if (!data.duplicateConfirmed) {
      const now = Date.now();
      const { data: recent, error: recentError } = await db.from("entries").select("type,category,amount,created_at").eq("device_id", data.deviceId).gte("created_at", new Date(now - 60_000).toISOString());
      if (recentError) throw new Error("Unable to save entries");
      const duplicates = duplicateIndices(data.entries, recent ?? [], now);
      if (duplicates.length) return { ok: false, duplicates } as const;
    }
    const { error } = await db.from("entries").insert(
      data.entries.map((e) => ({ ...e, device_id: data.deviceId, raw_transcript: data.transcript, entry_date: istDate() })),
    );
    if (error) throw new Error("Unable to access ledger");
    return { ok: true, duplicates: [] } as const;
  });

export const deleteEntry = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ deviceId: device, id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    const db = await admin();
    const { error } = await db.from("entries").delete().eq("id", data.id).eq("device_id", data.deviceId);
    if (error) throw new Error("Unable to access ledger");
    return { ok: true };
  });

export const getLast = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ deviceId: device }).parse(d))
  .handler(async ({ data }) => {
    const db = await admin();
    const { data: row } = await db
      .from("entries").select("id,type,category,amount,note,created_at")
      .eq("device_id", data.deviceId).order("created_at", { ascending: false }).limit(1).maybeSingle();
    return row ? { ...row, amount: Number(row.amount) } : null;
  });
