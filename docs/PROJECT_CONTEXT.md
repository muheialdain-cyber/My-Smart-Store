# سياق المشروع الكامل وسجل الهندسة — متجري الذكي (My Smart Store — الإصدار الرسمي 2.0.0)

> ملف مكمل لـ [`AGENTS.md`](../AGENTS.md) و[`docs/PROGRESS.md`](./PROGRESS.md)، يوثّق معمارية الإصدار الرسمي `2.0.0`، والوحدات المشتركة، والضمانات الأمنية، وسجل الأخطاء المحلولة.

---

## 1. الهيكل المعماري للإصدار الرسمي 2.0.0

```text
My-Smart-Store/
├── AGENTS.md                        # القواعد الرسمية الموحدة
├── docs/
│   ├── PROJECT_CONTEXT.md           # هذا الملف (المعمارية + سجل الأعطال المحلولة)
│   ├── PROGRESS.md                  # سجل التنفيذ الكامل لكل بنود المراحل 1–4
│   └── screenshots/phase2/          # لقطات Playwright 390×844 لكل الصفحات
├── shared/                          # المنطق الموحد 100% بين الخادم والهاتف
│   ├── accounting.mjs (.d.mts)      # التسعير، تسوية العملتين، توحيد الأرباح، الفواتير، التقارير
│   ├── botNlu.mjs (.d.mts)          # النفي، اللهجات اليمنية/السعودية، Fuse.js، الخيارات المرقمة، التحويل لإنسان
│   └── updater.mjs (.d.mts)         # مقارنة SemVer والتحقق من بصمات SHA-256 للتحديثات
├── server/                          # الخادم الخلفي (Node.js 24 ESM + node:sqlite)
│   ├── index.mjs                    # REST API محمي برمز اقتران + استماع 127.0.0.1 افتراضياً
│   ├── security.mjs                 # CORS مقيد، رمز اقتران، توقيع Meta HMAC-SHA256، فحص Magic Bytes
│   ├── db.mjs                       # SQLite + getPublicSettings + Allowlist + audit_logs + Auto-Backups
│   ├── pricing.mjs / ai.mjs         # مرتبطان بالكامل بـ shared/accounting.mjs وshared/botNlu.mjs
│   └── whatsapp.mjs                 # بوابة Baileys (إعادة اتصال موثوقة، حماية الجلسة، إيصالات، صور PNG)
├── android-engine/                  # محرك واتساب المدمج للأندرويد (Go 1.26 + pinned whatsmeow)
│   ├── waengine.go                  # خادم محلي محمي على 127.0.0.1:18457 + SQLite dedup/ack + ردود خلفية آمنة
│   └── waengine_test.go             # 4 اختبارات Go شاملة للأمان والأرشفة والحالات والردود الخلفية
├── android-native/                  # طبقة أندرويد الأصلية (Capacitor 7 + Java — com.mysmartstore.official)
│   ├── MainActivity.java            # تسجيل NativeWhatsAppPlugin + BridgeWebChromeClient
│   ├── NativeWhatsAppPlugin.java    # جسر Capacitor + تمرير رمز المحرك + إعدادات استثناء البطارية
│   ├── WhatsAppForegroundService.java # خدمة remoteMessaging + NetworkCallback + onTimeout + قنوات الإشعار
│   └── BootReceiver.java            # إعادة التشغيل التلقائي بعد الإقلاع وتحديث التطبيق
├── src/                             # الواجهة العربية RTL (React 19 + React Query + ErrorBoundary)
│   ├── storage/phoneSqlite.ts       # تخزين SQLite على الهاتف + حفظ الصور كملفات + ترحيل آمن من localStorage
│   ├── utils/dateTime.ts            # تحويل وعرض التوقيت المحلي الصحيح
│   ├── demoStore.ts                 # المتجر المحلي الكامل على الهاتف بمطابقة 100% للخادم
│   └── components/                  # Dashboard, Chats, Customers (PNG invoice), OrdersPipeline, SheinPricer,
│                                    # Catalog, Batches, Sorter (MLKit 7), Reports, Settings, WelcomeMigrationModal,
│                                    # PairingSecurityCard, UpdateCheckerCard, ToastProvider, PageRefreshBar
├── electron/main.cjs                # نسخة ويندوز المحمولة مع Single Instance Lock وSystem Tray
├── shein-chrome-extension/          # إضافة Chrome v2.0.0 مع نافذة حفظ رمز الاقتران X-Store-Pairing-Token
├── scripts/                         # test-phase1..4.mjs, test-phase2-playwright.mjs, test-e2e.mjs
└── .github/workflows/
    ├── ci.yml                       # فحص شامل لكل PR (TypeScript + Build + Phases 1-4 + E2E + Go + Playwright)
    └── build-releases.yml           # بناء APK موقّع بالمفتاح الدائم + اختبار ترقية أندرويد 14 + Windows EXE + SHA256SUMS
```

---

## 2. أبرز الأعطال الحرجة التي أُصلحت وتُحرس باختبارات دائمة

1. **مفتاح التوقيع وهوية الحزمة (`S2-1..S2-6`, `P4-5`, `P4-6`):** اعتماد حزمة دائمة `com.mysmartstore.official` ومنفذ `18457` ومفتاح توقيع دائم في GitHub Secrets، مع فشل تلقائي إذا غاب المفتاح واختبار ترقية في المحاكي يثبت بقاء البيانات.
2. **ثبات واتساب في الأندرويد والخادم (`P1-A1..C6`):** تفعيل `InitialAutoReconnect`، معالجة كل أحداث الانقطاع والحظر وتقادم العميل، إصلاح تعليق `connecting` في `Baileys` (خاصةً كود `515`)، منع مسح الجلسة عند إعادة الاتصال، حماية `@lid`، وحظر استبدال الجلسة إلا بتأكيد صريح.
3. **خدمة الخلفية على أندرويد 14/15 (`P1-B1..B7`):** التحول من `dataSync` (المحدود بـ 6 ساعات) إلى `remoteMessaging` مع `onTimeout` و`BootReceiver` و`NetworkCallback` وحذف `WhatsAppNotificationService.java` الميت.
4. **سلامة البيانات والسباقات (`P1-D1..F3`):** نقل تخزين الهاتف إلى SQLite + ملفات صور، معاملات متسلسلة دون انتظار الشبكة داخل القفل، منع تكرار الرسائل والردود عبر `wa_msg_id` و`/wa/inbox/ack`، منع دمج الزبونات بالاسم، عدم التحول التلقائي للوضع الفارغ عند انقطاع الخادم، ونسخ احتياطي يومي (7 نسخ) دون المفاتيح السرية.
5. **الواجهة وتجربة الجوال (`P2-1..P2-14`):** اعتماد `React Query` لكل الصفحات، إصلاح شاشة `SorterView` البيضاء (`removeChild`) بـ `@capacitor-mlkit/barcode-scanning@7.5.0` وفصل حاوية الكاميرا، حماية مسودات المحادثات ونموذج الإعدادات، التوقيت المحلي، وتصدير الملفات في WebView.
6. **دقة الحسابات وفهم اللهجات والطلبات (`P3-A1..C5`):** عزل `quoted` عن الدفعات، تسوية كسور العملتين (`0.00 ر.س` عند السداد الكامل باليمني)، تجميد سعر الصرف للطلبات المؤكدة، تطابق 100% للربح بين لوحة التحكم والدفعات والهاتف والخادم، معالجة النفي واللهجات (58 رسالة اختبارية)، التحويل لإنسان، لوحة المراحل الـ7، سجل التغييرات، والفاتورة كصورة PNG حقيقية.
7. **التحصين الأمني (`P4-1..P4-7`):** استماع محلي `127.0.0.1` افتراضياً، CORS مقيد، رمز اقتران قابل للإلغاء لكل `/api` و`/uploads` وإضافة المتصفح، إخفاء المفاتيح السرية وقبول المفاتيح المعروفة فقط، توقيع Meta HMAC-SHA256، فحص Magic Bytes للملفات المرفوعة، وتحديثات موثّقة ببصمة `SHA-256`.
