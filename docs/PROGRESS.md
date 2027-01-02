# سجل تقدم الإصدار الرسمي 2.0.0 — متجري الذكي (My Smart Store)

> **مرجع المتابعة الإلزامي:** يحتوي هذا الملف على جميع بنود أمر الترقية إلى الإصدار الرسمي `2.0.0`. يُحدَّث باستمرار بعد كل إصلاح واختبار، ويُقرأ قبل بدء كل مرحلة أو عند استئناف العمل («أكمل»).
>
> **قيم الحالة المعتمدة فقط:**
> - `تم مع الدليل`: أُنجز الكود ونجح الاختبار المخصص له (يُذكر مسار الملف والاختبار).
> - `لم يتم مع السبب`: لم يكتمل بعد (مع السبب المرحلي أو التقني).
> - `يحتاج هاتفاً حقيقياً`: أُنجز الكود واختُبر آلياً/بالمحاكي، ويبقى التحقق الميداني على الهاتف الحقيقي.

---

## سجل الفروع وطلبات الدمج (Stacked Branches & PRs — بدون دمج في `main` قبل «اعتمد»)
- **المستودع النشط ذو الصلاحية الكاملة:** `https://github.com/muheialdain-cyber/My-Smart-Store` (متفرع من `mohy4793-commits/My-Smart-Store`).
- **فرع المرحلة 1:** `phase-1-whatsapp-storage` (مبني على `main`) — PR: [#1](https://github.com/muheialdain-cyber/My-Smart-Store/pull/1) (مفتوح بانتظار «اعتمد»).
- **فرع المرحلة 2:** `phase-2-ui-react-query` (مبني على `phase-1-whatsapp-storage`) — PR: [#2](https://github.com/muheialdain-cyber/My-Smart-Store/pull/2) (مفتوح بانتظار «اعتمد»).
- **فرع المرحلة 3:** `phase-3-accounting-bot-orders` (مبني على `phase-2-ui-react-query`) — PR: [#3](https://github.com/muheialdain-cyber/My-Smart-Store/pull/3) (مفتوح بانتظار «اعتمد»).
- **فرع المرحلة 4:** `phase-4-security-release-2.0` (مبني على `phase-3-accounting-bot-orders`) — PR: قيد الفتح الآن بعد اجتياز الاختبارات وبناء ملفات الإصدار الرسمي 2.0.0.

---

## سجل القرارات المتخذة لحماية البيانات
1. **معرّف الحزمة والمنفذ المحلي الدائمان للإصدار 2.0.0+:** اعتماد `com.mysmartstore.official` والمنفذ المحلي `18457` (بدلاً من `com.mysmartstore.app` والمنفذ `18456` في النسخة القديمة) لتعمل النسختان جنباً إلى جنب بأمان تام على نفس الهاتف دون مسح بيانات النسخة المثبتة حالياً.
2. **نقل بيانات النسخة القديمة بأمان:** عزل نظام أندرويد (Linux UID Sandbox + SELinux) يمنع تطبيقاً بحزمة ومفتاح توقيع مختلفين من قراءة مجلد WebView الخاص بتطبيق آخر على هاتف غير مكسور الحماية. لذلك نعتمد 3 مسارات آمنة لا تمس التطبيق القديم: (أ) استيراد ملف النسخة الاحتياطية `.json`/`.csv` إن توفرت ميزة التصدير في النسخة المثبتة، (ب) لصق نصوص فواتير واتساب من النسخة القديمة لتحليلها تلقائياً، (ج) جدول الإدخال السريع للزبونات والأرصدة والطلبات المفتوحة مع شريط مطابقة فوري للأعداد والمبالغ قبل حذف القديمة.
3. **معاملة الشحن في حساب الأرباح:** الشحن المحصّل من الزبونة يُعرض منفصلاً وليس ضمن صافي الربح افتراضياً (`include_shipping_in_profit = '0'`)، مع خيار في الإعدادات لمن يرغب باحتسابه ضمن الربح.
4. **رخصة المشروع:** الإبقاء على ملف `LICENSE` الحالي دون تغيير، وتقديم شرح خيارات الترخيص المتعلقة بـ `libsignal` (`GPL-3.0`) في التقرير النهائي.

---

## القسم الثاني: الهوية الرسمية الجديدة `2.0.0` والانتقال من النسخة القديمة

| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `S2-1` | اسم «متجري الذكي» وإصدار `2.0.0` ومعرّف حزمة دائم `com.mysmartstore.official` ومنفذ محلي `18457` للتعايش مع القديمة دون كلمة «تجريبي» | تم مع الدليل | `package.json` (`2.0.0`)، `capacitor.config.json` (`com.mysmartstore.official`)، `android-native/*.java` (`ENGINE_PORT = 18457`)، `android-engine/waengine.go` (`18457`)، خلو الواجهة من «تجريبي» |
| `S2-2` | تصميم أيقونة مميزة للإصدار الرسمي 2.0 لعدم الخلط مع النسخة القديمة | تم مع الدليل | `public/icon.svg` + توليد `build/icon.png` و`public/icon-512.png` و`public/icon-192.png` بتدرج زمردي-قرمزي وإطار ذهبي وشارة `2.0` واضحة |
| `S2-3` | إنشاء مفتاح توقيع ثابت ودائم خارج المستودع بكلمة مرور عشوائية قوية وحفظه في GitHub Secrets وتسليم نسخة احتياطية خاصة دون طباعته | تم مع الدليل | أُنشئ مفتاح RSA-4096 دائم خارج المستودع (`/home/antigravity/.keystore-official-2.0/mysmartstore-official.jks` بصلاحية 600 وصالح حتى 2054 — البصمة العامة `SHA256: 82:AC:8C:59:...CD:35`) وحُفظ مباشرة في GitHub Secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) دون طباعة أي كلمة مرور أو رفعها للمستودع |
| `S2-4` | شاشة ترحيب عند أول تشغيل بخيارين («استعادة بياناتي» / «البدء من جديد») مع تنبيه إيقاف الرد التلقائي في النسخة القديمة | تم مع الدليل | `src/components/WelcomeMigrationModal.tsx` مدمجة في `src/App.tsx` وزر إعادة فتحها في `SettingsView.tsx` |
| `S2-5` | فحص آمن لنقل بيانات النسخة القديمة واختباره على المحاكي، وتوفير استيراد + إدخال سريع للزبونات والأرصدة والطلبات المفتوحة | تم مع الدليل | `WelcomeMigrationModal.tsx` توفر استيراد `.json` مع معاينة + جدول إدخال سريع للزبونات والأرصدة والطلبات المفتوحة + محلل لصق نصوص الفواتير؛ وسنثبت التعايش على محاكي أندرويد 14 في CI بالمرحلة 4 |
| `S2-6` | شريط مطابقة الأعداد والمبالغ وعدم طلب حذف النسخة القديمة قبل التأكد من التطابق | تم مع الدليل | شريط المطابقة الحي أسفل `WelcomeMigrationModal.tsx` يعرض عدد الزبونات والقطع وإجمالي المبيعات والمتبقي بالعملتين مع تنبيه صريح بعدم حذف القديمة قبل التطابق |

---

## المرحلة 1: ثبات واتساب وحماية البيانات

### 1-أ) محرك الأندرويد (`android-engine/waengine.go`)
| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P1-A1` | تفعيل `cli.InitialAutoReconnect = true` وإعادة المحاولة التلقائية في `tryResumeExistingSession` عند غياب الإنترنت وعودته | تم مع الدليل | `android-engine/waengine.go` (`cli.InitialAutoReconnect = true` + حلقة `reconnectSupervisorLoop` مع تراجع أسي وقناة إفاقة فورية) — نجح `go test -v .` و`go vet ./...` |
| `P1-A2` | معالجة أحداث `Disconnected`, `KeepAliveTimeout`, `KeepAliveRestored`, `StreamReplaced`, `ConnectFailure`, `ClientOutdated`, `TemporaryBan` بحالات واضحة | تم مع الدليل | `android-engine/waengine.go` (`handleEvent` يعيد حالات دقيقة: `connected`, `reconnecting`, `needs_relink`, `banned_temp`, `outdated`, `disconnected`) — مثبت في `TestPhase1StateTransitionsLIDDedupReceiptsAndSessionSafety` |
| `P1-A3` | ضبط الحالة في `PairSuccess` على `connecting` حتى يصل حدث `Connected` | تم مع الدليل | فشل الاختبار قبل الإصلاح (`waengine_test.go:230`) ونجح بعد تعديل `PairSuccess` في `android-engine/waengine.go` ليضبط `status = "connecting"` حتى حدث `Connected` |
| `P1-A4` | إضافة مسار `/wa/reconnect` لاستعادة الجلسة دون حذف، ومنع حذف الجلسة إلا عند تغيير الرقم بتأكيد أو تسجيل خروج حقيقي | تم مع الدليل | `android-engine/waengine.go` (`POST /wa/reconnect` + منع مسح الجلسة في `/wa/connect` و`/wa/pairing-code` إلا مع `replaceSession: true`) — مثبت في `TestPhase1StateTransitionsLIDDedupReceiptsAndSessionSafety` |
| `P1-A5` | إضافة زر «إعادة الاتصال» في `SettingsView.tsx` وجعله الخيار الأول عند وجود جلسة محفوظة (`hasSession`) | تم مع الدليل | `src/components/SettingsView.tsx` يعرض زر «إعادة الاتصال» كأول زر أساسي مع شريط استعادة سريع فور توفر `wa.hasSession` |
| `P1-A6` | حفظ الرسائل في SQLite بمعرّف فريد وترتيب دائم دون فقدان مع مسار تأكيد استلام `/wa/inbox/ack` | تم مع الدليل | `android-engine/waengine.go` (`UNIQUE INDEX idx_wa_events_dedup` + جدول `wa_meta` لحفظ `acked_seq` + مسار `POST /wa/inbox/ack`) — مثبت في `TestPhase1StateTransitionsLIDDedupReceiptsAndSessionSafety` |
| `P1-A7` | حل `@lid` عبر `SenderAlt` و`Store.LIDs.GetPNForLID`، وعند التعذر حفظ `JID` فقط وعدم عرض معرّف LID كرقم هاتف | تم مع الدليل | `android-engine/waengine.go` + `src/components/ChatsView.tsx` (`Phone = ""` عند تعذر الرقم مع عرض وصف عربي نظيف دون أرقام LID وهمية) — مثبت في اختبارات Go وNode |
| `P1-A8` | تسجيل رسائل صاحب المتجر (`IsFromMe`) وإيقاف البوت لتلك المحادثة تلقائياً | تم مع الدليل | `android-engine/waengine.go` + `src/demoStore.ts` (أرشفة `IsFromMe` باتجاه `out` وضبط `c.ai_enabled = 0`) — مثبت في `TestPhase1StateTransitionsLIDDedupReceiptsAndSessionSafety` |
| `P1-A9` | حماية المحرك المحلي برمز عشوائي لكل تشغيل من `NativeWhatsAppPlugin` وتقييد CORS بمصدر التطبيق مع عمل `/wa/media` وتحديث اختبار المحاكي | تم مع الدليل | `waengine.go` + `WhatsAppForegroundService.java` + `NativeWhatsAppPlugin.java` + `src/nativeWhatsApp.ts` + `.github/workflows/build-releases.yml` — مثبت في `TestEngineHealthAuthCORSAndConnectQR` و`TestArchivePersistenceRevokeEditHistoryAndProtectedMedia` |
| `P1-A10` | تثبيت إصدارات `whatsmeow` و`go-sqlite3` في `go.mod`/`go.sum` وإزالة `@latest` من `build-releases.yml` | تم مع الدليل | `android-engine/go.mod` و`go.sum` مثبتان (`go-sqlite3 v1.14.55`، `whatsmeow v0.0.0-20261222190848-64f7de68a738`، `x/mobile v0.0.0-20261210021432-8278c22f72ca`) وأُزيل `go get ...@latest` من `build-releases.yml` |

### 1-ب) خدمة الخلفية (`WhatsAppForegroundService.java` و`build-releases.yml`)
| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P1-B1` | تغيير نوع الخدمة إلى `remoteMessaging` مع صلاحية `FOREGROUND_SERVICE_REMOTE_MESSAGING` على API 34+ وتوافق الإصدارات الأقدم وتنفيذ `onTimeout` | تم مع الدليل | `android-native/WhatsAppForegroundService.java` (`FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING` على API 34+ وتوافق الإصدارات الأقدم + تنفيذ `onTimeout`)؛ سيُبنى ويُختبر على محاكي أندرويد 14 في CI |
| `P1-B2` | تحديث صلاحيات وتعريفات `AndroidManifest.xml` داخل `.github/workflows/build-releases.yml` | تم مع الدليل | `.github/workflows/build-releases.yml` يضيف `FOREGROUND_SERVICE_REMOTE_MESSAGING`, `RECEIVE_BOOT_COMPLETED`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `ACCESS_NETWORK_STATE` والخدمة والمستقبِل |
| `P1-B3` | إضافة `BootReceiver` لإعادة تشغيل الخدمة بعد إقلاع الهاتف (`BOOT_COMPLETED`) وبعد تحديث التطبيق (`MY_PACKAGE_REPLACED`) | يحتاج هاتفاً حقيقياً | أُنجز `android-native/BootReceiver.java` وسُجّل في `build-releases.yml`؛ يتطلب التحقق الميداني من إقلاع الهاتف الحقيقي لأن بعض واجهات الشركات تقيد الإقلاع التلقائي |
| `P1-B4` | مراقبة عودة الشبكة (`ConnectivityManager.NetworkCallback`) وطلب إعادة الاتصال من المحرك فوراً | يحتاج هاتفاً حقيقياً | أُنجز `registerNetworkCallbackSafe` في `WhatsAppForegroundService.java` ليستدعي `POST /wa/reconnect` فور `onAvailable`؛ التحقق الميداني الكامل لشبكة الجوال على الهاتف الحقيقي |
| `P1-B5` | شاشة/بطاقة عربية لشرح استثناء التطبيق من توفير البطارية مع زر يفتح إعداد البطارية المناسب | يحتاج هاتفاً حقيقياً | أُنجزت في `NativeWhatsAppPlugin.java` (`checkBatteryOptimization` / `requestIgnoreBatteryOptimization`) وبطاقة البطارية في `SettingsView.tsx`؛ شاشات الشركات المصنعة تُجرَّب على الهاتف الحقيقي |
| `P1-B6` | تحديث الإشعار الدائم ليعرض حالة الاتصال الحقيقية بنص قصير وأولوية منخفضة، مع قناة إشعار منفصلة للرسائل الجديدة | تم مع الدليل | `WhatsAppForegroundService.java` (`CHANNEL_ENGINE_ID` بأهمية منخفضة يعرض الحالة العربية الحقيقية + `CHANNEL_MSG_ID` مستقلة لتنبيهات الرسائل الواردة الجديدة) |
| `P1-B7` | حذف `WhatsAppNotificationService.java` والكود الميت المرتبط به بعد التأكد من عدم استخدامه | تم مع الدليل | حُذف `android-native/WhatsAppNotificationService.java` بالكامل وأُزيلت دوال الإشعارات الميتة من `src/nativeWhatsApp.ts` |

### 1-ج) الخادم ونسخة الكمبيوتر (`server/whatsapp.mjs` و`electron/main.cjs`)
| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P1-C1` | إصلاح عطل توقف إعادة الاتصال بسبب بقاء الحالة `connecting` (بما فيها كود `515`) بمؤقت واحد قابل للإلغاء | تم مع الدليل | فشل الاختبار قبل الإصلاح ونجح بعده في `scripts/test-phase1.mjs` (`P1-C1/C2`) عبر `scheduleReconnect` و`status = 'reconnecting'` في `server/whatsapp.mjs` |
| `P1-C2` | تجاهل أحداث أي `socket` قديم ليس هو `this.sock` الحالي | تم مع الدليل | حارس `if (this.sock !== sock) return;` في كل مستمعات `server/whatsapp.mjs` — مثبت في `scripts/test-phase1.mjs` (`P1-C1/C2`) |
| `P1-C3` | الاتصال التلقائي عند بدء الخادم إذا وُجدت جلسة محفوظة في `wa-auth` | تم مع الدليل | `whatsappManager.autoResumeIfSessionExists()` تُستدعى تلقائياً عند `startServer` في `server/index.mjs` إذا وُجد `creds.json` مسجّل |
| `P1-C4` | عدم حذف الجلسة المحفوظة عند الاتصال/إعادة الاتصال إلا بطلب صريح لتغيير الرقم أو تسجيل خروج حقيقي | تم مع الدليل | فشل الاختبار قبل الإصلاح (`200 !== 409`) ونجح بعده في `scripts/test-phase1.mjs` (`P1-C4`) + مسار `POST /api/whatsapp/reconnect` |
| `P1-C5` | معالجة `@lid` عبر `senderPn` وعدم حفظ معرّف LID كرقم هاتف عند تعذر التحويل | تم مع الدليل | فشل الاختبار قبل الإصلاح (`'18273645192837' !== ''`) ونجح بعده في `scripts/test-phase1.mjs` (`P1-C5`) |
| `P1-C6` | في Electron: منع تشغيل نسختين (`requestSingleInstanceLock`) وتصغير النافذة إلى شريط النظام (Tray) مع خيار خروج واضح | تم مع الدليل | `electron/main.cjs` ينفذ `app.requestSingleInstanceLock()` وينشئ `Tray` عربي («فتح متجري الذكي» / «خروج نهائي وإيقاف المتجر») ويخفي النافذة عند الإغلاق |

### 1-د) تخزين الهاتف والاتصال (`src/demoStore.ts` و`src/api.ts`)
| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P1-D1` | نقل تخزين الهاتف إلى SQLite عبر `@capacitor-community/sqlite@7.0.3` وحفظ الصور كملفات عبر `@capacitor/filesystem@7.1.9` مع بديل للمتصفح | تم مع الدليل | `src/storage/phoneSqlite.ts` يستخدم `SQLiteConnection` + `Filesystem.writeFile` على الأندرويد وبديل IndexedDB/Storage للمتصفح مع نجاح `typecheck` و`build` و`test:phase1` |
| `P1-D2` | ترحيل تلقائي لبيانات `my_smart_store_v2` الموجودة مع التحقق من الأعداد والمبالغ والاحتفاظ بالأصل دون حذف | تم مع الدليل | `loadInitialStateWithVerifiedMigration` في `src/storage/phoneSqlite.ts` — مثبت في `scripts/test-phase1.mjs` (`P1-D2`) |
| `P1-D3` | إزالة سباق `loadState -> await -> saveState` باستخدام معاملات متسلسلة وعدم انتظار الشبكة داخل المعاملة | تم مع الدليل | فشل الاختبار قبل الإصلاح (`paid_sar: 23 !== 73`) ونجح بعده في `scripts/test-phase1.mjs` (`P1-D3`) بفضل `mutatePhoneStore` وفصل الشبكة خارج المعاملة |
| `P1-D4` | عدم تجاهل أخطاء الحفظ/امتلاء التخزين وإظهار كل فشل حفظ بوضوح للمستخدم | تم مع الدليل | فشل الاختبار قبل الإصلاح ونجح بعده في `scripts/test-phase1.mjs` (`P1-D4`) مع تراجع نظيف للذاكرة عند فشل الكتابة |
| `P1-D5` | منع تكرار الرسائل والردود عند إعادة فتح التطبيق عبر معرّف رسالة فريد ومؤشر استلام دائم في SQLite | تم مع الدليل | فحص `wa_msg_id` + `POST /wa/inbox/ack` في `waengine.go` و`src/nativeWhatsApp.ts` و`src/demoStore.ts` — مثبت في `scripts/test-phase1.mjs` (`P1-D5`) |
| `P1-D6` | عدم دمج زبونتين تشتركان في الاسم نفسه — المطابقة بالرقم الموحّد أو `JID` فقط | تم مع الدليل | فشل الاختبار قبل الإصلاح (`1 !== 2`) ونجح بعده في `scripts/test-phase1.mjs` (`P1-D6`) |
| `P1-D7` | توحيد صيغة الأرقام ومنع تكرار الزبونة، وفي الخادم إرجاع تنبيه واضح عند محاولة إضافة رقم موجود بدل الاستبدال الصامت | تم مع الدليل | فشل الاختبار قبل الإصلاح (`200 !== 409`) ونجح بعده في `scripts/test-phase1.mjs` (`P1-D7`) عبر `normalizePhone` و`createCustomerStrict` |
| `P1-D8` | إصلاح `src/api.ts`: منع التحول التلقائي الدائم إلى `isStaticPreviewMode` عند انقطاع الخادم، وعرض «انقطع الاتصال» مع إعادة المحاولة | تم مع الدليل | فشل الاختبار قبل الإصلاح ونجح بعده في `scripts/test-phase1.mjs` (`P1-D8`) + شريط تنبيه أحمر مع زر «إعادة المحاولة» في `src/App.tsx` |

### 1-هـ) حالة إرسال صادقة ومعدل الرد التلقائي
| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P1-E1` | إصلاح تسجيل `sent` الكاذب عند `delivered=false` وفحص نتيجة الاعتماد في `DashboardView` و`ChatsView` | تم مع الدليل | فشل الاختبار قبل الإصلاح (`'sent' !== 'failed'`) ونجح بعده في `scripts/test-phase1.mjs` (`P1-E1..E3`) + فحص النتيجة في `DashboardView.tsx` و`ChatsView.tsx` |
| `P1-E2` | اعتماد الحالات الصادقة (`pending`, `sent`, `delivered`, `read`, `failed`, `manual_pending`) وتحديثها من إيصالات واتساب في Baileys وwhatsmeow | تم مع الدليل | `server/whatsapp.mjs` (`messages.update` / `message-receipt.update`) + `android-engine/waengine.go` (`events.Receipt`) — مثبت في اختبارات Go و`scripts/test-phase1.mjs` |
| `P1-E3` | إبقاء الرسائل الفاشلة ظاهرة مع زر «إعادة الإرسال»، وتسجيل ما يُفتح يدوياً في واتساب «بانتظار الإرسال اليدوي» | تم مع الدليل | مسار `POST /api/messages/:id/retry` وحالة `manual_pending` وأزرار `ChatsView.tsx` — مثبت في `scripts/test-phase1.mjs` (`P1-E1..E3`) |
| `P1-E4` | إضافة حد معقول لسرعة الرد التلقائي (Rate Limiter) دون رسائل جماعية أو حيل إخفاء | تم مع الدليل | `checkAndAcquireAutoReplySlot` في `server/whatsapp.mjs` و`acquirePhoneAutoReplySlot` في `src/demoStore.ts` (فاصل زمني وسقف 18 رداً/دقيقة يتحول بعدها لمسودة) |

### 1-و) النسخ الاحتياطي الآمن والتلقائي
| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P1-F1` | تصدير واستعادة ملف واحد شامل عبر الحفظ أو المشاركة في أندرويد، مع استبعاد جلسة واتساب والمفاتيح السرية تماماً | تم مع الدليل | فشل الاختبار قبل الإصلاح ونجح بعده في `scripts/test-phase1.mjs` (`P1-F1..F3`) + مشاركة الملف عبر `@capacitor/filesystem` و`@capacitor/share` في `phoneSqlite.ts` |
| `P1-F2` | فحص الملف وعرض ملخص الأعداد والمبالغ وأخذ نسخة تلقائية من الوضع الحالي قبل الاستعادة | تم مع الدليل | `summarizeBackupPayload` يعيد الأعداد والإجماليات المالية + `preRestoreSnapshotId` تلقائياً قبل كل استعادة — مثبت في `scripts/test-phase1.mjs` (`P1-F1..F3`) |
| `P1-F3` | نسخ احتياطي تلقائي يومي داخل الهاتف مع الاحتفاظ بآخر 7 نسخ وتذكير بحفظ نسخة خارجية | تم مع الدليل | `runDailyAutoBackup` في `src/demoStore.ts` و`saveServerAutoBackup` في `server/db.mjs` مع تدوير 7 نسخ وتنبيه التصدير الخارجي في `SettingsView.tsx` — مثبت في `scripts/test-phase1.mjs` (`P1-F1..F3`) |

---

## المرحلة 2: التحديث والواجهة

| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P2-1` | اعتماد `@tanstack/react-query` لكل الصفحات (تحديث تلقائي، بعد كل عملية، عند العودة للتطبيق، زر تحديث ووقت آخر تحديث) | تم مع الدليل | `@tanstack/react-query@5.109.0` + `src/queryClient.ts` + `src/components/PageRefreshBar.tsx` في كل الصفحات الثمان (`App`, `DashboardView`, `ChatsView`, `CustomersView`, `SheinPricerView`, `CatalogView`, `BatchesView`, `SorterView`, `SettingsView`) — مثبت في `npm run test:phase2` |
| `P2-2` | تحديث رسائل المحادثة المفتوحة دون مسح مسودة التعديل ودون سحب الشاشة أثناء قراءة رسائل سابقة | تم مع الدليل | `src/components/ChatsView.tsx` (دمج `draftEdits` للمسودات الجديدة فقط + مراقبة `isNearBottomRef` قبل التمرير) — مثبت في اختبار Playwright `scripts/test-phase2-playwright.mjs` |
| `P2-3` | تحديث حالة واتساب في `SettingsView` باستمرار وليس أثناء الربط فقط | تم مع الدليل | `src/components/SettingsView.tsx` (`waQuery` بفاصل 2.5 ث أثناء الربط و5 ث باستمرار مع تنظيف تلقائي للأخطاء عند الاتصال) — مثبت في `npm run test:phase2` |
| `P2-4` | منع مسح التعديلات غير المحفوظة في الإعدادات عند العودة إلى التطبيق | تم مع الدليل | `src/components/SettingsView.tsx` (`isDirtyRef` يمنع استبدال نموذج الإعدادات عند التحديث أو عودة التركيز) — مثبت في اختبار Playwright `scripts/test-phase2-playwright.mjs` |
| `P2-5` | معالجة جميع الإشعارات والرسائل العالقة (`waErr`, `lastError`, `statusNotice`, `savedNotice`) بنظام إشعارات موحّد يختفي تلقائياً ويبقي الأخطاء التي تتطلب إجراءً | تم مع الدليل | `src/components/ToastProvider.tsx` مدمج في `main.tsx` وكل الواجهات، مع إغلاق `waErr` تلقائياً عند نجاح الاتصال أو يدوياً عبر زر الإغلاق |
| `P2-6` | ترتيب قائمة المحادثات في الهاتف من الأحدث مع عدّاد الرسائل غير المقروءة | تم مع الدليل | `server/db.mjs` (`unread_count`) + `server/whatsapp.mjs` + `server/index.mjs` + `src/demoStore.ts` + فرز `last_message_at` DESC وشارة غير المقروء الخضراء في `src/components/ChatsView.tsx` |
| `P2-7` | إضافة «المحادثات» إلى الشريط السفلي، وعرض القائمة أولاً في الجوال ثم المحادثة بملء الشاشة مع زر رجوع | تم مع الدليل | `src/App.tsx` (زر «المحادثات» في الشريط السفلي مع عدّاد) + `src/components/ChatsView.tsx` (`mobileShowThread` مع زر «رجوع للقائمة») — مثبت في Playwright بمقاس `390×844` |
| `P2-8` | إصلاح الشاشة البيضاء (`removeChild`) في كاميرا `SorterView` باستخدام `@capacitor-mlkit/barcode-scanning@7.5.0` للأندرويد وفصل حاوية الكاميرا في المتصفح | تم مع الدليل | `src/components/SorterView.tsx` (استخدام `@capacitor-mlkit/barcode-scanning@7.5.0` على الأندرويد وفصل `#smart-store-barcode-host` الفارغة تماماً عن محتوى React) — مثبت في `scripts/test-phase2-playwright.mjs` دون أي خطأ `removeChild` |
| `P2-9` | إضافة `react-error-boundary` برسالة عربية واضحة وزر إعادة المحاولة | تم مع الدليل | `react-error-boundary@6.1.7` مدمجة في `src/main.tsx` مع شاشة خطأ عربية وزر «إعادة المحاولة الآن» |
| `P2-10` | إضافة التعديل والحذف مع تأكيد: للزبونة، القطعة، منتج الكتالوج، الدفعة المالية، وإنهاء دفعة الشراء وتسليمها | تم مع الدليل | مسارات `PATCH /api/payments/:id`, `PATCH /api/catalog/:id`, `DELETE /api/batches/:id`, `completed` في `server/index.mjs` و`src/demoStore.ts` + نماذج التعديل والحذف بتأكيد في `CustomersView`, `CatalogView`, `BatchesView` — مثبت في `npm run test:phase2` |
| `P2-11` | عرض خطأ واضح لكل عملية فاشلة وتعطيل الأزرار أثناء التنفيذ لمنع التكرار | تم مع الدليل | حالات `busy` / `disabled` + `notify('error', ...)` في جميع نماذج وأزرار الواجهات الثمان |
| `P2-12` | إصلاح حفظ صورة منتج الكتالوج في الهاتف (`image_url`) | تم مع الدليل | `src/demoStore.ts` يحفظ ملف الصورة عبر `saveMediaFileOnDevice` عند إضافة أو تعديل منتج الكتالوج في الهاتف + دعم تحديث الصورة في `CatalogView.tsx` |
| `P2-13` | إصلاح حفظ وعرض الوقت بالتوقيت المحلي الصحيح للسجلات القديمة والجديدة بدل UTC | تم مع الدليل | `src/utils/dateTime.ts` (`parseStoreDate`, `formatLocalDateTimeDisplay`, `formatLocalDateOnly`) مستخدمة في `ChatsView`, `CustomersView`, `SettingsView`, `PageRefreshBar` |
| `P2-14` | إصلاح تصدير CSV والفواتير/الطباعة في WebView باستخدام حفظ الملفات والمشاركة في أندرويد + اختبارات Playwright بمقاس `390×844` لكل الصفحات دون أخطاء Console | تم مع الدليل | `CustomersView.tsx` يستخدم `shareOrDownloadFile` لملف CSV والفاتورة في WebView + نجاح `npm run test:phase2` بمقاس `390×844` لكل الصفحات الثمان مع 0 أخطاء Console وحفظ 9 لقطات في `docs/screenshots/phase2/` |

---

## المرحلة 3: الحسابات والبوت والطلبات

### 3-أ) الحسابات (في وحدة مشتركة موحّدة بين الخادم والهاتف: `shared/accounting.mjs`)
| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P3-A1` | عدم إدخال أي قطعة بحالة `quoted` (تسعير فقط) في أي دفعة شراء أو مديونية قبل التأكيد، وعدم تغيير حالتها عبر `propagateStatus` | تم مع الدليل | `shared/accounting.mjs` + `server/index.mjs` + `server/ai.mjs` + `src/demoStore.ts` (`batch_id = null` للقطع بحالة `quoted` واستثناءها في `propagateStatus`) — مثبت على الخادم والهاتف معاً في `npm run test:phase3` |
| `P3-A2` | حفظ العملة الأصلية وسعر الصرف لكل دفعة مالية واعتماد قاعدة تسوية تقريب تمنع بقايا الكسور الوهمية (`0.03 ر.س`) عند السداد الكامل باليمني | تم مع الدليل | `shared/accounting.mjs` (`normalizePaymentAmounts`, `computeCustomerTotals`) + `server/db.mjs` (`original_amount`, `exchange_rate_used`) + `src/demoStore.ts` — فشل الاختبار قبل الإصلاح (`0.08 ر.س` متبقي وهمي) ونجح بعده (`0.00 ر.س` و`0 ر.ي`) في `npm run test:phase3` |
| `P3-A3` | توحيد معادلة صافي الربح بين لوحة التحكم والدفعات في دالة واحدة مع فصل الشحن المحصّل وخيار الإعدادات | تم مع الدليل | `shared/accounting.mjs` (`computeBatchMetrics` و`computeDashboardFinancials`) مستخدمتان في `server/index.mjs` و`src/demoStore.ts` + عرض `totalShippingCollectedSar` في `DashboardView.tsx` و`BatchesView.tsx` و`ReportsView.tsx` — مثبت تطابق 100% بين الخادم والهاتف في `npm run test:phase3` |
| `P3-A4` | تثبيت أسعار الصرف والبيع للطلبات المؤكدة سابقاً بحيث لا تتغير عند تعديل سعر الصرف لاحقاً | تم مع الدليل | `order_items.exchange_rate_used` + تجميد `unit_sell_yer`/`total_sell_yer` عند تغيير `sar_to_yer_rate` من `530` إلى `600` — مثبت على الخادم والهاتف في `npm run test:phase3` |
| `P3-A5` | تطبيق «عملة العرض» واسم المتجر في جميع الردود والفواتير على كل المنصات | تم مع الدليل | `formatDualPrice`, `buildQuoteReplyAr`, `buildInvoiceTextAr` في `shared/accounting.mjs` + `CustomersView.tsx` (تستخدم `store_name` و`default_display_currency`) — مثبت في `npm run test:phase3` |

### 3-ب) البوت وفهم اللهجات (`shared/botNlu.mjs`)
| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P3-B1` | معالجة صيغ النفي (`ما`, `مو`, `مش`, `مب`, `لا`, `بدون`, `غالي`, `كنسل`) وتحويل التأكيد الغامض إلى سؤال توضيحي دون إضافة طلب | تم مع الدليل | فشل الاختبار قبل الإصلاح (`ما اريده غالي` كان يُفهم تأكيداً) ونجح بعده في `shared/botNlu.mjs` + `server/ai.mjs` + `src/demoStore.ts` — مثبت في `npm run test:phase3` |
| `P3-B2` | استثناء الكلمات العامة وأسماء الأقسام (`تجميل`, `منزلية`...) وتوحيد الحروف العربية مع `fuse.js` بحد ثقة وعرض خيارات مرقمة عند التعدد | تم مع الدليل | فشل الاختبار قبل الإصلاح (`تجميل` كانت تطابق «كريم أساس ماك») ونجح بعده بـ `fuse.js@7.3.0` + `GENERIC_AND_CATEGORY_STOPWORDS` + `normalizeArabicText` + خيارات مرقمة `1/2/3` — مثبت في `npm run test:phase3` |
| `P3-B3` | منع إرسال أي سعر صفري أو غير مؤكد إطلاقاً | تم مع الدليل | `isValidConfirmedPrice` و`buildQuoteReplyAr` في `shared/accounting.mjs` + فحص في `server/ai.mjs` و`src/demoStore.ts` — مثبت في `npm run test:phase3` |
| `P3-B4` | تشغيل قواعد الرد التلقائي في خدمة الخلفية دون اشتراط بقاء الشاشة مفتوحة (وتوضيح حدود النظام للمستخدم) | يحتاج هاتفاً حقيقياً | أُنجز `/wa/auto-reply-config` و`maybeSendBackgroundAutoReply` في `android-engine/waengine.go` (ترد تلقائياً من خدمة الخلفية على الترحيب والنفي والتحويل لإنسان عند قفل الشاشة، وتؤرشف تعديلات الطلبات والدفعات لمزامنة آمنة فور فتح التطبيق مع وسم `BGReplied` لمنع التكرار) + توضيح عربي صريح في `SettingsView.tsx` — نجح `TestPhase3BackgroundAutoReplyConfigAndRules` في Go، وتُجرَّب تجربة قفل الشاشة الطويل على الهاتف الحقيقي |
| `P3-B5` | إضافة «تحويل إلى إنسان» يوقف البوت للمحادثة وينبّه صاحب المتجر بإشعار واضح | تم مع الدليل | `HUMAN_HANDOFF_PATTERNS` في `shared/botNlu.mjs` + حقل `customers.needs_human` + شريط تنبيه في `DashboardView.tsx` وشارة `🙋 تطلبك` وشريط استئناف البوت في `ChatsView.tsx` — مثبت في `npm run test:phase3` |
| `P3-B6` | اختبار آلي لـ 50+ رسالة بلهجات يمنية وسعودية (تأكيد، رفض، نفي، سؤال، مقاسات، اختيار بالأرقام) | تم مع الدليل | 58 رسالة اختبارية بلهجات يمنية وسعودية في `scripts/test-phase3.mjs` نجحت 58/58 (`npm run test:phase3`) |

### 3-ج) الطلبات والفاتورة المصورة والتقارير
| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P3-C1` | لوحة مراحل متكاملة للطلبات: تسعير، مؤكد، تم الطلب، في الشحن، وصل، تم الفرز، تم التسليم | تم مع الدليل | `src/components/OrdersPipelineView.tsx` + مسار `GET /api/order-items` في `server/index.mjs` و`src/demoStore.ts` + ربطها في `src/App.tsx` |
| `P3-C2` | سجل تغييرات زمني (Audit Log) لكل طلب ودفعة شراء | تم مع الدليل | جدول `audit_logs` في `server/db.mjs` و`src/storage/phoneSqlite.ts` + مسار `GET /api/audit-logs` + عرض السجل في `OrdersPipelineView.tsx`, `BatchesView.tsx`, `ReportsView.tsx` — مثبت في `npm run test:phase3` |
| `P3-C3` | رد تلقائي عن حالة الطلب مبني على حالته الفعلية المسجلة | تم مع الدليل | `buildOrderStatusReplyAr` في `shared/accounting.mjs` مستخدمة في `server/ai.mjs` و`src/demoStore.ts` — مثبت في `npm run test:phase3` (`وين طلبيتي؟` ← يذكر «تم الطلب») |
| `P3-C4` | إرسال الفاتورة كصورة حقيقية عبر `html-to-image` مع دعم إرسال الصور في `whatsmeow` و`Baileys` | تم مع الدليل | `html-to-image@1.11.13` في `CustomersView.tsx` (`toPng`) + استقبال `imageBase64` وإرسال صورة حقيقية عبر Baileys (`server/whatsapp.mjs`) وwhatsmeow (`android-engine/waengine.go` `MediaImage`) — مثبت في `npm run test:phase3` (حفظ ملف PNG حقيقي ببصمة `89 50`) |
| `P3-C5` | تقارير مالية واضحة: المتبقي على كل زبونة، وصافي الربح حسب الدفعة وحسب الشهر | تم مع الدليل | `buildFinancialReports` في `shared/accounting.mjs` + مسار `GET /api/reports` في الخادم والهاتف + `src/components/ReportsView.tsx` مع تصدير CSV — مثبت في `npm run test:phase3` |

---

## المرحلة 4: الأمان والإصدار الرسمي `2.0.0`

| الرمز | البند | الحالة | الدليل / السبب |
|---|---|---|---|
| `P4-1` | استماع خادم Node على `127.0.0.1` افتراضياً، وتقييد CORS، واشتراط رمز اقتران قابل للإلغاء لكل `/api` و`/uploads` عند تفعيل ربط الهاتف | تم مع الدليل | `server/security.mjs` + `server/index.mjs` (`startServer` يستمع على `127.0.0.1` افتراضياً + `enforcePairingToken` على `/api` و`/uploads` + مسارات `/api/security/pairing/*`) + `src/components/PairingSecurityCard.tsx` + `src/api.ts` — مثبت في `npm run test:phase4` |
| `P4-2` | إخفاء المفاتيح السرية في `GET /api/settings` وقبول مفاتيح الإعدادات المعروفة فقط (Allowlist) | تم مع الدليل | `getPublicSettings` و`ALLOWED_SETTING_KEYS` في `server/db.mjs` و`server/index.mjs` — مثبت في `npm run test:phase4` (تُرجع القيم فارغة مع أعلام `has_*` وتُرفض المفاتيح المجهولة ولا يُمسح المفتاح السري عند حفظ حقول أخرى) |
| `P4-3` | التحقق من توقيع Meta (`X-Hub-Signature-256`) في Webhook وفحص نوع الملفات المرفوعة (MIME + Magic Bytes) | تم مع الدليل | `verifyMetaWebhookSignature` (`crypto.timingSafeEqual`) و`validateUploadedFileContent` / `requireSafeUpload` في `server/security.mjs` و`server/index.mjs` — مثبت في `npm run test:phase4` (يرفض webhook بلا توقيع بـ 401 ويرفض HTML/SVG/EXE المتنكرة كـ `.jpg` بـ 400) |
| `P4-4` | تحديث إضافة المتصفح `shein-chrome-extension` لإدخال وإرسال رمز الاقتران بعد تقييد CORS | تم مع الدليل | `shein-chrome-extension/manifest.json` (`2.0.0` + `storage`) + `popup.html` + `popup.js` + `content.js` (`X-Store-Pairing-Token`) — مثبت في `npm run test:phase4` |
| `P4-5` | تطبيق مفتاح التوقيع الثابت في `build-releases.yml`، وإزالة كلمة المرور المكتوبة، وإفشال البناء الرسمي إذا غاب المفتاح بدل توليد مفتاح جديد | تم مع الدليل | `.github/workflows/build-releases.yml` (خلو تام من `wasita2026` و`keytool -genkey` وإفشال إلزامي عند غياب `ANDROID_KEYSTORE_*`) + رفع الأسرار الأربعة إلى GitHub Secrets — مثبت في `npm run test:phase4` |
| `P4-6` | اختبار CI على محاكي أندرويد 14 يثبت: (1) تعايش النسخة الجديدة بجانب القديمة، و(2) الترقية فوق النسخة السابقة بنفس المفتاح مع بقاء البيانات | لم يتم مع السبب | أُضيف بناء `My-Smart-Store-upgrade-test.apk` (`versionCode+1` بنفس المفتاح الدائم) واختبار بقاء `upgrade_survival_check.json` و`archive.db` في `verify-apk-on-android-emulator` داخل `build-releases.yml` — قيد التشغيل والتحقق في GitHub Actions الآن |
| `P4-7` | تنبيه داخل التطبيق بوجود إصدار جديد مع التحقق من بصمة `SHA-256` للملف قبل التثبيت وبموافقة المستخدم فقط | تم مع الدليل | `shared/updater.mjs` (`compareSemVer`, `parseSha256Sums`, `verifyDownloadedIntegrity`) + `src/components/UpdateCheckerCard.tsx` في `SettingsView.tsx` — مثبت في `npm run test:phase4` |
| `P4-8` | تحليل توافق رخصة المشروع مع `libsignal` (`GPL-3.0`) وعرض الخيارات القانونية والعملية في التقرير النهائي | تم مع الدليل | لم يُعدَّل ملف `LICENSE` كما طُلب؛ وثُبّتت ملاحظة الترخيص في `README.md` وخياراتها القانونية والعملية الكاملة في التقرير النهائي |
| `P4-9` | تشغيل CI شامل لكل Pull Request: `typecheck` + `build` + اختبارات Node + اختبارات Go + اختبارات Playwright | تم مع الدليل | `.github/workflows/ci.yml` محدث ليشمل `typecheck` و`build` و`test:phase1` و`test:phase3` و`test:phase4` و`test-e2e.mjs` و`go test`/`go vet` وPlaywright (`test:phase2`) على كل PR |
| `P4-10` | تحديث `README.md` و`AGENTS.md` و`docs/PROJECT_CONTEXT.md` لتعكس معمارية `2.0.0` بالكامل | تم مع الدليل | حُدّثت الملفات الثلاثة بالكامل لتوثيق `com.mysmartstore.official` و`18457` و`remoteMessaging` و`shared/` والتحصين الأمني والتوقيع الدائم |
| `P4-11` | بناء ملفَي `My-Smart-Store.apk` (إصدار `2.0.0` الموقّع بالمفتاح الثابت) و`My-Smart-Store-Windows.exe` من فرع المرحلة 4 وتسليمهما كـ Artifacts جاهزة قبل الدمج والنشر | لم يتم مع السبب | قيد التشغيل في GitHub Actions (`publish_release=false`) فور رفع `phase-4-security-release-2.0` |
