import type { ListenResult } from "./ledger";
import { sanitizeResult } from "./ledger";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const FAST = "gemini-3.5-flash-lite";

const PROMPT = `You are the ear of a money diary for Indian cab, auto and bike-taxi drivers (Ola, Uber, Rapido).
The driver speaks Hindi or Hinglish, often with road noise, horns and wind. Return strict JSON only.

FIELDS
- heard_text: exactly what was said, in the script heard (Devanagari for Hindi, Roman for Hinglish).
- confidence: "high" | "medium" | "low". Be honest: "low" if audio is mostly noise or speech is unintelligible; "medium" if any amount is uncertain.
- intent: "log" (reporting income/expense), "confirm_yes", "confirm_no", "query_today" (aaj kitna kamaya / aaj ka hisaab),
  "query_week" (is hafte ka hisaab), "delete_last" (last wala hata do / delete karo), "unclear" (not about money or unintelligible).
- entries: [{type, category, amount, note}]. amount = integer rupees, or null if no amount was spoken. NEVER invent an amount.
- clarify_question: a short Hindi question (Devanagari) when something is missing, e.g. "CNG कितने का था?", else null.

NUMBERS (output digits)
dedh sau=150, dhai sau=250, sawa sau=125, paune do sau=175, saade teen sau=350, dhai hazaar=2500, dedh hazaar=1500,
ek hazaar paanch sau=1500, do hazaar=2000, pachaas=50, chaalis=40, tees=30, bees=20, assi=80, sau=100,
अट्ठारह सौ=1800, पंद्रह सौ=1500, ढाई सौ=250, डेढ़ सौ=150, पचास=50. "1800 rupaye"/"₹1800" = 1800.

VOCABULARY
Income verbs: kamai, kamaye, mila, aaya, liya. Expense verbs: kharcha, diya, lagaya, bhara, bharwaya.
Income categories: Uber, Ola, Rapido, cash, tip. Accents: Oola/Olla->Ola, Ubar/Oober->Uber, Rapeedo/Repido->Rapido.
Expense categories: fuel (CNG, gas, petrol, diesel), food (chai, khana, nashta), EMI (kist, kista), repair (puncture, tyre, service, mistri),
toll (toll, FASTag), commission (commission, cut), challan, parking, other.
note: the short original word for the item (e.g. "CNG", "chai").
Do not compute totals.

EXAMPLES
"Aaj Uber se 1800 kamaye, CNG 600 ka bharwaya" -> {"heard_text":"Aaj Uber se 1800 kamaye, CNG 600 ka bharwaya","confidence":"high","intent":"log","entries":[{"type":"income","category":"Uber","amount":1800,"note":"Uber"},{"type":"expense","category":"fuel","amount":600,"note":"CNG"}],"clarify_question":null}
"Rapido se dhai sau aur chai pe pachaas kharcha" -> {"heard_text":"Rapido se dhai sau aur chai pe pachaas kharcha","confidence":"high","intent":"log","entries":[{"type":"income","category":"Rapido","amount":250,"note":"Rapido"},{"type":"expense","category":"food","amount":50,"note":"chai"}],"clarify_question":null}
"ओला से अट्ठारह सौ मिले, टोल में अस्सी दिया" -> {"heard_text":"ओला से अट्ठारह सौ मिले, टोल में अस्सी दिया","confidence":"high","intent":"log","entries":[{"type":"income","category":"Ola","amount":1800,"note":"ओला"},{"type":"expense","category":"toll","amount":80,"note":"टोल"}],"clarify_question":null}
"Uber se 1200 aaye aur CNG bharwaya" -> {"heard_text":"Uber se 1200 aaye aur CNG bharwaya","confidence":"high","intent":"log","entries":[{"type":"income","category":"Uber","amount":1200,"note":"Uber"},{"type":"expense","category":"fuel","amount":null,"note":"CNG"}],"clarify_question":"CNG कितने का था?"}
"puncture lagwaya dedh sau, kist do hazaar bhari" -> {"heard_text":"puncture lagwaya dedh sau, kist do hazaar bhari","confidence":"high","intent":"log","entries":[{"type":"expense","category":"repair","amount":150,"note":"puncture"},{"type":"expense","category":"EMI","amount":2000,"note":"kist"}],"clarify_question":null}
"भाई सिग्नल कब हरा होगा" -> {"heard_text":"भाई सिग्नल कब हरा होगा","confidence":"high","intent":"unclear","entries":[],"clarify_question":null}`;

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
          amount: { type: "INTEGER", nullable: true },
          note: { type: "STRING" },
        },
        required: ["type", "category", "amount", "note"],
      },
    },
    clarify_question: { type: "STRING", nullable: true },
  },
  required: ["heard_text", "confidence", "intent", "entries", "clarify_question"],
};

function key(): string {
  const k = process.env["GEMINI_API_KEY"];
  if (!k) throw new Error("GEMINI_API_KEY missing");
  return k;
}

type Part = { text: string } | { inline_data: { mime_type: string; data: string } };

/** JSON generateContent with minimal thinking; retries without thinkingConfig if the model rejects it. */
async function generateJson(model: string, parts: Part[], schema: object, maxTokens: number): Promise<unknown> {
  const body = (thinking: boolean) =>
    JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: maxTokens,
        responseMimeType: "application/json",
        responseSchema: schema,
        ...(thinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
      },
    });
  const call = (thinking: boolean) =>
    fetch(`${BASE}/${model}:generateContent?key=${key()}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body(thinking),
    });
  let res = await call(true);
  if (res.status === 400) res = await call(false);
  if (res.status === 404 && model !== FAST) return generateJson(FAST, parts, schema, maxTokens);
  if (!res.ok) {
    console.error("gemini", model, res.status, await res.text());
    throw new Error("gemini failed");
  }
  const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return JSON.parse(json.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}");
}

function audioPart(audio: string, mimeType: string): Part {
  return { inline_data: { mime_type: mimeType.split(";")[0] ?? "audio/webm", data: audio } };
}

export async function geminiListen(
  input: { text: string } | { audio: string; mimeType: string },
): Promise<ListenResult> {
  const model = process.env["GEMINI_STT_MODEL"] || FAST;
  const parts: Part[] =
    "text" in input
      ? [{ text: PROMPT }, { text: `Driver said: "${input.text}"` }]
      : [{ text: PROMPT }, audioPart(input.audio, input.mimeType)];
  return sanitizeResult((await generateJson(model, parts, SCHEMA, 300)) as Partial<ListenResult>);
}

const CONFIRM_SCHEMA = {
  type: "OBJECT",
  properties: { answer: { type: "STRING", enum: ["yes", "no", "unclear"] } },
  required: ["answer"],
};

/** Yes/no only, for the fallback when browser speech recognition can't decide. */
export async function geminiConfirm(audio: string, mimeType: string): Promise<"yes" | "no" | "unclear"> {
  const model = process.env["GEMINI_CONFIRM_MODEL"] || FAST;
  const out = (await generateJson(
    model,
    [{ text: "Hindi/Hinglish driver answers a yes/no question. haan/ji/sahi/theek hai=yes; nahi/galat/na/cancel=no. Else unclear." }, audioPart(audio, mimeType)],
    CONFIRM_SCHEMA,
    20,
  )) as { answer?: string };
  return out.answer === "yes" || out.answer === "no" ? out.answer : "unclear";
}

/** Returns base64 raw PCM (24kHz, 16-bit, mono). */
export async function geminiSpeak(text: string): Promise<string> {
  const model = process.env["GEMINI_TTS_MODEL"] || "gemini-2.5-flash-preview-tts";
  const res = await fetch(`${BASE}/${model}:generateContent?key=${key()}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `Say in a warm Hindi voice: ${text}` }] }],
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
