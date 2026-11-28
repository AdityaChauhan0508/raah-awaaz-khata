import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { geminiConfirm, geminiListen, geminiSpeak } from "./gemini.server";

const device = z.string().uuid();
const entrySchema = z.object({
  type: z.enum(["income", "expense"]),
  category: z.string().min(1).max(40),
  amount: z.number().int().min(1).max(200_000),
  note: z.string().max(200),
});

function istDate(offsetDays = 0): string {
  const d = new Date(Date.now() + 5.5 * 3600_000 - offsetDays * 86400_000);
  return d.toISOString().slice(0, 10);
}
async function admin() {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin;
}

export const listen = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z.union([
      z.object({ text: z.string().min(1).max(500) }),
      z.object({ audio: z.string().min(10).max(4_000_000), mimeType: z.string().max(80) }),
    ]).parse(d),
  )
  .handler(async ({ data }) => geminiListen(data));

export const confirmAnswer = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ audio: z.string().min(10).max(1_000_000), mimeType: z.string().max(80) }).parse(d))
  .handler(async ({ data }) => ({ answer: await geminiConfirm(data.audio, data.mimeType) }));

export const speak = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ text: z.string().min(1).max(300) }).parse(d))
  .handler(async ({ data }) => ({ pcm: await geminiSpeak(data.text) }));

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
    if (error) throw new Error(error.message);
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
      .gte("entry_date", istDate(6));
    if (error) throw new Error(error.message);
    return rows.map((r) => ({ type: r.type, amount: Number(r.amount) }));
  });

export const saveEntries = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z.object({ deviceId: device, transcript: z.string().max(1000), entries: z.array(entrySchema).min(1).max(10) }).parse(d),
  )
  .handler(async ({ data }) => {
    const db = await admin();
    const { error } = await db.from("entries").insert(
      data.entries.map((e) => ({ ...e, device_id: data.deviceId, raw_transcript: data.transcript, entry_date: istDate() })),
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deleteEntry = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ deviceId: device, id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    const db = await admin();
    const { error } = await db.from("entries").delete().eq("id", data.id).eq("device_id", data.deviceId);
    if (error) throw new Error(error.message);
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
