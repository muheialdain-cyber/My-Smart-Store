# AGENTS.md — القواعد والسياق المرجعي لتطبيق «متجري الذكي» (My Smart Store — الإصدار الرسمي 2.0.0)

هذا الملف هو **المصدر الموحد والرسمي للقواعد والسياق** لأي مطور أو أداة ذكاء اصطناعي تعمل على هذا المستودع.

---

## 1. هوية المشروع الرسمية (الإصدار 2.0.0+)
- **الاسم الرسمي:** **متجري الذكي (`My Smart Store`)** — الإصدار `2.0.0`
- **معرّف حزمة أندرويد الدائم:** `com.mysmartstore.official` (لتعمل بجانب النسخة القديمة `com.mysmartstore.app` دون مسح بياناتها، وموقّعة بمفتاح دائم محفوظ في GitHub Secrets بحيث تُثبَّت كل التحديثات القادمة فوقها دون فقدان البيانات).
- **المنفذ المحلي لمحرك الأندرويد:** `127.0.0.1:18457` محمي برمز تشغيل عشوائي (`Authorization: Bearer <token>` + `engine.token`) وCORS مقيد بمصدر التطبيق.
- **المستودع:** `https://github.com/muheialdain-cyber/My-Smart-Store`
- **الروابط الرسمية:**
  - الويب: `https://muheialdain-cyber.github.io/My-Smart-Store/`
  - أندرويد APK: `https://github.com/muheialdain-cyber/My-Smart-Store/releases/latest/download/My-Smart-Store.apk`
  - ويندوز EXE: `https://github.com/muheialdain-cyber/My-Smart-Store/releases/latest/download/My-Smart-Store-Windows.exe`

---

## 2. قواعد المنتج والواجهة الصارمة (ممنوع كسرها)
1. **واجهة عربية RTL نهائية ونظيفة (`src/`):**
   - يُمنع ظهور أي إشارات شخصية (`زوجتك`, `TECNO`) أو بيانات زبائن وهمية (`أم سارة`, `أم عبدالله`) أو مصطلحات تقنية للمستخدم العادي (`موصى به`, `مفتاح Gemini`, `Meta Token`, `Webhook`, `محاكي`, `تجريبي`).
2. **التعامل مع شي إن (SHEIN):**
   - يُمنع تجاوز CAPTCHA أو أنظمة الحماية. الاعتماد على الإدخال اليدوي للسعر الأحمر أو إضافة المتصفح [`shein-chrome-extension/`](./shein-chrome-extension/) المرتبطة برمز الاقتران.
3. **وحدة المنطق المشترك (`shared/`):**
   - كل معادلات التسعير والحسابات والربح والتقريب (`shared/accounting.mjs`) وفهم اللهجات (`shared/botNlu.mjs`) والتحقق من التحديثات (`shared/updater.mjs`) مشتركة ومطابقة 100% بين الخادم (`server/`) والهاتف (`src/demoStore.ts`).
   - **قاعدة الشحن والأرباح:** الشحن المحصّل من الزبونة يُعرض منفصلاً وليس ضمن صافي الربح افتراضياً (`include_shipping_in_profit = '0'`) مع خيار تفعيله في الإعدادات.
   - **قاعدة `quoted`:** أي قطعة بحالة تسعير فقط لا تدخل أي دفعة شراء (`batch_id = null`) ولا تُحسب مديونية ولا تتغير حالتها عبر `propagateStatus`.

---

## 3. القواعد المعمارية والأمنية لكل منصة

### أ) الخادم الخلفي (`server/`) ونسخة ويندوز (`electron/main.cjs`)
- **Node.js v22.5+ / v24+ (ESM `.mjs`)** مع **`node:sqlite` (`DatabaseSync`)** المدمج.
- **الأمان الافتراضي (`server/security.mjs`, `server/index.mjs`):**
  - الاستماع افتراضياً على **`127.0.0.1`** فقط (لا `0.0.0.0` إلا عند تفعيل ربط الهاتف على الشبكة المحلية صراحةً).
  - CORS مقيد بالمصادر المحلية والتطبيق وإضافة المتصفح؛ وعند تفعيل الشبكة المحلية أو الاتصال من الإضافة يُشترط رمز اقتران قابل للتغيير والإلغاء (`X-Store-Pairing-Token` أو `?token=`) لكل مسارات `/api/*` و`/uploads/*`.
  - `GET /api/settings` يخفي جميع المفاتيح السرية ويُرجع أعلام `has_*` فقط؛ و`PUT /api/settings` يقبل مفاتيح الإعدادات المعتمدة (`ALLOWED_SETTING_KEYS`) فقط.
  - `POST /api/whatsapp/webhook` يتحقق من توقيع Meta (`X-Hub-Signature-256`) بـ `crypto.timingSafeEqual`.
  - جميع مسارات رفع الملفات تمر عبر `requireSafeUpload` للتحقق من بصمة البايتات الحقيقية (Magic Bytes) ورفض HTML/SVG/EXE المتنكرة، مع ترويستَي `X-Content-Type-Options: nosniff` و`Content-Security-Policy: sandbox` على `/uploads`.
- **بوابة واتساب (`server/whatsapp.mjs` — Baileys):**
  - مؤقت إعادة اتصال واحد قابل للإلغاء (`status = 'reconnecting'` بدل العلق على `connecting`)، حارس تجاهل `socket` قديم، اتصال تلقائي عند وجود جلسة مسجلة، حماية الجلسة من الحذف إلا بتأكيد تغيير الرقم، حل `@lid` عبر `senderPn`، حالات إرسال صادقة من إيصالات واتساب، وحد سرعة للرد التلقائي.
- **Electron (`electron/main.cjs`):** منع تشغيل نسختين (`requestSingleInstanceLock`) وتصغير إلى شريط النظام (Tray) مع خيار خروج نهائي واضح.

### ب) تطبيق الأندرويد المدمج (`android-engine/` + `android-native/`)
- **محرك `tulir/whatsmeow` مدمج عبر `gomobile bind` (`waengine.aar`)** بإصدارات مثبّتة في `go.mod`/`go.sum` (دون `@latest`)، على `127.0.0.1:18457` محمياً برمز تشغيل عشوائي.
- **خدمة الخلفية (`WhatsAppForegroundService.java`):**
  - نوع الخدمة المعتمد هو **`remoteMessaging`** مع صلاحية `FOREGROUND_SERVICE_REMOTE_MESSAGING` على API 34+ وتوافق كامل للإصدارات الأقدم وتنفيذ `onTimeout` (تم استبدال `dataSync` لتفادي حد 6 ساعات على أندرويد 15).
  - تشمل `BootReceiver` لإعادة التشغيل بعد الإقلاع وتحديث التطبيق، ومراقب الشبكة (`ConnectivityManager.NetworkCallback`) لطلب `/wa/reconnect` فور عودة الإنترنت، وإشعاراً دائماً بحالة حقيقية وإشعاراً منفصلاً للرسائل الجديدة، وقواعد الرد الآمنة في الخلفية (`/wa/auto-reply-config`).
- **قواعد إلزامية ثابتة لأندرويد:**
  1. استخدام `github.com/mattn/go-sqlite3` مع `CGO_ENABLED=1` (ممنوع `modernc.org/sqlite` لتفادي `SIGSYS` على أندرويد 14+).
  2. تصدير `StartServer` و`StopServer` فقط لـ `gomobile bind`؛ وتعيين `TMPDIR` إلى مجلد التطبيق مع `_temp_store=MEMORY`.
  3. **يُمنع منعاً باتاً** إضافة `BIND_NOTIFICATION_LISTENER_SERVICE`.
  4. استخدام `@capacitor-community/sqlite@7.0.3` و`@capacitor/filesystem@7.1.9` و`@capacitor/share@7.0.3` و`@capacitor-mlkit/barcode-scanning@7.5.0` (متوافقة مع Capacitor 7).
  5. **التوقيع الدائم:** يفشل بناء الإصدار الرسمي في `build-releases.yml` إذا غابت أسرار التوقيع الدائم (`ANDROID_KEYSTORE_*`) ولا يولّد مفتاحاً مؤقتاً أبداً.

### ج) الواجهة الأمامية (`src/`)
- React 19 + Vite 6 + Tailwind v4 + TypeScript + `@tanstack/react-query@5.109.0` + `react-error-boundary@6.1.7` + `fuse.js@7.3.0` + `html-to-image@1.11.13`.
- حفظ التوقيت وعرضه بالتوقيت المحلي (`src/utils/dateTime.ts`)، عدم فقدان تعديلات الإعدادات أو مسودات المحادثات أثناء التحديث التلقائي، وفحص التحديثات داخل التطبيق بالتحقق من `SHA-256` وبموافقة المستخدم فقط.

---

## 4. أوامر الفحص الإلزامية قبل كل Push / PR
```bash
npm run typecheck
npm run build
npm run test:phase1
npm run test:phase2
npm run test:phase3
npm run test:phase4
(cd android-engine && CGO_ENABLED=1 go test -v -timeout 60s . && CGO_ENABLED=1 go vet ./...)
```
ولمراجعة السياق التفصيلي وسجل التقدم: [`docs/PROJECT_CONTEXT.md`](./docs/PROJECT_CONTEXT.md) و[`docs/PROGRESS.md`](./docs/PROGRESS.md).
