# سياق المشروع الكامل وسجل الهندسة — متجري الذكي (My Smart Store)

> هذا الملف مكمل لملف [`AGENTS.md`](../AGENTS.md) ويحفظ الحالة المعمارية الكاملة، الأخطاء التي اكتُشفت وأُصلحت، نتائج الاختبارات الحية، وخارطة التطوير القادمة بحيث يستطيع أي مطور أو أداة ذكاء اصطناعي استكمال العمل فوراً من حيث توقفنا.

---

## 1. الهيكل الكامل للمشروع

```text
My-Smart-Store/
├── AGENTS.md                        # القواعد الرسمية الموحدة لجميع أدوات الذكاء الاصطناعي
├── CLAUDE.md / GEMINI.md / .cursorrules / .github/copilot-instructions.md
├── docs/PROJECT_CONTEXT.md          # هذا الملف (السياق المعماري + سجل الإصلاحات + الخارطة)
├── server/                          # الخادم الخلفي (Node.js 24 ESM + node:sqlite)
│   ├── index.mjs                    # REST API + خدمة الواجهة + /api/backup/* + /api/ai/analyze-image + /api/chats/import
│   ├── db.mjs                       # SQLite مدمج + أرشفة الوسائط والمحذوف/المعدّل + exportFullBackup / restoreFullBackup
│   ├── pricing.mjs                  # حاسبة السعر الأحمر بالريال السعودي واليمني + الفواتير والردود
│   ├── shein.mjs                    # استخراج روابط وأكواد SKU + buildSheinSearchUrl (بدون تجاوز CAPTCHA)
│   ├── chatParser.mjs               # تحليل ملفات تصدير واتساب .txt (أندرويد وiOS بالعربية والإنجليزية)
│   ├── classifier.mjs               # تصنيف جهات الاتصال (زبونة / تاجر / أخرى) هجيناً مع احترام التعديل اليدوي
│   ├── ai.mjs                       # تحليل الرسائل والصور + matchCatalogWithCandidates + analyzeAndMatchProductImage
│   └── whatsapp.mjs                 # بوابة Baileys (كود 8 رموز + QR + HistorySync + REVOKE/EDIT + LID + تدخل بشري)
├── android-engine/                  # محرك واتساب المدمج داخل تطبيق الأندرويد (Go + tulir/whatsmeow)
│   ├── go.mod                       # Go 1.26 + whatsmeow + mattn/go-sqlite3
│   ├── waengine.go                  # خادم HTTP محلي (127.0.0.1:18456) + archive.db + /wa/inbox + /wa/media-restore
│   ├── waengine_test.go             # اختبارات Go حية (اتصال واتساب + أرشفة/حذف/تعديل/HistorySync + /wa/media-restore)
│   └── cmd/devserver/main.go        # أداة تشغيل محلية لتجربة المحرك على الكمبيوتر
├── android-native/                  # طبقة أندرويد الأصلية (Capacitor 7 + Java)
│   ├── MainActivity.java            # تسجيل NativeWhatsAppPlugin + BridgeWebChromeClient (الكاميرا والملفات) + تشغيل الخدمة
│   ├── NativeWhatsAppPlugin.java    # جسر Capacitor لتشغيل المحرك وفتح واتساب الأعمال بضغطة زر
│   └── WhatsAppForegroundService.java # خدمة خلفية (dataSync) تحفظ اتصال واتساب حياً أثناء التبديل بين التطبيقات
├── src/                             # الواجهة العربية RTL (React 19 + Vite 6 + Tailwind v4)
│   ├── utils/
│   │   ├── whatsappExportParser.ts  # مستورد محادثات .txt على الهاتف/المتصفح
│   │   ├── contactClassifier.ts     # مصنف جهات الاتصال على الهاتف/المتصفح
│   │   └── geminiClient.ts          # تحليل الصور الذكي (@google/genai ديناميكياً) + مطابقة الكتالوج العربي على الأندرويد
│   ├── App.tsx                      # القائمة الجانبية + شريط التنقل السفلي للجوال + جسر الرسائل الواردة (Paged /wa/inbox)
│   ├── api.ts                       # طبقة API + openWhatsAppDirect + copyTextSafe + رابط خادم اختياري
│   ├── nativeWhatsApp.ts            # جسر React + /wa/inbox pagination + نسخ/استعادة وسائط الأندرويد
│   ├── demoStore.ts                 # قاعدة بيانات محلية على الهاتف/المتصفح + جميع نقاط API + AI للصور + النسخ الاحتياطي
│   ├── types.ts                     # أنواع TypeScript
│   └── components/                  # DashboardView, ChatsView, CustomersView, SheinPricerView, CatalogView, BatchesView, SorterView, SettingsView, DownloadModal
├── electron/                        # تغليف نسخة ويندوز المحمولة المستقلة (Electron 39)
├── shein-chrome-extension/          # إضافة Chrome لالتقاط السعر الأحمر من شي إن
├── scripts/                         # test-e2e.mjs, sync-to-github.ps1/.sh, import-whatsapp-chat.mjs, prepare-electron-pkg.mjs, wpd-whatsapp-backup.ps1
└── .github/workflows/
    ├── ci.yml                       # فحص TypeScript + بناء + فحص صياغة جميع ملفات الخادم
    ├── deploy-pages.yml             # نشر تلقائي للواجهة على GitHub Pages (https://muheialdain-cyber.github.io/My-Smart-Store/)
    └── build-releases.yml             # بناء APK (gomobile + whatsmeow + apksigner + اختبار محاكي أندرويد 14) + بناء Windows EXE + نشر Release
```

---

## 2. دروس وأخطاء حرجة تم اكتشافها وحلها (لا تعِد إدخالها!)

| المشكلة المكتشفة | السبب الجذري | الحل المعتمد والمثبت |
|---|---|---|
| تعذر مسح QR على نفس الهاتف | لا يمكن توجيه كاميرا الهاتف لشاشته | اعتماد **كود الربط (8 رموز) برقم الهاتف** كطريقة افتراضية (`PairPhone` في `whatsmeow` و`requestPairingCode` في `Baileys`) مع زر «نسخ الكود وفتح واتساب الآن». |
| تطبيق الأندرويد السابق كان «جامداً» لا يصدر كوداً (`3.3 MB`) | كان مجرد WebView بدون محرك واتساب مدمج | دمج محرك **`tulir/whatsmeow`** أصلياً داخل الـ APK عبر `gomobile bind` (`waengine.aar`) على `127.0.0.1:18456` داخل `WhatsAppForegroundService`. |
| انهيار `SIGSYS` على أندرويد 14 عند فتح قاعدة البيانات | `modernc.org/sqlite` + `modernc.org/libc` يستدعي syscalls محظورة بـ seccomp على أندرويد 14 | استبداله بمكتبة **`github.com/mattn/go-sqlite3`** المبنية عبر Android NDK (`CGO_ENABLED=1`) + `TMPDIR=dataDir` + `_temp_store=MEMORY`. **نجح الاختبار الحي على محاكي أندرويد 14!** |
| رفض التثبيت على هواتف سامسونج / أندرويد 13–15 | وجود صلاحية `BIND_NOTIFICATION_LISTENER_SERVICE` التي يحظرها Google Play Protect + ثبات `versionCode=1` + ملف 66 MB غير مضغوط | إزالة `BIND_NOTIFICATION_LISTENER_SERVICE`، زيادة `versionCode` تلقائياً، تفعيل `useLegacyPackaging = true` و`-ldflags="-s -w"` (انخفض الحجم إلى `~21 MB` شاملاً 3 معماريات `arm64 + arm + amd64`). |
| تسرّب `PushName` لصاحب الحساب وتكرار `@lid` | إسناد `PushName` على رسائل `IsFromMe` أو إنشاء جهة اتصال منفصلة لكل `@lid` | تجاهل `PushName` عند `IsFromMe`، وحفظ جدول ربط `@lid → phone` في `whatsmeow` و`Baileys`. |
| توقف تحميل `archive.db` بين اختبارات Go على Linux | بقاء `os.Setenv("TMPDIR")` على مجلد مؤقت انتهى من الاختبار السابق | إضافة `ensureWritableTempDir()` لاختبار قابلية الكتابة قبل الإسناد، وإبقاء كل الدوال الإضافية في `waengine.go` غير مصدّرة (`lowercase`) لتوافق `gomobile bind`. |
| فشل تحميل النسخة الاحتياطية `.json` داخل Android WebView | قيود `<a download="blob:...">` في WebView | استخدام `navigator.share({ files })` لمشاركة وحفظ النسخة الاحتياطية من الهاتف مع خيار التنزيل المباشر كبديل، ونقل الوسائط عبر `/wa/media-restore` ↔ `/uploads/`. |
| عدم ظهور QR بعد انتهاء جلسة سابقة في `Baileys` | ملفات `data/wa-auth/creds.json` التالفة لم تكن تُمسح عند `loggedOut`/`403` | مسح `WA_AUTH_DIR` تلقائياً عند `loggedOut`/`403` وانتظار تجهيز `qrDataUrl` مباشرة في `POST /api/whatsapp/connect`. |
| ضياع الصور المرفوعة في وضع الأندرويد/المتصفح | `demoStore.ts` كان يقرأ القيم النصية فقط من `FormData` | إضافة `fileToCompressedDataUrl()` لتحويل وضغط الصور المرفقة وحفظها وعرضها في المحادثات والسلال والفواتير والفرز. |
| فشل التقاط المقاسات العربية (`لارج / ميديم / سمول`) | `\b` في JavaScript Regex لا يعمل مع الحروف العربية | فصل `SIZE_ASCII_REGEX` عن `SIZE_AR_REGEX` وتطبيع الحروف العربية في مطابقة الكتالوج. |
| احتمال تأكيد قطعة بسعر `0 ر.س` | استعلام `lastQuoted` لم يكن يشترط `unit_sell_sar > 0` | إضافة شرط `unit_sell_sar > 0` في `server/ai.mjs` و`src/demoStore.ts`. |
| تعطل `<input type="file">` على أندرويد | استبدال `BridgeWebChromeClient` بـ `new WebChromeClient()` خام | الوراثة من `new BridgeWebChromeClient(this.bridge)` في `MainActivity.java`. |
| فشل تحديث Release على GitHub (`HTTP 422`) | GitHub Releases أصبحت Immutable لا تسمح بحذف/استبدال أصول وسم قديم | إنشاء وسم جديد تلقائياً `v1.0.${GITHUB_RUN_NUMBER}` مع `--latest` واستخدام رابط `/releases/latest/download/...`. |

---

## 3. ما تم التحقق منه واختباره بنجاح (المستودع النشط: `muheialdain-cyber/My-Smart-Store`)
- **الإصدار المنشور الحالي (`v1.0.1`):** نجحت جميع وظائف `Build & Publish Native Apps` (`My-Smart-Store.apk` 21.1 MB + `My-Smart-Store-Windows.exe` 94.4 MB) مع النشر التلقائي على GitHub Pages.
- **محاكي أندرويد 14 الحقيقي (`verify-apk-on-android-emulator`):** تثبيت وتشغيل `com.mysmartstore.app`، واستجابة `127.0.0.1:18456/wa/health` و`/wa/connect` (`qr_ready`)، صفر انهيارات.
- **اختبارات Go (`android-engine/waengine_test.go`):** `TestEngineHealthAndConnectQR` و`TestArchivePersistenceRevokeEditAndHistory` (بما فيها استمرارية SQLite، التعديل والحذف، HistorySync، و`/wa/media-restore`) ← `PASS`.
- **اختبار API الآلي (`scripts/test-e2e.mjs`):** اجتاز اختبارات الأرشفة والاستيراد، التصنيف الذكي واليدوي، النسخ الاحتياطي والاستعادة مع الوسائط ومنع التكرار، وتحليل الصور ومطابقة الكتالوج ← `ALL E2E API TESTS PASSED ✓`.

---

## 4. حالة خارطة التطوير
- [x] **المرحلة أ — الأرشفة الكاملة للمحادثات والوسائط:** حفظ الوارد والصادر والمحذوف والمعدّل و`HistorySync`، حل `@lid`، بحث وفلاتر، واستيراد محادثات `.txt`.
- [x] **المرحلة ب — تصنيف جهات الاتصال ذكياً ويدوياً:** فرز تلقائي ويدوي بضغطة زر (`زبونة / تاجر / أخرى`) وإيقاف ردود البوت لغير الزبائن.
- [x] **المرحلة ج — النسخ الاحتياطي والاستعادة الكاملة (`Export/Import JSON` + وسائط):** تصدير واستعادة متوافقة بين الكمبيوتر والأندرويد بوضعَي الدمج والاستبدال.
- [x] **المرحلة د — تسعير الصور والتعرف الذكي على المنتجات:** تفعيل قراءة الصور بالذكاء الاصطناعي في الأندرويد والكمبيوتر، تطبيع مطابقة الكتالوج العربي، روابط بحث شي إن المباشرة، والتسعير الفوري للسلة.
- [ ] **مفتاح توقيع أندرويد ثابت (GitHub Actions Secret Keystore):** تخزين `ANDROID_KEYSTORE_BASE64` في أسرار المستودع حتى يقبل أندرويد التحديث المباشر فوق النسخة المثبتة دون حذفها أولاً.
- [ ] **مزامنة سحابية تلقائية اختيارية 24/7 (`render.yaml` / `Dockerfile`):** لمن يرغب بمزامنة لحظية تلقائية بين الهاتف والكمبيوتر دون نقل ملفات النسخ الاحتياطي يدوياً.
