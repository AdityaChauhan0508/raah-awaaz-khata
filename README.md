# RaahKhata · राहखाता

A Hindi-first, voice-first income and expense ledger for Ola, Uber and Rapido drivers in India. A hackathon prototype focused on one record → understand → confirm → save flow.

## Features
- Hindi/Hinglish speech understanding and short Hindi read-back.
- Multi-entry confirmation with editable amounts and duplicate warnings.
- Today's ledger, seven-day totals, and confirmed deletion.
- Four swipeable samples, light/dark themes, and accessible buttons.
- IST dates and times, code-calculated totals, loading and retry states.
- Home-screen manifest; no offline support.

## Tech stack
React, Vite, TypeScript, Tailwind CSS, shadcn/ui, TanStack Start, Lovable Cloud (Postgres), and Gemini. This project uses TanStack server functions, **not Edge Functions**. Keep the existing table and voice flow unchanged.

## App flow
1. Tap the microphone and speak, or choose a sample.
2. Gemini extracts entries; application code validates amounts and categories.
3. Review the read-back and card; say हाँ/नहीं or tap a button.
4. All entries save together in a single insert. Recent duplicates require explicit confirmation.
5. Today's totals update. Deleting an entry also requires confirmation.

## Setup
1. Install dependencies: `bun install` (or `npm install`).
2. Copy `.env.example` to an untracked local environment file and fill in the three Gemini variables. Never prefix private secrets with `VITE_`.
3. Add `GEMINI_API_KEY`, `GEMINI_STT_MODEL`, and `GEMINI_TTS_MODEL` in Lovable Cloud Secrets. Locally, provide the same server-side values through your runtime's environment. Cloud provisions its own connection variables; do not put privileged credentials in frontend code.
4. Run `bun run dev` (or `npm run dev`). Microphones need localhost or HTTPS.
5. Run focused tests with `bunx vitest run --maxWorkers=2`.

The app runs in a serverless runtime when published. Model variables may be left empty to use the configured defaults. Publish again after changing server secrets for the live app.

## Server functions (Edge Function equivalents)
- `listen`: audio/text → validated transcription, intent and entries.
- `speak`: text → Hindi audio.
- `confirmAnswer`: audio → yes/no/unclear (the `confirm` equivalent); browser recognition is tried first.
- `getToday`, `getWeek`, `getLast`, `saveEntries`, `deleteEntry`: device-scoped ledger operations.

Calls are same-origin, so no custom cross-origin CORS endpoint is exposed. Audio inputs accept supported audio MIME types, at most 2 MiB decoded audio, and text inputs at most 300 characters. Provider errors return safe responses; private keys are sent only from the server, in headers.

## Privacy and known limits
- Needs internet; accuracy drops in very loud noise; entries are self-reported, not verified payments.
- Each browser has a random device identifier. No login or anonymous account signup; clearing browser storage starts a fresh ledger. The device ID acts as a bearer capability, not account-level authentication; protect browser storage.
- RLS remains enabled with no browser policies. Only server functions access rows, filtered by the device identifier.
- “This week” is today plus the previous six IST calendar days.
- Free Gemini quotas can limit voice read-back; the browser Hindi voice is the fallback. Some browsers cannot record or recognize speech; samples and confirmation buttons remain available.
- No offline mode, PDFs, settings, payments, service worker, or new tables.
- Real-phone microphone, spoken confirmation and voice quality still need device testing.
- This project's `.gitignore` is platform-managed. Ensure your repository excludes `.env`, `.env.*` (except `.env.example`), `.dev.vars`, and local secrets before exporting or adding credentials. The supplied environment example intentionally contains no values.

## Eight sentences to try
1. Aaj Uber se 1800 kamaye, CNG 600 ka bharwaya
2. Rapido se dhai sau aur chai pe pachaas kharcha
3. Aaj ka hisaab batao
4. Last wala hata do
5. Ola se 1500 mile, toll mein 80 diya
6. Puncture lagwaya dedh sau, kist do hazaar bhari
7. Uber se 1200 aaye aur CNG bharwaya
8. Is hafte ka hisaab batao
