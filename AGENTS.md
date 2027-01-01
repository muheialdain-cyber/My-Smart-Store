# AGENTS.md — القواعد والسياق المرجعي لتطبيق «متجري الذكي» (My Smart Store)

هذا الملف هو **المصدر الموحد والرسمي للقواعد والسياق** لأي مطور أو أداة ذكاء اصطناعي (Antigravity، Claude Code، Cursor، Codex، GitHub Copilot، Gemini CLI، Windsurf، Codespaces) تعمل على هذا المستودع من أي مكان.

---

## 1. هوية المشروع والروابط المباشرة
- **الاسم الرسمي:** **متجري الذكي (`My Smart Store`)** — حزمة أندرويد: `com.mysmartstore.app`
- **المستودع:** `https://github.com/muheialdain-cyber/My-Smart-Store`
- **الموقع المباشر (GitHub Pages):** `https://muheialdain-cyber.github.io/My-Smart-Store/`
- **تطبيق الأندرويد المباشر (APK):** `https://github.com/muheialdain-cyber/My-Smart-Store/releases/latest/download/My-Smart-Store.apk`
- **نسخة الكمبيوتر المباشرة (Windows EXE):** `https://github.com/muheialdain-cyber/My-Smart-Store/releases/latest/download/My-Smart-Store-Windows.exe`
- **طبيعة المشروع:** تطبيق ومساعد واتساب الأعمال لإدارة طلبات **شي إن (SHEIN — السعر الأحمر)** وطلبات **التجار المحليين** (أدوات منزلية وتجميل) بالعملتين **الريال السعودي (`SAR` / ر.س)** و**الريال اليمني (`YER` / ر.ي)** مع سلال زبونات بأرقام أكياس ثابتة (`#1`, `#2`...)، عربون ومتبقي، فواتير مصوّرة، مجمّع دفعات وصافي ربح، وماسح فرز بالكاميرا (`html5-qrcode`).

---

## 2. قواعد المنتج والواجهة الصارمة (ممنوع كسرها)
1. **واجهة نهائية عامة وموجهة للمستخدم المباشر فقط (Strict End-User Polish):**
   - **يُمنع منعاً باتاً** ظهور أي من النصوص أو العناصر التالية داخل واجهة التطبيق للمستخدم النهائي (`src/`):
     - أي إشارات شخصية (مثل: `زوجتك`, `TECNO`).
     - أي بيانات زبائن أو رسائل وهمية/تجريبية مُسبقاً (مثل: `أم سارة`, `نورة`, `أم عبدالله` — يبدأ التطبيق نظيفاً وفارغاً وجاهزاً للبيانات الحقيقية).
     - أي مصطلحات تقنية أو تطويرية للمستخدم العادي (مثل: `موصى به`, `محرك محلي`, `مفتاح Gemini`, `Meta Token`, `Webhook`, `GitHub Pages`, `محاكي`, `بيانات تجريبية`, `onrender`).
   - التطبيق عربي بالكامل **RTL (`dir="rtl"`)** وبأسلوب ودود وواضح للجوال والكمبيوتر.
2. **التعامل مع شي إن (SHEIN):**
   - **يُمنع تماماً** محاولة تجاوز CAPTCHA أو أنظمة الحماية البرمجية. عند وجود حماية، يعتمد التطبيق على الإدخال اليدوي للسعر الأحمر أو إضافة المتصفح [`shein-chrome-extension/`](./shein-chrome-extension/).
3. **العملات المزدوجة (`SAR` + `YER`):**
   - كل سعر وفاتورة وعربون ومتبقي وصافي ربح يُحسب ويعرض بالريال السعودي واليمني وفق سعر الصرف اليومي في الإعدادات.

---

## 3. القواعد المعمارية والتقنية لكل منصة

### أ) الخادم الخلفي (`server/`) — نسخة الكمبيوتر (`Windows EXE`) والسحابة
- **Node.js v22.5+ / v24+ (ESM `.mjs`)** مع **`node:sqlite` (`DatabaseSync`)** المدمج (لا تضف `better-sqlite3` أو أي حزم native C++ غير ضرورية).
- **قاعدة البيانات والنسخ الاحتياطي (`server/db.mjs`):**
  - أرشفة كاملة لكل الرسائل والوسائط (`media_name`, `media_mime`, `wa_msg_id`, `is_deleted_remote`, `is_edited`, `original_body`, `edit_history_json`, `is_history`)، وتصنيف جهات الاتصال (`contact_type`: `customer`/`supplier`/`other`, `classification_source`: `auto`/`manual`, `bag_number` اختياري لغير الزبائن).
  - دوال [`exportFullBackup`](server/db.mjs) و[`restoreFullBackup`](server/db.mjs) تدعم التصدير والاستعادة بملف `.json` محمول مع الوسائط (`mediaFiles` base64) بوضعَي الاستبدال الكامل أو الدمج الذكي بدون تكرار.
- **تحليل المحادثات والتصنيف (`server/chatParser.mjs`, `server/classifier.mjs`):**
  - استيراد محادثات واتساب المصدّرة (`.txt` عربي/إنجليزي لأندرويد وiOS).
  - تصنيف هجين لجهات الاتصال عبر القواعد العربية وأرقام التجار والذكاء الاصطناعي، مع احترام التصنيف اليدوي وعدم الكتابة فوقه وإيقاف الردود التلقائية عن غير الزبائن.
- **الذكاء الاصطناعي والصور (`server/ai.mjs`, `server/shein.mjs`):**
  - استخدام **`@google/genai` >= 3.8.0** فقط وواجهة **`ai.interactions.create(...)`** مع النموذج **`gemini-helium`** (يُمنع استخدام `@google/generative-ai` القديمة أو نماذج `gemini-1.5` / `2.0` / `2.5`).
  - دعم تحليل الصور في [`analyzeAndMatchProductImage`](server/ai.mjs)، واستخراج الكلمات المفتاحية للبحث المباشر في شي إن (`buildSheinSearchUrl`)، ومطابقة الكتالوج العربي المطبّع (`matchCatalogWithCandidates`).
  - يجب أن يعمل المحرك العربي المحلي بسلاسة 100% بدون مفتاح API (بما فيها التقاط المقاسات العربية والإنجليزية بدون `\b` حول العربية، ومنع تأكيد أي قطعة مسعّرة بقيمة `0`).
- **بوابة واتساب (`server/whatsapp.mjs` — `@whiskeysockets/baileys`):**
  - يدعم **كود الربط (8 رموز) برقم الهاتف** (`sock.requestPairingCode`, `browser: ['Ubuntu', 'Chrome', '20.0.0']`, تأخير 3 ثوانٍ قبل الطلب) + **رمز QR** + `syncFullHistory: true` ومراقبة `REVOKE`/`MESSAGE_EDIT` وربط `@lid` برقم الهاتف وأرشفة الردود اليدوية الصادرة (`fromMe`).
  - **مسح تلقائي لجلسة `wa-auth`** عند `DisconnectReason.loggedOut` أو `403` حتى لا تعلق الجلسة التالفة.
  - **إعادة اتصال ذكية:** فورية (`500ms`) عند `515` (`restartRequired`)، ومتدرجة (Exponential Backoff حتى 30 ثانية) لباقي الانقطاعات.
  - **اكتشاف التدخل البشري:** عند رد صاحب المتجر يدوياً من هاتفه (`msg.key.fromMe` وليس من `recentBotMsgIds`) يُسجل الرد ويُوقف البوت لتلك المحادثة (`ai_enabled = 0`) حتى لا يقاطعه.

### ب) تطبيق الأندرويد المدمج (`android-engine/` + `android-native/`)
- **يعمل 100% مستقل على الهاتف بدون كمبيوتر أو خادم خارجي** عبر محرك **`tulir/whatsmeow`** المدمج بالـ Go والمجمّع إلى `waengine.aar` عبر `gomobile bind` على `127.0.0.1:18456` داخل `WhatsAppForegroundService`.
- **أرشيف SQLite ووسائط الأندرويد (`android-engine/waengine.go`):** يحفظ الأحداث في `archive.db` بترقيم مستمر `/wa/inbox?since=&limit=`، ويدعم `HistorySync` و`REVOKE`/`MESSAGE_EDIT` وحل `@lid` وتنزيل كافة الوسائط ونقطة `/wa/media-restore` لاستعادة وسائط النسخ الاحتياطي.
- **قواعد إلزامية لتطبيق الأندرويد (ثبتت باختبار محاكي أندرويد 14 الحقيقي):**
  1. **استخدم `github.com/mattn/go-sqlite3` مع Android NDK (`CGO_ENABLED=1`) — يُمنع استخدام `modernc.org/sqlite`** لأن `modernc.org/libc` يسبب انهيار `SIGSYS` (seccomp) على أندرويد 14+.
  2. **واجهة Go المصدّرة لـ `gomobile bind`:** تُصدّر فقط `StartServer` و`StopServer`؛ أي معالجات أو دوال إضافية يجب أن تكون غير مصدّرة (`lowercase`).
  3. ضبط `os.Setenv("TMPDIR", dataDir)` و`_temp_store=MEMORY` في DSN لـ SQLite لأن `/tmp` غير متاح لتطبيقات أندرويد.
  4. **يُمنع إضافة `BIND_NOTIFICATION_LISTENER_SERVICE`** إلى `AndroidManifest.xml` لأنها تجعل Google Play Protect وحماية سامسونج تحظر تثبيت الـ APK خارج المتجر.
  5. الإبقاء على `packaging { jniLibs { useLegacyPackaging = true } }` (لتقليص الحجم وضغط `.so` وتفعيل `extractNativeLibs="true"`)، و`-ldflags="-s -w"`، و`-androidapi 23`، ودعم `android/arm64,android/arm,android/amd64`.
  6. زيادة `versionCode` تلقائياً (`GITHUB_RUN_NUMBER`) في كل إصدار، وامتداد `BridgeWebChromeClient(this.bridge)` في `MainActivity.java` (لا تستخدم `new WebChromeClient()` الخام حتى لا يتعطل رفع الصور `<input type="file">`).
  7. التحقق دائماً في CI عبر `go test`, `apksigner verify`, `aapt2 dump badging`، ووظيفة **محاكي أندرويد 14 الحقيقي (`verify-apk-on-android-emulator`)** قبل نشر أي Release.

### ج) الواجهة الأمامية (`src/`) والتوافق متعدد المنصات
- React 19 + Vite 6 (`base: './'`) + Tailwind CSS v4 + TypeScript.
- أي نقطة API جديدة في `server/index.mjs` يجب أن يكون لها مقابل في `src/demoStore.ts` (لعمل الـ APK وتجربة الويب بدون خادم).
- أدوات الواجهة المحلية: `src/utils/whatsappExportParser.ts`، `src/utils/contactClassifier.ts`، و`src/utils/geminiClient.ts` (يُحمّل `@google/genai` ديناميكياً عند تفعيل خدمة الذكاء في الهاتف/الويب).
- الصور المرفوعة في `demoStore.ts` تُحوّل وتُضغط إلى JPEG DataURL (`fileToCompressedDataUrl`) ولا تُهمل، والنسخ الاحتياطية على أندرويد تستخدم `navigator.share({ files })` مع تنزيل احتياطي.
- استخدام `copyTextSafe()` للنسخ الآمن و`openWhatsAppDirect()` للإرسال المباشر عبر `wa.me` عند عدم الاتصال بالمحرك.

---

## 4. قواعد الخصوصية والأمان
- **يُمنع منعاً باتاً** رفع أي من التالي إلى GitHub (كلها مستثناة في `.gitignore`):
  - `data/` (`wasita.db`, `wa-auth/`, `uploads/`).
  - ملفات محادثات واتساب المصدّرة (`chat-samples/*.txt`, `*.zip`, `*.csv`).
  - ملفات `.env` أو مفاتيح API أو أرقام هواتف حقيقية للزبائن أو التجار.
- GitHub Releases غير قابلة للتعديل (Immutable): لذلك يُنشئ `.github/workflows/build-releases.yml` وسماً جديداً تلقائياً `v1.0.${GITHUB_RUN_NUMBER}` مع `--latest`.

---

## 5. أوامر الفحص والاختبار والبناء (شغّلها قبل كل Push)
```bash
npm run typecheck           # فحص TypeScript
npm run build               # بناء الواجهة الأمامية في dist/
node --check server/index.mjs && node --check server/db.mjs && node --check server/whatsapp.mjs && node --check server/ai.mjs && node --check server/shein.mjs && node --check server/chatParser.mjs && node --check server/classifier.mjs
cd android-engine && CGO_ENABLED=1 go test -v -timeout 60s . && CGO_ENABLED=1 go vet .
TEST_BASE_URL=http://127.0.0.1:3456 node scripts/test-e2e.mjs   # اختبار API شامل (يتطلب تشغيل الخادم)
```
ولمراجعة السياق التفصيلي الكامل وسجل الأخطاء المحلولة وخارطة التطوير، راجع: **[`docs/PROJECT_CONTEXT.md`](./docs/PROJECT_CONTEXT.md)**.
