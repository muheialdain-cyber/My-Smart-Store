# GitHub Copilot Instructions — متجري الذكي (My Smart Store)

Always follow [`AGENTS.md`](../AGENTS.md) and [`docs/PROJECT_CONTEXT.md`](../docs/PROJECT_CONTEXT.md) as the authoritative architecture and rules for this repository.

## Key Constraints
1. **End-User Arabic RTL UI (`src/`):** Keep all screens universal, clean Arabic RTL (`dir="rtl"`) with dual currencies (`SAR` + `YER`). Never introduce demo/seeded names (`أم سارة`, `أم عبدالله`), personal wording (`زوجتك`), or technical/internal strings (`موصى به`, `Gemini`, `Webhook`, `محاكي`, `onrender`).
2. **Android Embedded Engine (`android-engine/` + `android-native/`):** Uses `tulir/whatsmeow` + `github.com/mattn/go-sqlite3` compiled via `gomobile` (`CGO_ENABLED=1`) into `waengine.aar`. Keep SQLite `archive.db`, `/wa/inbox` pagination, and `/wa/media-restore`, and export only `StartServer` & `StopServer`. Do NOT replace `mattn/go-sqlite3` with `modernc.org/sqlite` (causes `SIGSYS` on Android 14) or add `BIND_NOTIFICATION_LISTENER_SERVICE`. Keep `verify-apk-on-android-emulator` passing in `.github/workflows/build-releases.yml`.
3. **Backend (`server/`):** Node.js 24 ESM + built-in `node:sqlite`. Use `@google/genai >= 3.8.0` (`ai.interactions.create`, `gemini-helium`). Keep Baileys full archiving (`REVOKE`/`EDIT`/`HistorySync`/LID), contact classification (`classifier.mjs`), `.txt` import (`chatParser.mjs`), and `exportFullBackup`/`restoreFullBackup`.
4. **Offline/Mobile Parity:** Mirror every route in `src/demoStore.ts` alongside `src/utils/geminiClient.ts`, `whatsappExportParser.ts`, and `contactClassifier.ts`.
5. **Privacy & Compliance:** Never commit `data/`, `.env`, or `chat-samples/*.txt`. Never attempt to bypass SHEIN CAPTCHAs.
6. **Validation:** Run `npm run typecheck`, `npm run build`, `go test`, and `node scripts/test-e2e.mjs` before committing.
