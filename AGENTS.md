<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project rules
- Gemini calls run only in server functions (src/lib/gemini.server.ts) with GEMINI_API_KEY; models from GEMINI_STT_MODEL / GEMINI_TTS_MODEL env. Why: user's own key, no Edge Functions on this stack.
- Visitors are identified by a random device UUID in localStorage; entries are read/written only via server functions filtered by device_id (RLS on, no client policies). Why: anonymous sign-ups are not allowed on Lovable Cloud.
- Totals are always computed in code (src/lib/ledger.ts), never by the model. Why: spec forbids AI arithmetic.
- Yes/no in the confirm step uses browser SpeechRecognition first (word list in src/lib/ledger.ts matchYesNo), then a short recording sent to the confirmAnswer server function. Why: speed; server is only the fallback.
- Model output is always passed through sanitizeResult (src/lib/ledger.ts) before use. Why: amounts/categories must be validated in code.
- Theme is the `dark` class on <html>, set before paint by an inline script in __root.tsx from localStorage "rk-theme" or the system setting. Why: no flash, system default with manual toggle.
- Shared input validation and request deadlines live in ledger-input.ts; IST and duplicate rules live in ledger.ts. Why: browser and server enforce the same limits.
- Save all confirmed entries in one insert after a server-side recent-duplicate check, requiring an explicit second confirmation for newly detected duplicates. Why: avoid partial or accidental repeated saves.
- Use the Button unstyled variant for the existing custom ledger controls. Why: retain dimensions and icons while sharing accessible focus behavior.
