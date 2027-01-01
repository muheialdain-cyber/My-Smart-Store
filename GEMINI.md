# GEMINI.md

اقرأ والتزم تماماً بملفي [`AGENTS.md`](./AGENTS.md) و[`docs/PROJECT_CONTEXT.md`](./docs/PROJECT_CONTEXT.md) قبل أي تعديل في هذا المستودع.

## ملخص القواعد الأساسية
- **الهوية:** تطبيق «متجري الذكي» (`My Smart Store`, `com.mysmartstore.app`) عربي RTL بعملتين (`SAR` + `YER`).
- **نظافة الواجهة النهائية (`src/`):** يُمنع ظهور أي إشارات شخصية (`زوجتك`) أو بيانات تجريبية وهمية (`أم سارة`) أو مصطلحات تقنية (`موصى به`, `Gemini`, `Webhook`, `محاكي`).
- **تطبيق الأندرويد (`android-engine/` + `android-native/`):** استخدام `github.com/mattn/go-sqlite3` مع Android NDK (يُمنع `modernc.org/sqlite` بسبب انهيار `SIGSYS` على أندرويد 14)، مع ضبط `TMPDIR`، وتصدير `StartServer` و`StopServer` فقط لـ `gomobile` مع الحفاظ على `archive.db` و`/wa/media-restore`، ومنع إضافة `BIND_NOTIFICATION_LISTENER_SERVICE` (تحظرها حماية Play Protect)، والتحقق عبر اختبار محاكي أندرويد 14 في `build-releases.yml`.
- **الخادم والواجهة (`server/` + `src/`):** `@google/genai >= 3.8.0` و`ai.interactions.create` مع `gemini-helium`، مع تكافؤ كامل في `src/demoStore.ts` للأرشفة وتصنيف الجهات (`classifier.mjs`) والنسخ الاحتياطي الشامل (`db.mjs`) وتحليل الصور في الأندرويد (`src/utils/geminiClient.ts`).
- **الخصوصية:** يُمنع رفع `data/` أو `.env` أو `chat-samples/*.txt`.
- **التحقق قبل الرفع:** `npm run typecheck` و`npm run build` و`go test` و`node scripts/test-e2e.mjs`.
