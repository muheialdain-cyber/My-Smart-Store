# CLAUDE.md

Read and strictly follow [`AGENTS.md`](./AGENTS.md) and [`docs/PROJECT_CONTEXT.md`](./docs/PROJECT_CONTEXT.md) before making any changes in this repository.

## Quick Non-Negotiable Checklist
- **Product Identity:** «متجري الذكي» (`My Smart Store`, `com.mysmartstore.app`), Arabic RTL (`dir="rtl"`), dual currency (`SAR` + `YER`).
- **End-User Polish:** NEVER expose personal names (`زوجتك`, `TECNO`), fake/demo customers (`أم سارة`, `أم عبدالله`), or developer/API jargon (`موصى به`, `Gemini`, `Meta Token`, `Webhook`, `محاكي`, `onrender`) in user-facing UI (`src/`).
- **Android APK (`android-engine/` + `android-native/`):** Keep `github.com/mattn/go-sqlite3` (NEVER `modernc.org/sqlite` — causes `SIGSYS` on Android 14), keep `TMPDIR` + `_temp_store=MEMORY`, only export `StartServer` & `StopServer` to `gomobile`, keep `archive.db` + `/wa/media-restore`, NEVER add `BIND_NOTIFICATION_LISTENER_SERVICE` (triggers Google Play Protect blocks), keep `useLegacyPackaging = true`, and keep `verify-apk-on-android-emulator` passing.
- **Backend (`server/`):** Node.js 24 ESM + built-in `node:sqlite`; keep full WhatsApp/deleted/edited archive + `exportFullBackup`/`restoreFullBackup` (`db.mjs`), `.txt` import (`chatParser.mjs`), hybrid contact classifier (`classifier.mjs`), and `@google/genai >= 3.8.0` (`interactions.create`, `gemini-helium`).
- **Offline/Mobile Parity (`src/`):** Mirror all routes in `src/demoStore.ts` including backup/restore + `src/utils/geminiClient.ts`, `src/utils/whatsappExportParser.ts`, and `src/utils/contactClassifier.ts`.
- **Privacy:** Never commit `data/`, `chat-samples/*.txt`, or `.env`.
- **Verification before push:** `npm run typecheck`, `npm run build`, `go test`, and `node scripts/test-e2e.mjs`.
