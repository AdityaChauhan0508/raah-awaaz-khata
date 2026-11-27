import type { ListenResult } from "./ledger";
import { normalizeCategory } from "./ledger";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const PROMPT = `You parse spoken Hindi/Hinglish from Indian cab/auto/bike-taxi drivers into a money ledger.
Return JSON only. Rules:
- heard_text: what was said, in Devanagari where Hindi.
- intent: "log" (reporting income/expense), "confirm_yes" (haan, ha, sahi hai, yes, theek hai), "confirm_no" (nahi, galat, no, cancel),
  "query_today" (aaj kitna kamaya / aaj ka hisaab), "query_week" (is hafte), "delete_last" (last wala hatao/delete), "unclear" (not about money or unintelligible).
- Spoken amounts: dedh sau=150, dhai sau=250, sawa sau=125, paune do sau=175, do hazaar=2000, saade teen sau=350. Use digits.
- NEVER guess an amount. If an item has no amount spoken, set amount to null.
- Income categories: Uber, Ola, Rapido, cash, tip. Map accents: Oola/Olla->Ola, Ubar/Oober->Uber, Rapeedo/Repido->Rapido.
- Expense categories: fuel (CNG, petrol, diesel), EMI, challan, repair, food, toll, parking, commission, other.
- note: short original word for the item (e.g. "CNG").
- confidence: "low" if audio is noisy/unsure.
Do not compute totals.`;

const SCHEMA = {
  type: "OBJECT",
  properties: {
    heard_text: { type: "STRING" },
    confidence: { type: "STRING", enum: ["high", "medium", "low"] },
    intent: {
      type: "STRING",
      enum: ["log", "confirm_yes", "confirm_no", "query_today", "query_week", "delete_last", "unclear"],
    },
    entries: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          type: { type: "STRING", enum: ["income", "expense"] },
          category: { type: "STRING" },
          amount: { type: "NUMBER", nullable: true },
          note: { type: "STRING" },
        },
        required: ["type", "category", "amount", "note"],
      },
    },
  },
  required: ["heard_text", "confidence", "intent", "entries"],
};

function key(): string {
  const k = process.env["GEMINI_API_KEY"];
  if (!k) throw new Error("GEMINI_API_KEY missing");
  return k;
}

export async function geminiListen(
  input: { text: string } | { audio: string; mimeType: string },
): Promise<ListenResult> {
  const model = process.env["GEMINI_STT_MODEL"] || "gemini-2.5-flash";
  const parts =
    "text" in input
      ? [{ text: PROMPT }, { text: `Driver said: "${input.text}"` }]
      : [{ text: PROMPT }, { inline_data: { mime_type: input.mimeType.split(";")[0], data: input.audio } }];
  const res = await fetch(`${BASE}/${model}:generateContent?key=${key()}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: SCHEMA },
    }),
  });
  if (!res.ok) {
    console.error("gemini listen", res.status, await res.text());
    throw new Error("listen failed");
  }
  const json = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const txt = json.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
  const p = JSON.parse(txt) as ListenResult;
  return {
    heard_text: p.heard_text ?? "",
    confidence: p.confidence ?? "low",
    intent: p.intent ?? "unclear",
    entries: (p.entries ?? []).map((e) => ({
      type: e.type === "income" ? "income" : "expense",
      category: normalizeCategory(e.type === "income" ? "income" : "expense", e.category ?? ""),
      amount: typeof e.amount === "number" && e.amount > 0 ? e.amount : null,
      note: e.note ?? "",
    })),
  };
}

/** Returns base64 raw PCM (24kHz, 16-bit, mono). */
export async function geminiSpeak(text: string): Promise<string> {
  const model = process.env["GEMINI_TTS_MODEL"] || "gemini-2.5-flash-preview-tts";
  const res = await fetch(`${BASE}/${model}:generateContent?key=${key()}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
      },
    }),
  });
  if (!res.ok) {
    console.error("gemini speak", res.status, await res.text());
    throw new Error("speak failed");
  }
  const json = (await res.json()) as {
    candidates?: { content?: { parts?: { inlineData?: { data?: string } }[] } }[];
  };
  const data = json.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!data) throw new Error("no audio");
  return data;
}
