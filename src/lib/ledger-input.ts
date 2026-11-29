import { z } from "zod";

export const audioInput = z.object({
  audio: z.string().min(10).max(2_796_204).regex(/^[A-Za-z0-9+/]+={0,2}$/).refine((s) => s.length % 4 === 0 && s.length / 4 * 3 - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0) <= 2 * 1024 * 1024),
  mimeType: z.string().max(80).refine((s) => ["audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/mpeg", "audio/x-m4a"].includes(s.split(";")[0]?.trim() ?? "")),
});
export const listenInput = z.union([z.object({ text: z.string().trim().min(1).max(300) }), audioInput]);

export const PROCESSING_TIMEOUT_MS = 15_000;
export async function withinDeadline<T>(work: Promise<T>, ms = PROCESSING_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Request timed out")), ms); })]);
  } finally { clearTimeout(timer); }
}