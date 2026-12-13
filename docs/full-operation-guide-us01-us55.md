# دليل تشغيل وتجربة DevSync من US01 إلى US72

هذا الدليل يجمع تشغيل المشروع وتجربة اليوزر ستوري حتى **US72**، بداية من إنشاء الحساب وحتى الشات والإشعارات والإدارة. تفاصيل الدفعة الجديدة ومتطلبات Firebase والتخزين الخاص في [دليل US56–US65](notifications-administration-us56-us65.md). المطابقة والتوثيق المهني وإدارة التحقق بخطوتين مشروحة في [دليل US66–US72](matching-verification-security-us66-us72.md). اتبع ترتيب التجربة المقترح أولًا؛ بعض العمليات تغيّر ما يمكن تجربته بعد ذلك.

ملفات `docs` السابقة موجودة كما هي للتفاصيل الخاصة بكل دفعة. عند وجود عبارة قديمة مثل «الشات لاحقًا» أو عدد APIs أقدم داخل دليل دفعة سابقة، استخدم هذا الدليل ودليل US46–US55 لمعرفة الوضع الحالي.

الأرقام الحالية: **183 عملية HTTP موثقة**، بالإضافة إلى **3 مسارات لصفحة إعادة تعيين كلمة المرور وملفاتها**. العدد يشمل صفحة تأكيد إلغاء إيميلات الإشعارات، التي ترجع HTML. كولكشن Postman واحدة، بداخلها **فولدر واحد و233 طلبًا**؛ العدد أكبر من عدد العمليات بسبب أمثلة JSON ورفع الملفات وسيناريوهات الحسابات المختلفة.

## المحتويات

- [1. أماكن الملفات والعناوين](#locations)
- [2. تجهيز البيئة والإعدادات](#setup)
- [3. تشغيل قاعدة البيانات والباك والواجهة](#start)
- [4. تجهيز Postman وحسابات التجربة](#postman)
- [5. الحسابات وتسجيل الدخول US01–US09](#identity)
- [6. بروفايلات المطور والعميل US10–US16](#profiles)
- [7. الفرق والعضويات US17–US26](#teams)
- [8. المشاريع وملفاتها US27–US34](#projects)
- [9. البحث والحفظ والتنبيهات US35–US39](#discovery)
- [10. التقديمات US40–US46](#applications)
- [11. الدعوات المباشرة US47–US48](#direct-invitations)
- [12. الشات والملفات والقراءة والبحث US49–US54](#messaging)
- [13. مركز الإشعارات US55](#notifications)
- [14. سيناريو تجربة كامل بالترتيب](#walkthrough)
- [15. الحدود المهمة](#limits)
- [16. حل الأخطاء الشائعة](#troubleshooting)
- [17. التحقق والإيقاف والتشغيل للإنتاج](#verification)
- [18. روابط الأدلة التفصيلية](#references)
- [19. فهرس كل مسارات HTTP](#api-index)
- [20. الإشعارات والإدارة US56–US65](#notifications-administration)
- [21. المطابقة والتوثيق والتحقق بخطوتين US66–US72](#matching-security)

<a id="locations"></a>

## 1. أماكن الملفات والعناوين

| العنصر                     | المكان أو العنوان                         |
| -------------------------- | ----------------------------------------- |
| مشروع الباك                | `E:\DEVSYNC\dev-sync`                     |
| متغيرات التشغيل            | `.env` في جذر الباك                       |
| نموذج إعدادات بدون أسرار   | `.env.example`                            |
| Swagger                    | `http://localhost:5000/api/docs`          |
| OpenAPI JSON               | `http://localhost:5000/api/docs-json`     |
| فحص استجابة السيرفر        | `GET http://localhost:5000/`              |
| كولكشن Postman             | `postman/DevSync.postman_collection.json` |
| الواجهة التجريبية المستقلة | `E:\DEVSYNC\FE`                           |
| عنوان واجهة التجربة        | `http://127.0.0.1:5500`                   |
| Socket.IO namespace        | `/realtime` على نفس عنوان الباك           |
| مسار اتصال Socket.IO       | `/socket.io`                              |

`5000` هنا هو عنوان التجربة المعتاد. القيمة الفعلية يحددها `PORT`؛ النموذج `.env.example` يستخدم `3000`. لو غيّرت البورت، حدّث `base_url` في Postman وعنوان الباك في الواجهة، واجعل `APP_URL` يشير إلى العنوان الصحيح.

واجهة التجربة المعتمدة موجودة **خارج مستودع الباك** في `E:\DEVSYNC\FE`. مجلد `.tmp/FE` داخل الباك نسخة تجهيز مؤقتة ومهملة من Git؛ استخدم المجلد الخارجي عند التشغيل. الواجهة مكتوبة بـHTML/CSS/JavaScript، وتختبر الشات وبعض إجراءات التقديمات والدعوات والإشعارات؛ باقي شاشات التطبيق تُجرَّب من APIs عبر Postman أو Swagger.

<a id="setup"></a>

## 2. تجهيز البيئة والإعدادات

### 2.1 المتطلبات

- Node.js وnpm بإصدار يدعم متطلبات الحزم الموجودة في المشروع.
- MongoDB يدعم **Replica Set / Transactions** لتشغيل التقديمات والدعوات والشات والبحث المحفوظ.
- Postman أو متصفح لاستخدام Swagger.
- Gmail مع App Password صالح لإرسال الرسائل الفعلية.
- إعدادات S3 لرفع الصور والملفات.
- Docker وخدمة ClamAV عند تجربة مرفقات المشاريع والشات.

من داخل الباك:

```powershell
cd E:\DEVSYNC\dev-sync
node -v
npm -v
npm ci
```

شغّل تثبيت الحزم عند إعداد نسخة جديدة أو بعد تغيير `package-lock.json`؛ لا تحتاج تكراره مع كل تشغيل.

### 2.2 التعامل مع ملف .env

احتفظ بالملف الحالي وبأسماء متغيراته. في بيئة جديدة فقط، انسخ `.env.example` إلى `.env` ثم ضع إعداداتك. الأمثلة في هذا الدليل لا تحتوي على بيانات دخول حقيقية.

| المتغير                                           | استخدامه                                                                |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `PORT`                                            | بورت HTTP والـSocket.IO في الباك                                        |
| `DB_URI`                                          | اتصال MongoDB؛ يجب أن يصل إلى قاعدة تدعم Transactions للوظائف الجديدة   |
| `SALT_ROUND`                                      | تكلفة تشفير كلمات المرور، ضمن الحدود المقبولة في إعدادات المشروع        |
| `EMAIL`                                           | بريد Gmail المرسل                                                       |
| `PASSWORD`                                        | App Password الخاص بهذا البريد                                          |
| `APP_URL`                                         | عنوان الباك الذي يُستخدم في رابط تفعيل البريد وصفحة استعادة كلمة المرور |
| `FRONTEND_URL`                                    | عنوان واجهة التطبيق، ويُستخدم في روابط الدعوات والإشعارات               |
| `SIGNATURE_USER_TOKEN`                            | سر توقيع توكن دخول المستخدم                                             |
| `REFRESH_SIGNATURE_USER_TOKEN`                    | سر توقيع refresh token للمستخدم                                         |
| `SIGNATURE_ADMIN_TOKEN`                           | سر توكن الإدارة الموجود في المشروع                                      |
| `REFRESH_SIGNATURE_ADMIN_TOKEN`                   | سر refresh token للإدارة                                                |
| `BEARER_USER`, `BEARER_ADMIN`                     | إعدادات صيغة Authorization الموجودة؛ `Bearer` مدعومة                    |
| `WEB_CLIENT_ID`                                   | Google Web Client ID الذي يجب أن يصدر له Google ID token                |
| `TOTP_ENCRYPTION_KEY`                             | مفتاح التشفير الثابت عند استخدام حساب مسجل بالفعل في MFA                |
| `OBSERVE_APP_KEY`, `OBSERVE_APP_SECRET`           | ربط NestJS Observe                                                      |
| `AWS_REGION`                                      | منطقة S3                                                                |
| `AWS_ACCESS_KEY_ID`                               | مفتاح وصول الباك إلى AWS                                                |
| `AWS_SECRET_ACCESS_KEY_ID`                        | اسم متغير سر AWS المعتمد في هذا المشروع؛ احتفظ بالاسم كما هو            |
| `AWS_BUCKET`                                      | اسم الـbucket                                                           |
| `AWS_APPLICATION`                                 | بادئة ملفات التطبيق داخل S3                                             |
| `S3_BASE_URL`                                     | عنوان bucket أو CDN المستخدم في إعدادات التخزين                         |
| `CLAMAV_HOST`, `CLAMAV_PORT`, `CLAMAV_TIMEOUT_MS` | إعدادات الاتصال بفاحص الملفات                                           |
| `PROJECT_FILES_PRIVATE`                           | تأكيد تجهيز التخزين الخاص لمرفقات المشاريع؛ افتراضيًا `false`           |
| `CHAT_FILES_PRIVATE`                              | تأكيد تجهيز التخزين الخاص لمرفقات الشات؛ افتراضيًا `false`              |
| `CHAT_STORAGE_LIMIT_BYTES`                        | مساحة ملفات المحادثة؛ الافتراضي `524288000`، أي 500 MiB                 |
| `SAVED_SEARCH_ALERT_TIME`                         | موعد تنبيه البحث اليومي، الافتراضي `09:00`                              |
| `SAVED_SEARCH_ALERT_TIMEZONE`                     | المنطقة الزمنية للموعد، الافتراضي `Africa/Cairo`                        |

قد تُستخدم القيم الافتراضية حتى لو بعض المتغيرات الاختيارية غير مكتوبة داخل `.env`. تغيير الإعدادات يحتاج إعادة تشغيل الباك. لا تضع أسرار Gmail أو AWS أو التوقيع في Postman أو ملفات الواجهة.

`APP_URL` و`FRONTEND_URL` لهما وظيفتان مختلفتان. مثلًا: الباك على `http://localhost:5000`، والواجهة الأساسية على `http://localhost:4300`، وواجهة الشات التجريبية على `http://127.0.0.1:5500`. ليس مطلوبًا تغيير `FRONTEND_URL` لمجرد فتح واجهة التجربة؛ التطوير يسمح بأصول loopback على 4300 و5500. روابط البريد المرسلة إلى واجهة التطبيق لا تعني أن كل شاشاتها موجودة في واجهة التجربة.

<a id="start"></a>

## 3. تشغيل قاعدة البيانات والباك والواجهة

### 3.1 قاعدة البيانات

افتح Terminal للقاعدة:

```powershell
cd E:\DEVSYNC\dev-sync
npm run dev:db
```

هذا يشغّل Replica Set محلية للتطوير باسم `devsync-rs` على `127.0.0.1:27018`، مع بيانات دائمة داخل `.local/dev-mongo-rs`. اترك الـTerminal مفتوحًا. لو القاعدة شغالة بالفعل، لا تشغّل نسخة أخرى على نفس البورت.

في Terminal أخرى:

```powershell
cd E:\DEVSYNC\dev-sync
npm run db:check
```

المطلوب أن يظهر دعم Transactions. الأداة تفحص الاتصال المحدد في `DB_URI`؛ مجرد تشغيل Replica Set جديدة لا يغيّر اتصالك تلقائيًا.

في إعداد جديد فارغ، مثال اتصال محلي هو:

```dotenv
DB_URI=mongodb://127.0.0.1:27018/dev-sync?replicaSet=devsync-rs
```

لا تستبدل اتصال قاعدة موجودة بهذا المثال عشوائيًا؛ اسم قاعدة البيانات قد يختلف عندك. لو `db:check` ناجح والإعداد الحالي صحيح، احتفظ به.

لو عندك بيانات على MongoDB محلية Standalone وتحتاج نقلها لأول مرة إلى Replica Set التطوير، توجد أداة:

```powershell
npm run db:migrate:local
```

هذا **إجراء نقل أولي عند الحاجة**، وليس خطوة تشغيل يومية. أوقف الباك قبل استخدامه، وراجع [تفاصيل قاعدة التطوير والنقل](applications-discovery-us38-us45.md). الأداة تتحقق من النسخ وتحافظ على المصدر، ولا تستخدمها مجددًا على إعداد سبق نقله دون مراجعة حالته.

### 3.2 الباك

```powershell
cd E:\DEVSYNC\dev-sync
npm run start:dev
```

بعد نجاح التشغيل:

1. افتح `http://localhost:5000/` أو بورتك الفعلي.
2. افتح `http://localhost:5000/api/docs`.
3. تأكد أن التشغيل لم يتوقف بخطأ Runtime بعد رسالة نجاح compilation.

### 3.3 واجهة الشات المستقلة

```powershell
cd E:\DEVSYNC\FE
node server.mjs
```

افتح **http://127.0.0.1:5500**، واكتب عنوان الباك الصحيح في حقل عنوان الباك. لا تفتح `index.html` مباشرة بـ`file://`.

لو ظهر أن 5500 مستخدم بالفعل، قد يكون سيرفر الواجهة شغالًا؛ افتح العنوان بدل تشغيل نسخة ثانية. الواجهة خارج Git الخاص بالباك، ولا تحتاج `npm install` خاصًا بها.

### 3.4 فاحص الملفات والتخزين الخاص

التسجيل والرسائل النصية لا تحتاج تشغيل ClamAV. رفع مرفقات المشاريع والشات يحتاجه:

```powershell
cd E:\DEVSYNC\dev-sync
docker compose -f compose.clamav.yml up -d
docker compose -f compose.clamav.yml ps
docker compose -f compose.clamav.yml logs --tail=50 clamav
```

انتظر حتى تصبح الخدمة جاهزة وقاعدة توقيعاتها محملة. إعداد الكمبيوتر المحلي يستخدم `127.0.0.1:3310`. لو الباك داخل Docker، استخدم شبكة داخلية والإعداد المناسب كما في [دليل الملفات](projects-search-us29-us37.md).

جهّز صلاحيات S3 للمسارات الفعلية تحت `AWS_APPLICATION`:

| الملفات                 | المسار الذي يحتاج خصوصية                                       |
| ----------------------- | -------------------------------------------------------------- |
| مرفقات المشاريع         | `AWS_APPLICATION/private/projects/*`                           |
| مرفقات الشات ومعايناتها | `AWS_APPLICATION/private/chat/*`                               |
| صور العميل الخاصة       | مسار `clients/` الخاص بالتطبيق، بحسب دليل البروفايلات والتخزين |

ملفا `infra/s3-private-project-files.policy.json` و`infra/s3-private-chat-files.policy.json` **قوالب** لدمج السياسة الصحيحة بعد ملء القيم. وجود الملف داخل المشروع لا يعني تطبيقه على AWS. تحقق من رفض الوصول المجهول ونجاح وصول الباك، مع مراعاة CDN إن وُجد.

بعد التحقق فقط، فعّل الإعداد المناسب وأعد تشغيل الباك:

```dotenv
PROJECT_FILES_PRIVATE=true
CHAT_FILES_PRIVATE=true
```

العلامتان تأكيد من المشغّل لتجهيز الخصوصية، وليستا أداة لتغيير سياسة الـbucket أو فحصها تلقائيًا. يمكنك تجربة كل المسار الأساسي بدون ملفات ثم إضافة اختبار المرفقات لاحقًا.

<a id="postman"></a>

## 4. تجهيز Postman وحسابات التجربة

### 4.1 استيراد الكولكشن

استورد `postman/DevSync.postman_collection.json`. ستجد فولدر `US01-US72 - All APIs`. أرسل الطلبات منفردة؛ تشغيل كل الطلبات دفعة واحدة سيخلط بين القبول والرفض والحذف والإغلاق.

كل مسار HTTP يبدأ بـ`{{base_url}}`. الأمثلة التالية تذكر المسار فقط، مثل `/auth/login`؛ العنوان الكامل هو `{{base_url}}/auth/login`.

### 4.2 الحسابات المقترحة

جهّز هذه الحسابات ببريد يمكن الوصول إليه عند تجربة التفعيل:

| الحساب                   | الدور         | الاستخدام                                          |
| ------------------------ | ------------- | -------------------------------------------------- |
| D1                       | `Developer`   | إنشاء الفريق والتقديم الفردي وتجربة الشات          |
| D2                       | `Developer`   | الانضمام للفريق والتجربة من نافذة ثانية            |
| D3 اختياري               | `Developer`   | المنافسة على التقديمات واختبار العضو غير المشارك   |
| C1                       | `Client`      | نشر المشاريع وقبول التقديمات وإرسال الدعوات        |
| حسابات إضافية عند الحاجة | حسب السيناريو | اختبارات الحذف والحدود دون تعطيل الحسابات الأساسية |

الحساب له **دور واحد** لا يتغير بعد التسجيل. `Team Lead` صلاحية داخل فريق، وليس دورًا إضافيًا في حساب المستخدم.

### 4.3 أهم متغيرات الكولكشن

| المتغير                                  | محتواه                                                |
| ---------------------------------------- | ----------------------------------------------------- |
| `base_url`                               | مثل `http://localhost:5000`                           |
| `test_email`, `test_password`            | حساب D1                                               |
| `access_token`, `developer_id`           | توكن ومعرّف D1                                        |
| `invitee_email`, `invitee_password`      | حساب D2                                               |
| `invitee_access_token`, `invitee_id`     | توكن ومعرّف D2                                        |
| `client_email`, `client_password`        | حساب C1                                               |
| `client_access_token`, `client_id`       | توكن ومعرّف C1                                        |
| `team_id`, `team_name`                   | الفريق الجاري اختباره                                 |
| `invitation_id`                          | دعوة **الانضمام إلى فريق**                            |
| `project_id`, `project_revision`         | المشروع وإصداره الحالي                                |
| `application_id`                         | التقديم الجاري اختباره                                |
| `participant_ids`                        | مصفوفة JSON لمعرّفات المشاركين المختارين              |
| `direct_invitation_id`                   | دعوة **مباشرة إلى مشروع**                             |
| `direct_target_type`, `direct_target_id` | `Individual` مع Developer ID، أو `Team` مع Team ID    |
| `conversation_id`                        | معرّف محادثة المشروع، أو `team:TEAM_UUID` لشات الفريق |
| `chat_request_id`, `chat_text`           | معرّف إرسال الرسالة ومحتواها                          |
| `chat_message_id`, `chat_file_id`        | الرسالة والملف الجاري اختباره                         |
| `chat_notification_id`                   | معرّف الإشعار من المركز الموحد، ويشمل بادئة مصدره     |

طلبات Login المخصصة للأدوار تحفظ توكنات منفصلة. بعض الطلبات تحفظ IDs من الرد تلقائيًا؛ راجع قيمة المتغير بعد الرد بدل افتراض أن كل طلب حدّث كل المتغيرات. لا تضع Client token في طلب مطور، أو تستخدم D1 بدل D2 للرد على دعوة تخص D2.

### 4.4 التوكنات والتأكيدات والرفع

في Postman اختر Bearer Token وضع `{{access_token}}` أو متغير الدور المناسب. في Swagger اضغط **Authorize** والصق `accessToken` فقط، بدون كلمة `Bearer`.

الـaccess token يأتي من Login أو Google أو استكمال MFA، والـrefresh token يأتي معه. لا تنشئهما يدويًا ولا تستخدم أسرار `.env` مكانهما. الوصول مدته 15 دقيقة، والجلسة لها حد ثابت 7 أيام؛ التحديث يدوّر refresh token، لذلك استخدم أحدث قيمة فقط.

متغيرات `confirm_*` في الكولكشن تبدأ بـ`false`. غيّر المتغير المحدد إلى `true` فقط عند تجربة الإجراء المقصود. أسماء حقول التأكيد في الـAPI تختلف: `confirm` لإجراءات، و`confirmDeletion` لحذف الحساب أو عنصر Portfolio.

طلبات الملفات تستخدم **Body → form-data**. فعّل صف الملف واختره؛ لا تضبط `Content-Type` يدويًا. المصفوفات والكائنات في form-data تُرسل كنص JSON، مثل `["nestjs","mongodb"]` أو `{"min":100,"max":500,"currency":"USD"}`.

<a id="identity"></a>

## 5. الحسابات وتسجيل الدخول US01–US09

| القصة | الوظيفة                           | المسارات الرئيسية                                              |
| ----- | --------------------------------- | -------------------------------------------------------------- |
| US01  | تسجيل الحساب وتفعيل البريد        | `POST /auth/register`، `GET /auth/verify-email`                |
| US02  | إعادة إرسال التفعيل               | `POST /auth/resend-verification`                               |
| US03  | Login والجلسة                     | `POST /auth/login`، `GET /auth/me`، `POST /auth/refresh`       |
| US04  | الدخول بحساب Google               | `POST /auth/google`، `POST /auth/google/complete-registration` |
| US05  | Logout                            | `POST /auth/logout`                                            |
| US06  | نسيت كلمة المرور                  | `POST /auth/forgot-password`                                   |
| US07  | تعيين كلمة مرور جديدة             | صفحة `/reset-password`، وGET/POST `/auth/reset-password`       |
| US08  | تغيير كلمة المرور مع تسجيل الدخول | `POST /auth/change-password`                                   |
| US09  | حذف حسابي                         | `GET /auth/delete-account/eligibility`، `DELETE /auth/account` |

### 5.1 إنشاء الحساب وتفعيله

أرسل `POST /auth/register`:

```json
{
  "fullName": "Developer One",
  "email": "developer-one@example.com",
  "password": "DevSyncTest9!",
  "confirmPassword": "DevSyncTest9!",
  "role": "Developer",
  "acceptTerms": true
}
```

استبدل بريد المثال ببريد اختبار حقيقي يمكنك استقبال الرسالة عليه. استخدم `Client` عند إنشاء العميل. الاسم 2–100 حرف، وكلمة المرور 8 أحرف على الأقل، بها حرف كبير وصغير ورقم، ولا تتجاوز 72 بايت UTF-8. التأكيد مطابق، والموافقة على الشروط `true`.

النجاح `201`، والحساب يكون `Pending Verification`. افتح رابط التفعيل الموجود في البريد؛ الرابط يذهب إلى الباك، وصلاحيته 24 ساعة، ويُستخدم مرة واحدة. بعدها يمكنك تسجيل الدخول.

في Postman يمكنك بدل فتح الرابط نسخ قيمة `token` إلى `verification_token` واستدعاء `GET /auth/verify-email?token={{verification_token}}`. لا تفتح الرابط ثم تتوقع نجاح استخدام نفس التوكن مرة ثانية.

### 5.2 إعادة إرسال التفعيل

`POST /auth/resend-verification`:

```json
{ "email": "developer-one@example.com" }
```

أو أرسل `verificationToken` للرابط المنتهي الحالي. انتظر 60 ثانية بعد رسالة التسجيل أو آخر إعادة إرسال؛ الحد 5 إعادات إرسال في الساعة. البريد غير الموجود أو المفعّل يحصل على رد محايد، لذلك نجاح HTTP وحده لا يثبت إرسال رسالة لذلك العنوان. بعد إصدار رابط جديد، استخدم الجديد.

### 5.3 Login وRefresh

`POST /auth/login`:

```json
{ "email": "developer-one@example.com", "password": "DevSyncTest9!" }
```

خذ `accessToken` و`refreshToken` من الرد. تحقق من المستخدم بـ`GET /auth/me`. حساب Developer غير المكتمل قد يدخل بنجاح لكنه يحتاج إكمال البروفايل قبل إنشاء فريق أو التقديم.

للتحديث، `POST /auth/refresh` بدون اشتراط access token:

```json
{ "refreshToken": "LATEST_REFRESH_TOKEN" }
```

احفظ **التوكنين الجديدين**. إعادة استخدام refresh token قديم تلغي الجلسة. لا تختبر فشل تسجيل الدخول مرارًا بلا قصد: 5 محاولات خاطئة خلال 15 دقيقة تقفل المحاولة مؤقتًا.

لو رد Login يحتوي `challengeToken` بدل توكنات الجلسة، فهذا حساب عليه MFA. استكمله بـ`POST /auth/two-factor/verify` مع الكود أو recovery code. إنشاء تسجيل MFA نفسه ليس ضمن US01–US55؛ للتجربة الأساسية استخدم حسابات عادية أو حسابًا مسجلًا فيه مسبقًا.

### 5.4 Google

أرسل `POST /auth/google` مع `{ "idToken":"GOOGLE_ID_TOKEN" }`. يجب أن يكون **ID token حقيقيًا صادرًا للـWEB_CLIENT_ID** في الباك، وليس Google access token ولا توكن DevSync.

الهوية الجديدة تحتاج استكمال الدور والشروط عبر `/auth/google/complete-registration`:

```json
{ "idToken": "GOOGLE_ID_TOKEN", "role": "Developer", "acceptTerms": true }
```

لا توجد جلسة كاملة قبل استكمال التسجيل. حساب Google فقط لا يستخدم Change Password الخاص بكلمة مرور محلية. واجهة الشات التجريبية لا تقدم زر Google؛ يمكنك الدخول فيها بتوكن DevSync الناتج من المسار الصحيح.

### 5.5 نسيت كلمة المرور وإعادة تعيينها

1. أرسل `POST /auth/forgot-password` مع البريد.
2. افتح أحدث رابط من البريد.
3. الرابط يفتح صفحة الويب الموجودة في الباك على `APP_URL/reset-password?token=...`.
4. اكتب كلمة المرور الجديدة وتأكيدها واضغط التعيين.
5. سجّل الدخول من جديد؛ الجلسات القديمة تُلغى.

**المستخدم لا يحتاج نسخ التوكن إلى التطبيق يدويًا**؛ الصفحة تقرأه من الرابط. صلاحية الرابط ساعة، وفحصه لا يستهلكه، بينما الإرسال الناجح يستهلكه. Forgot Password له رد محايد وحدود إرسال، لذلك اختبر الاستلام أيضًا.

لو أردت تجربة API يدويًا، `GET /auth/reset-password?token=...` للفحص، ثم `POST /auth/reset-password`:

```json
{
  "token": "TOKEN_FROM_EMAIL",
  "newPassword": "NewDevSync9!",
  "confirmNewPassword": "NewDevSync9!"
}
```

### 5.6 تغيير كلمة المرور وLogout والحذف

Change Password يحتاج توكنًا حاليًا وكلمة المرور الحالية:

```json
{
  "currentPassword": "DevSyncTest9!",
  "newPassword": "AnotherDevSync9!",
  "confirmNewPassword": "AnotherDevSync9!"
}
```

أرسله إلى `POST /auth/change-password`. يحتفظ بالجلسة الحالية وينهي الجلسات الأخرى. حدّث كلمة المرور المستخدمة في Postman بعد النجاح.

Logout: أرسل `POST /auth/logout` مع refresh token الحالي، أو Authorization للجلسة. ينهي هذه الجلسة واتصالها اللحظي؛ امسح توكناتها من العميل. لا تضع Logout وسط تجربة تحتاج نفس الجلسة بعدها دون Login جديد.

حذف الحساب يُجرَّب **في النهاية وبحساب مخصص للحذف**. افحص `/auth/delete-account/eligibility` أولًا. قد تحتاج إغلاق العمل الجاري أو نقل قيادة فرقك/فكها. الحذف نهائي، ويحتاج `confirmDeletion:true` وإثبات الهوية المناسب، مثل كلمة المرور الحالية أو Google ID token حديث، مع MFA إن كان مفعّلًا.

<a id="profiles"></a>

## 6. بروفايلات المطور والعميل US10–US16

| القصة | الوظيفة                       | المسار                                     |
| ----- | ----------------------------- | ------------------------------------------ |
| US10  | إنشاء/تعديل بروفايل Developer | GET/PUT `/developers/me/profile`           |
| US11  | تغيير التوفر                  | PATCH `/developers/me/availability`        |
| US12  | إضافة Portfolio               | GET/POST `/developers/me/portfolio`        |
| US13  | تعديل Portfolio               | GET/PUT `/developers/me/portfolio/:itemId` |
| US14  | حذف Portfolio                 | DELETE `/developers/me/portfolio/:itemId`  |
| US15  | إنشاء/تعديل بروفايل Client    | GET/PUT `/clients/me/profile`              |
| US16  | بروفايل المطور العام          | GET `/developers/:id/profile`              |

### 6.1 اختيار المهارات والدول

ابدأ بـ`GET /skills` و`GET /countries`. استخدم **معرّفات المهارات النشطة**، مثل `nestjs` و`mongodb`، وليس الاسم المعروض أو نصًا حرًا. نفس الكتالوج مستخدم في البروفايل والـPortfolio والمشاريع. لا تكرر المعرف داخل المصفوفة.

### 6.2 حفظ بروفايل المطور

بتوكن D1، أرسل `PUT /developers/me/profile`:

```json
{
  "fullName": "Developer One",
  "headline": "Backend Developer",
  "skills": ["nestjs", "mongodb"],
  "yearsOfExperience": 2,
  "about": "I build backend services and collaboration tools.",
  "country": "EG",
  "links": ["https://github.com/example"],
  "appearInRecommendations": true
}
```

الاسم والعنوان والمهارات وسنوات الخبرة مطلوبة. الخبرة الصحيحة من 0 إلى 50، والمهارات 1–20. النبذة حتى 1000 حرف والروابط حتى 3. لا توجد مسودة بروفايل غير مكتملة.

PUT حفظ كامل للحقول؛ حذف الحقول الاختيارية من الطلب قد يمسح قيمها. الصورة مستثناة: عدم إرسالها يحتفظ بها، و`removePhoto:true` يحذفها. للتجربة بدون S3 استخدم JSON بلا صورة. لرفع صورة استخدم form-data واسم الملف `photo`، بحد 2 MiB، JPG/PNG/WebP.

كرر الإكمال لـD2 وأي مشارك آخر. تحقق من `profileComplete` في `/auth/me` أو من GET البروفايل.

### 6.3 التوفر والـPortfolio

`PATCH /developers/me/availability`:

```json
{ "availability": "Busy" }
```

القيم `Available` و`Busy` و`Not Available`. الحفظ فوري. عدم التوفر أو إيقاف التوصيات لا يمنع كل العمليات أو الظهور في البحث العام.

إضافة عنصر بـ`POST /developers/me/portfolio`:

```json
{
  "title": "DevSync sample project",
  "technologies": ["nestjs", "mongodb"],
  "description": "An example of backend work.",
  "projectLink": "https://example.com",
  "sourceCodeLink": "https://github.com/example/project"
}
```

العنوان حتى 100 حرف، والتقنيات 1–10، والوصف اختياري حتى 1000. الحد 20 عنصرًا. ارفع حتى 5 صور تحت `images`، كل صورة حتى 2 MiB؛ أول صورة هي الغلاف.

قبل التعديل، اقرأ العنصر بـGET. أرسل `retainedImageIds` بالصور التي تريد الاحتفاظ بها؛ عدم إرسالها في **تعديل عنصر Portfolio** يعني عدم الاحتفاظ بصوره. `imageOrder` يمكنه ترتيب IDs المحفوظة و`new:0` و`new:1` للصور الجديدة. آخر حفظ يحدد بيانات العنصر، لكن الصورة المحذوفة لا تعود بمعرف قديم.

حذف العنصر يحتاج `{ "confirmDeletion":true }`، وهو نهائي. اقرأ العرض العام بـ`GET /developers/:id/profile`، وتفاصيل عنصر عام بـ`GET /developers/:id/portfolio/:itemId`. الردود العامة تستبعد البريد والبيانات الأمنية ومفاتيح S3.

### 6.4 بروفايل العميل

بتوكن C1، أرسل `PUT /clients/me/profile`:

```json
{
  "fullName": "Client One",
  "companyName": "Sample Studio",
  "about": "Building a useful product.",
  "country": "EG",
  "website": "https://example.com"
}
```

`fullName` هو المطلوب؛ الشركة وباقي البيانات اختيارية. اسم العرض يكون الشركة عند وجودها، وإلا اسم العميل. عدم ملء الاختياري لا يمنع نشر مشروع. عرض `/clients/:id/profile` يحتاج تسجيل الدخول، بينما تفاصيل المشروع العامة تعرض اسم العميل المسموح به.

<a id="teams"></a>

## 7. الفرق والعضويات US17–US26

| القصة | الوظيفة              | المسارات الرئيسية                                                                          |
| ----- | -------------------- | ------------------------------------------------------------------------------------------ |
| US17  | إنشاء فريق           | POST `/teams`                                                                              |
| US18  | تعديل بيانات الفريق  | GET/PUT `/teams/:id`                                                                       |
| US19  | دعوة مطور للانضمام   | GET `/teams/:id/invite-candidates`، POST `/teams/:id/invitations`                          |
| US20  | الرد على دعوة الفريق | GET `/team-invitations`، GET `/team-invitations/:id`، POST `/team-invitations/:id/respond` |
| US21  | إزالة عضو            | DELETE `/teams/:id/members/:memberId`                                                      |
| US22  | مغادرة الفريق        | POST `/teams/:id/leave`                                                                    |
| US23  | صفحة الفريق العامة   | GET `/teams/:id/profile`                                                                   |
| US24  | Portfolio الفريق     | GET/POST `/teams/:id/portfolio`، GET/PUT/DELETE `/teams/:id/portfolio/:itemId`             |
| US25  | نقل القيادة          | POST `/teams/:id/leadership`                                                               |
| US26  | فك الفريق            | DELETE `/teams/:id`                                                                        |

### 7.1 إنشاء الفريق وتفعيله

بتوكن D1 ذي البروفايل المكتمل:

```json
{
  "name": "DevSync Test Builders",
  "description": "A team for collaboration testing.",
  "appearInRecommendations": true
}
```

أرسله إلى `POST /teams`. الاسم 3–60 حرفًا وغير مكرر مع تجاهل حالة الأحرف. D1 يصبح القائد وأول عضو. الفريق يبدأ **Inactive** لأنه عضو واحد؛ يصبح **Active** عندما يصل إلى عضوين. حد القيادة 3 فرق، وحد أعضاء الفريق 10 شامل القائد.

احفظ `team.id` في `team_id`. اعرض فرقك عبر `GET /teams/me`، وبيانات الفريق عبر `GET /teams/:id`. تعديل الاسم والوصف والتوصيات للقائد الحالي فقط؛ الشعار اختياري تحت `logo` في form-data.

### 7.2 دعوة D2 والرد

للبحث: `GET /teams/:id/invite-candidates?search=Developer`. أو استخدم ID المطور المعروف. أرسل بتوكن القائد إلى `POST /teams/:id/invitations`:

```json
{ "developerId": "{{invitee_id}}", "message": "Join our testing team" }
```

احفظ معرّف الدعوة. ادخل بحساب D2 واقرأ `/team-invitations` وتفاصيل الدعوة ثم أرسل:

```json
{ "response": "Accept" }
```

إلى `POST /team-invitations/:id/respond`. بعد القبول راجع أن العضوين موجودان والفريق Active. الرفض يستخدم `Decline`، ويبدأ مهلة 7 أيام قبل إعادة دعوة نفس المطور لنفس الفريق. صلاحية الدعوة 14 يومًا، وبحد 10 دعوات معلقة للفريق. الدعوة لا تحجز مكانًا قبل القبول.

**دعوة الفريق هنا مختلفة عن دعوة المشروع في US47–US48**؛ لهما IDs ومسارات وحالات تأكيد مختلفة.

### 7.3 العرض العام والـPortfolio

افتح `/teams/:id/profile` بدون توكن لتجربة الزائر، وبتوكن Client لتجربة صلاحياته. أضف Portfolio الفريق بتوكن القائد إلى `/teams/:id/portfolio`، بنفس شكل عنصر المطور واسم ملف `images`. عناصر الفريق بحد 20 وصور العنصر بحد 5. عند التعديل احتفظ بـ`retainedImageIds` المقصودة، والحذف يحتاج `confirmDeletion:true`.

### 7.4 الإدارة والمغادرة ونقل القيادة والفك

اقرأ `GET /teams/:id/management/eligibility` لمعرفة الأفعال المتاحة والمرشحين للقيادة وموانع الفك.

- إزالة عضو آخر: القائد يستدعي DELETE العضو مع `{ "confirm":true }`، ولا يزيل نفسه كقائد بهذا المسار.
- مغادرة الفريق: العضو غير القائد يرسل `{ "confirm":true }` إلى `/leave`. القائد ينقل القيادة أو يفك الفريق بدل المغادرة مباشرة.
- نقل القيادة: `{ "confirm":true, "memberId":"TARGET_MEMBER_ID" }`. الهدف عضو نشط ولا يقود 3 فرق بالفعل. النقل فوري، والقائد السابق يبقى عضوًا.
- فك الفريق: DELETE `/teams/:id` مع `{ "confirm":true, "teamName":"CURRENT_TEAM_NAME" }`. إجراء نهائي يحتاج الاسم الحالي، ويُمنع مع وجود مشاريع جارية مانعة للفك.

نفّذ هذه التجارب بعد سيناريو التقديم والشات، أو على فريق إضافي. المغادرة/الإزالة تقطع الوصول الحالي حسب نوع المحادثة، لكنها لا تلغي مشروعًا جاريًا أو تمسح مشاركته التاريخية تلقائيًا. شات فريق Inactive للقراءة فقط.

<a id="projects"></a>

## 8. المشاريع وملفاتها US27–US34

| القصة | الوظيفة          | المسارات الرئيسية                                                                            |
| ----- | ---------------- | -------------------------------------------------------------------------------------------- |
| US27  | حفظ Draft        | POST `/projects/drafts`                                                                      |
| US28  | نشر المشروع      | GET `/projects/:id/publish-eligibility`، POST `/projects/:id/publish` أو `/projects/publish` |
| US29  | تعديل المشروع    | PUT `/projects/:id`                                                                          |
| US30  | إغلاقه           | POST `/projects/:id/close`                                                                   |
| US31  | حذف Draft        | DELETE `/projects/:id`                                                                       |
| US32  | تفاصيل المشروع   | GET `/projects/:id`                                                                          |
| US33  | مشاريعي          | GET `/projects/me`                                                                           |
| US34  | الملفات المرجعية | POST `/projects/files/validate`، رفع مع الحفظ/النشر، GET `/projects/:id/files/:fileId`       |

### 8.1 مسودة ثم نشر

كل الكتابات هنا بتوكن Client. ابدأ بـ`GET /projects/me` لمراجعة الحدود: 10 Drafts و**مرتان نشر طوال عمر الحساب** في النسخة الحالية. إغلاق مشروع لا يعيد حصة النشر.

أنشئ مسودة بـ`POST /projects/drafts`:

```json
{ "title": "Build a developer collaboration platform" }
```

العنوان 5–100 حرف. احفظ `project.id`، ثم اقرأ `/projects/:id` وخذ `project.revision`. المسودة خاصة بمالكها؛ اختبارها بحساب آخر أو بدون تسجيل يجب ألا يكشفها.

للنشر، أرسل إلى `/projects/:id/publish` البيانات الناقصة مع الإصدار الحالي والتأكيد:

```json
{
  "description": "We need a backend platform where developers collaborate in teams and clients publish projects and communicate with selected participants.",
  "requiredSkills": ["nestjs", "mongodb"],
  "engagementType": "Either",
  "budget": { "min": 100, "max": 500, "currency": "USD" },
  "estimatedDuration": "1 to 3 months",
  "expectedRevision": 0,
  "confirm": true
}
```

استبدل `expectedRevision` بأحدث قيمة من GET. الوصف للنشر 50–3000 حرف، والمهارات 1–10، والنوع `Individual` أو `Team` أو `Either`. الميزانية اختيارية؛ عند إرسالها تحتاج min/max موجبين بترتيب صحيح وعملة USD/EGP.

المدة الاختيارية في **المشروع والتقديم** واحدة من:

- `Less than 1 month`
- `1 to 3 months`
- `3 to 6 months`
- `More than 6 months`

يمكن النشر المباشر بـ`POST /projects/publish` مع كل حقول النشر و`confirm:true` و`requestId` UUID. نفس `requestId` يُعاد لنفس محاولة النشر غير المؤكدة؛ لا تولّد معرّفًا جديدًا في كل إعادة محاولة.

### 8.2 التعديل والعرض ومشاريعي

Draft وOpen يمكن تعديلهما بـPUT مع `expectedRevision` الحالي. PUT حفظ كامل؛ أرسل الحقول التي تريد بقاءها. نشر المسودة يختلف: الحقول المحذوفة من طلب النشر تُدمج مع بياناتها المحفوظة.

بعد أول تقديم، نوع المشاركة يُقفل حتى لو انسحب أو رُفض كل المتقدمين. In Progress وClosed لا يُعدّلان بهذا المسار. تغيير مؤثر في مشروع Open قد ينشئ إشعارات للمتقدمين المعلقين.

`GET /projects/me?status=All&page=1` يعرض مشروعات المالك، 10 في الصفحة، مع counts وإجراءات متاحة. الفلاتر: `All` و`Draft` و`Open` و`In Progress` و`Closed`.

تفاصيل المشاريع المنشورة المسموح بها عامة، والمسودات للمالك. الرد يضم `actions` و`hints` حسب الزائر/العميل/المطور وحالة المشروع. `GET /projects?search=...` قائمة Open قديمة ببحث عنوان؛ استخدم `/search?type=Projects` للبحث الموحد والفلاتر.

### 8.3 الإغلاق وحذف المسودة

`POST /projects/:id/close`:

```json
{ "outcome": "Completed", "reason": "The work is finished", "confirm": true }
```

`Completed` يحتاج In Progress، و`Cancelled` يسمح بـOpen أو In Progress. الإغلاق نهائي؛ لا توجد إعادة فتح. يغلق استقبال العمل ويحوّل محادثة المشروع للقراءة فقط وينهي التقديمات المعلقة بحسب حالتها. سبب الإغلاق الخاص لا يظهر للعامة.

حذف Draft يستخدم DELETE `/projects/:id` مع `{ "confirm":true }`، ويحرر مكان مسودة. المشروع المنشور لا يُحذف بهذا المسار. لا تجرّب الإغلاق على مشروع تريد استخدامه لاحقًا لتقديمات أو رسائل جديدة.

### 8.4 الملفات المرجعية

بحد 5 ملفات للمشروع، كل ملف غير فارغ حتى 10 MiB. الأنواع: PDF/DOCX/XLSX/PPTX/TXT/PNG/JPG/JPEG. الرفع النهائي يحتاج ClamAV والتخزين الخاص.

يمكنك أولًا تجربة `/projects/files/validate` باستخدام form-data وحقل `files`. الفحص لا يحفظ في S3 ولا يعطي تصريح رفع دائم؛ الحفظ النهائي يرسل الملفات ويفحصها مجددًا.

عند تعديل الملفات:

- حذف `retainedFileIds` من الطلب يحتفظ بالملفات الحالية.
- إرسال `retainedFileIds:[]` يزيلها كلها.
- إرسال IDs معينة يحتفظ بهذه المجموعة فقط، ثم يضيف الملفات الجديدة ضمن الحد.

هذا يختلف عن صور Portfolio؛ لا تخلط سلوك الحقلين. ملفات In Progress وClosed لا تُعدَّل. التنزيل للمشاريع المنشورة يحتاج حسابًا مسجلًا، والمسودة تحتاج ملكيتها. تنزيل ملفات الشات أشد تقييدًا: للمشاركين الحاليين المصرح لهم فقط.

<a id="discovery"></a>

## 9. البحث والحفظ والتنبيهات US35–US39

| القصة | الوظيفة                    | المسارات                                                                        |
| ----- | -------------------------- | ------------------------------------------------------------------------------- |
| US35  | البحث عن مطورين/فرق/مشاريع | GET `/search`                                                                   |
| US36  | الفلاتر                    | GET `/search/options` ثم `/search` بالمعاملات                                   |
| US37  | الترتيب                    | معامل `sort` في `/search`                                                       |
| US38  | اقتراحات الكتابة           | GET `/search/suggestions?keyword=...`                                           |
| US39  | حفظ البحث وتنبيهه          | POST/GET `/saved-searches`، GET `/:id/open`، PATCH `/:id/alerts`، DELETE `/:id` |

### 9.1 البحث والفلاتر والترتيب

البحث الموحد عام، 10 نتائج في الصفحة. الكلمة فارغة للتصفح، أو 2–100 حرف. أمثلة:

```text
/search?type=Developers&keyword=backend&skills=nestjs,mongodb&skillsMode=all&sort=most-experienced&page=1
/search?type=Teams&teamSize=2-3&sort=largest-teams&page=1
/search?type=Projects&engagementType=Individual&budgetMin=100&budgetMax=1000&currency=USD&sort=newest&page=1
```

استخدم القيم المتاحة من `/search/options`. الفلاتر بين الفئات AND، والمهارات `any` أو `all`. إرسال فلتر نشط غير مناسب للنوع قد يُرفض؛ مثل country عند البحث عن Projects. عند تغيير النوع امسح الفلاتر غير المناسبة.

| النوع      | أمثلة فلاتر                                                                      | قيم الترتيب                                                           |
| ---------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Developers | skills، experience، availability، country، verifiedOnly                          | `best-match`, `most-experienced`, `newest-members`, `available-first` |
| Teams      | skills، teamSize                                                                 | `best-match`, `largest-teams`, `newest-teams`                         |
| Projects   | skills، engagementType، budgetMin/budgetMax/currency، durations، publishedWithin | `best-match`, `newest`, `oldest`                                      |

`verifiedOnly` يعني توثيق المطور بواسطة الإدارة، وليس مجرد تفعيل البريد. البحث يعرض المطورين النشطين ذوي البروفايل الكامل، والفرق Active، والمشاريع Open. حالة Not Available أو إيقاف توصيات المطور لا يخفيانه تلقائيًا من البحث العام.

الميزانية في فلتر المشروع تحتاج العملة عند تحديد حدود، ولا يحدث تحويل عملات. البحث يطبّع العربي وحالة الأحرف، لكنه لا يترجم الكلمات أو يخمن الأخطاء الإملائية.

### 9.2 الاقتراحات

`GET /search/suggestions?keyword=de` يعرض اقتراحات مختصرة حسب بداية كلمات أسماء المطورين والفرق وعناوين المشاريع، حتى 3 لكل نوع. ليس بحثًا شاملًا داخل النبذات والمهارات. كلمة من حرف واحد لا تصلح. توجد حدود طلبات؛ لا ترسل طلبًا لكل ضغطة بلا تنظيم من الواجهة.

### 9.3 حفظ البحث والتنبيه

بحساب مسجل نشط، أرسل `POST /saved-searches`:

```json
{
  "name": "Backend developers",
  "query": {
    "type": "Developers",
    "keyword": "backend",
    "skills": ["nestjs"],
    "sort": "most-experienced"
  },
  "alerts": true
}
```

الحد 10 أبحاث، والاسم 2–60 حرفًا. نفس الاستعلام المطبع والترتيب لا يُحفظ ثانية بتغيير الاسم فقط. افتحه بـ`GET /saved-searches/:id/open` للحصول على النتائج الحالية.

تفعيل/إيقاف التنبيه يتم بـPATCH `/saved-searches/:id/alerts` مع `{ "alerts":true }` أو false. الحذف يحتاج `{ "confirm":true }`.

التنبيه اليومي الافتراضي **09:00 بتوقيت Africa/Cairo**، وليس فور الحفظ. النتائج الموجودة وقت الحفظ تصبح baseline ولا تنتج تنبيهًا فوريًا. جرّب إضافة/تعديل بيانات لتصبح مطابقة لاحقًا، ثم انتظر التشغيل اليومي المؤهل. إعادة التفعيل تبدأ baseline جديدة، ولا ترسل تراكم فترة الإيقاف. لا يوجد API عام لتشغيل المهمة يدويًا.

<a id="applications"></a>

## 10. التقديمات US40–US46

| القصة | الوظيفة              | المسار                                          |
| ----- | -------------------- | ----------------------------------------------- |
| US40  | تقديم فردي           | POST `/projects/:id/applications/individual`    |
| US41  | تقديم فريق           | POST `/projects/:id/applications/team`          |
| US42  | سحب تقديم            | POST `/applications/:id/withdraw`               |
| US43  | متابعة تقديماتي      | GET `/applications/me`، GET `/applications/:id` |
| US44  | مراجعة طلبات المشروع | GET `/projects/:id/applications`                |
| US45  | قبول تقديم           | POST `/applications/:id/accept`                 |
| US46  | رفض تقديم            | POST `/applications/:id/reject`                 |

### 10.1 الأهلية والتقديم الفردي

استخدم Developer مكتمل البروفايل ومشروعًا Open مناسبًا. اقرأ أولًا `GET /projects/:id/application-eligibility` لمراجعة الحدود وأعضاء الفرق المؤهلين.

أرسل تقديمًا فرديًا:

```json
{
  "coverMessage": "I can build the backend for this project using NestJS and MongoDB.",
  "proposedBudget": { "amount": 300, "currency": "USD" },
  "estimatedDuration": "1 to 3 months"
}
```

`coverMessage` من 20 إلى 1500 حرف. الميزانية والمدة اختياريتان. الحد 5 تقديمات فردية Pending، وأقل من 3 مشاريع جارية عند التقديم والقبول. النوع Individual أو Either.

### 10.2 تقديم الفريق

القائد الحالي لفريق Active يرسل نفس الحقول ومعها:

```json
{
  "teamId": "{{team_id}}",
  "participantIds": ["{{developer_id}}", "{{invitee_id}}"],
  "coverMessage": "Our team can build the backend and deliver this project together."
}
```

اختر 2–10 أعضاء حاليين مؤهلين، وكل مشارك لديه أقل من 3 مشاريع جارية. مشاركة القائد نفسه اختيارية. الحد 3 تقديمات Pending **لكل فريق**، منفصل عن حد التقديم الفردي. لا تُرسل أسماء الأعضاء أو معرّف الفريق داخل `participantIds`؛ هي معرّفات المستخدمين.

### 10.3 المتابعة والسحب والمراجعة

المطور يقرأ `/applications/me`، والعميل المالك يقرأ `/projects/:id/applications`. التفاصيل في `/applications/:id`. القوائم 10 في الصفحة، وحالاتها `Pending`, `Accepted`, `Rejected`, `Withdrawn`, `Project Closed`، مع `All` للفلاتر.

السحب يحتاج المتقدم الفردي أو قائد الفريق وطلبًا Pending:

```json
{ "confirm": true, "reason": "My availability changed" }
```

السبب اختياري حتى 300 حرف بدون روابط/HTML. السحب يحرر حد Pending ويسمح بإعادة التقديم حسب الشروط. لا يمكن قبول طلب سُحب بالتزامن؛ قرار واحد فقط ينجح.

### 10.4 قبول الطلب أو رفضه

العميل يقبل Pending في مشروعه Open:

```json
{ "confirm": true, "message": "Welcome. Let us start with the requirements." }
```

الرسالة اختيارية حتى 500 حرف. القبول يبدأ المشروع **In Progress**، ويعيد فحص أهلية المشاركين وحد المشاريع، ويرفض بقية التقديمات المعلقة، وينهي الدعوات المباشرة المنافسة، وينشئ المحادثة. احفظ `conversationId` من الرد. لا يحتاج الطرف المقبول موافقة إضافية.

لرفض الطلب، `POST /applications/:id/reject`:

```json
{ "confirm": true, "reason": "We selected a different technical approach" }
```

السبب اختياري حتى 500 حرف، بدون روابط/HTML، ويظهر في التفاصيل للمصرح لهم فقط. الإشعار لا يتضمنه. الرفض نهائي، ويمنع نفس الفرد أو الفريق من إعادة التقديم على نفس المشروع؛ يظل بإمكان العميل إرسال دعوة مباشرة لاحقًا.

لا تختبر Accept وReject وWithdraw على نفس الطلب وتنتظر نجاح الثلاثة. جهّز طلبات أو مشروعات مختلفة، أو توقّع `409` بعد أول قرار. القبول والإشعارات تحفظ ذريًا، وإرسال Gmail لا يجعل المستخدم ينتظر انتهاء SMTP.

<a id="direct-invitations"></a>

## 11. الدعوات المباشرة US47–US48

### 11.1 إرسال دعوة لمشروع

العميل يقرأ `/project-invitations/options?type=Individual&targetId=DEVELOPER_ID` لمعرفة مشاريعه المناسبة، ثم يرسل `POST /projects/:id/invitations`:

```json
{
  "type": "Individual",
  "targetId": "{{developer_id}}",
  "message": "We would like you to work with us on this backend project.",
  "proposedBudget": { "amount": 350.5, "currency": "USD" },
  "estimatedDuration": { "value": 3, "unit": "weeks" }
}
```

للفريق استخدم `type:"Team"` وTeam ID. الرسالة 20–1000 حرف، بدون روابط أو HTML أو بريد أو أرقام هاتف. الميزانية اختيارية موجبة بمنزلتين عشريتين، وعملتها تطابق عملة ميزانية المشروع إن وجدت. المدة هنا **رقم صحيح بالأيام أو الأسابيع**؛ تختلف عن enum المدة في التقديم والمشروع.

المشروع Open، والمطور نشط مكتمل أو الفريق Active. لا توجد دعوة Pending مكررة ولا تقديم Pending/Accepted لنفس الطرف. Rejected/Withdrawn لا يمنع الدعوة. الحد 10 دعوات Pending للمشروع، وصلاحية 14 يومًا، ولا تستهلك حصة نشر أو حد Pending applications.

### 11.2 الرد

المستلم يقرأ `/project-invitations` وتفاصيل `/project-invitations/:id`. العميل يراجع سجل الإرسال من GET `/projects/:id/invitations`.

قبول فردي:

```json
{ "response": "Accept", "confirm": true }
```

لقبول فريق، أضف `participantIds` بعضوين على الأقل. الرد لقائد الفريق الحالي فقط؛ بقية الأعضاء يطالعون الدعوة دون الرد. القبول يبدأ المشروع مباشرة، ويُفحص حد 3 مشاريع لكل مشارك، وتُفتح محادثة مع المشاركين المختارين. القائد غير المشارك لا يكتسب تلقائيًا صلاحية محادثة العميل.

الرفض:

```json
{ "response": "Decline", "confirm": true, "reason": "Our schedule is full" }
```

السبب اختياري حتى 300 حرف بدون روابط/HTML. الرفض لا يمنع دعوة جديدة ولا يسحب تقديمًا منفصلًا. قبول الدعوة يسحب التقديم المعلق المطابق للطرف إن وُجد، ويرفض المنافسين وينهي الدعوات الأخرى. الدعوة المنتهية أو المجاب عنها لا تقبل ردًا جديدًا. لا يوجد مسار لإلغاء دعوة مرسلة في هذه الدفعة.

<a id="messaging"></a>

## 12. الشات والملفات والقراءة والبحث US49–US54

| القصة | الوظيفة            | المسارات الرئيسية                                                                                            |
| ----- | ------------------ | ------------------------------------------------------------------------------------------------------------ |
| US49  | الإرسال والاستقبال | POST/GET `/conversations/:id/messages` وأحداث Socket.IO                                                      |
| US50  | المحادثات والتاريخ | GET `/conversations`، GET `/conversations/:id`                                                               |
| US51  | شات الفريق         | نفس APIs، ومعرّف المحادثة `team:TEAM_UUID`                                                                   |
| US52  | الملفات            | POST الرسائل بـform-data، GET `/conversations/:id/messages/:messageId/files/:fileId`                         |
| US53  | التسليم والقراءة   | POST `/:id/delivered` و`/:id/read`، GET `/:id/messages/:messageId/info`، GET/PUT `/me/preferences/messaging` |
| US54  | البحث في التاريخ   | GET `/messages/search`                                                                                       |

### 12.1 بداية المحادثة وأنواعها

محادثة المشروع تظهر بعد قبول تقديم أو دعوة، وليس بمجرد فتح بروفايل شخص. المشاركون هم العميل والفرد المقبول أو أعضاء الفريق المختارون. شات الفريق داخلي للأعضاء، ولا يضم العميل.

للتجربة في الواجهة:

1. افتح واجهة FE وسجّل الدخول بـC1.
2. افتح نافذة Private أو متصفحًا آخر وسجّل بـD1 أو D2 المشارك.
3. افتح نفس محادثة المشروع عند الطرفين.
4. أرسل رسالة وتحقق من ظهورها دون تحديث الصفحة.
5. جرّب ترك المحادثة ثم الرجوع لمراجعة غير المقروء، وقطع الاتصال ثم إعادته.

كل نافذة تحتفظ بجلسة منفصلة. الواجهة تحتفظ بالتوكن في sessionStorage ومسودة النص محليًا لكل حساب ومحادثة. تستطيع كذلك لصق access token بدل تسجيل الدخول.

### 12.2 الإرسال من HTTP ومن السوكت

إرسال HTTP إلى `/conversations/:id/messages`:

```json
{
  "requestId": "CLIENT_GENERATED_UUID",
  "text": "Hello from the project conversation"
}
```

النص 1–2000 حرف بعد trim، وبحد 20 رسالة في الدقيقة لكل مستخدم داخل المحادثة. مسموح نص عادي وروابط وإيموجي، وHTML يُعرض كنص. لا تعديل أو حذف رسالة في هذه النسخة.

`requestId` معرّف **الرسالة المنطقية**: نفس المعرّف ونفس المحتوى عند Retry، ومعرّف جديد لرسالة جديدة. إعادة نفس المعرّف بمحتوى مختلف ترد `409`. في Postman امسح `chat_request_id` لإنشاء رسالة جديدة؛ لا تمسحه عند إعادة محاولة رسالة لم تتأكد من وصول تأكيدها.

السوكت يستخدم عميل Socket.IO، وليس اتصال Raw WebSocket فقط:

```javascript
const socket = io(`${baseUrl}/realtime`, {
  auth: { accessToken },
  retries: 2,
  ackTimeout: 8000,
});

const requestId = crypto.randomUUID();
socket.emit(
  'message:send',
  {
    conversationId,
    requestId,
    text: 'Hello from chat',
  },
  (result) => {
    console.log(result); // {ok:true,data} أو {ok:false,error}
  },
);
```

في الويب، يمكن تحميل العميل المطابق من `${baseUrl}/socket.io/socket.io.js`. التوكن في handshake auth، وليس refresh token أو سر التوقيع.

| اتجاه الحدث | الاسم                               | البيانات/الاستخدام                                             |
| ----------- | ----------------------------------- | -------------------------------------------------------------- |
| من العميل   | `conversation:open`                 | `{conversationId}` والتحقق من الوصول                           |
| من العميل   | `conversation:close`                | إغلاق العرض الحالي                                             |
| من العميل   | `message:send`                      | `{conversationId,requestId,text}`                              |
| من العميل   | `message:delivered`                 | `{conversationId,messageIds}`                                  |
| من العميل   | `message:read`                      | `{conversationId,messageIds}`                                  |
| من السيرفر  | `session:ready` / `session:expired` | جاهزية الجلسة أو الحاجة لتحديثها                               |
| من السيرفر  | `message:new`                       | معرّفات الرسالة والمحادثة والتسلسل؛ حمّل المحتوى من API المصرح |
| من السيرفر  | `receipts:changed`                  | تحديث القراءة/التسليم                                          |
| من السيرفر  | `notifications:changed`             | تحديث مركز الإشعارات والجرس                                    |
| من السيرفر  | `preferences:changed`               | تحديث إعدادات المستخدم                                         |

الرسائل محفوظة في MongoDB. بعد إعادة الاتصال حمّل ما فاتك، ولا تعتمد على افتراض أن كل حدث سوكت وصل. Logout أو إلغاء الجلسة يقطع وصولها. التنفيذ الحالي مخصص لعملية باك واحدة؛ تشغيل عدة نسخ يحتاج ربط توزيع مشترك للأحداث.

### 12.3 التاريخ والترتيب

`GET /conversations?tab=Active&unread=false&page=1` يعرض 20 محادثة في الصفحة مع العداد. استخدم `Closed` للمغلقة، و`unread=true` للفلتر.

`GET /conversations/:id/messages` يعرض آخر 30 رسالة، مرتبة بالتسلسل. يمكنك استخدام **أحد** المعاملات:

- `before=SEQUENCE` لتحميل الأقدم.
- `after=SEQUENCE` لاسترجاع الفائت بعد الانقطاع؛ كرر ما دام `hasNewer` صحيحًا.
- `around=MESSAGE_UUID` لفتح سياق رسالة بحث.

GET وحده لا يغيّر حالة القراءة. في الواجهة، Enter يرسل وShift+Enter يضيف سطرًا. المسودات غير المرسلة محلية للجهاز وليست رسائل محفوظة بالسيرفر.

### 12.4 Sent وDelivered وRead

- `Sent`: السيرفر حفظ الرسالة.
- `Delivered`: جهاز الطرف الآخر أكّد الاستلام.
- `Read`: العميل أبلغ عن عرض الرسالة وهو في الواجهة الأمامية.

من حساب المستلم، أرسل إلى `/conversations/:id/delivered` أو `/read`:

```json
{ "messageIds": ["MESSAGE_UUID"] }
```

حتى 100 ID في الطلب، وتكون للرسائل التي استلمها/شاهدها المستخدم فعلًا. قراءة نص إشعار أو تشغيل GET/Search لا يكفي. لا ترسل ACK الرسالة من حساب مرسلها وتنتظر احتساب الطرف الآخر قارئًا.

المرسل فقط يفتح `/conversations/:id/messages/:messageId/info`. في المجموعة، اكتمال Read ينتظر كل المستلمين الحاليين المحتسبين، دون الأعضاء المنضمين بعد الرسالة أو المغادرين.

إعداد القراءة في GET/PUT `/me/preferences/messaging`:

```json
{ "readReceipts": false }
```

الإيقاف متبادل: لا ينشر المستخدم قراءات جديدة ولا يرى Read للآخرين، لكن عداده الشخصي لغير المقروء يستمر بالعمل. إيصالات سبق نشرها لا تُمحى. تشغيل الإعداد لا ينشر تلقائيًا كل ما قُرئ وهو متوقف.

### 12.5 مرفقات الشات

Body → form-data: `requestId`، و`text` اختياري، وصفوف `files`. الحد 5 ملفات، كل ملف غير فارغ حتى 10 MiB. تدعم الصور JPG/PNG/GIF/WebP، وPDF/DOCX/XLSX/PPTX/TXT/CSV/ZIP وفق فحص النوع والمحتوى والأرشيف.

كل الملفات يجب أن تجتاز الفحص قبل ظهور الرسالة للمستلمين. فشل ملف يمنع تسليم رسالة جزئية. ملفات ZIP التنفيذية/المشفرة/غير القابلة للفحص أو ذات التوسع المفرط تُرفض. صور الشات لها معاينة WebP مع الاحتفاظ بالأصل للتنزيل.

المساحة الافتراضية 500 MiB للمحادثة شاملة المعاينات. امتلاؤها يمنع مرفقات جديدة، مع استمرار النص والتنزيل المسموح. الرفع يحتاج ClamAV و`CHAT_FILES_PRIVATE=true` بعد تأمين S3 فعليًا.

التنزيل من `/conversations/:id/messages/:messageId/files/:fileId` يحتاج Authorization في كل مرة. `?preview=true` للمعاينة المتاحة. لا يوجد رابط S3 عام يمكن مشاركته بدل التحقق من العضوية.

### 12.6 البحث والصلاحيات بعد المغادرة

مثال بحث:

```text
/messages/search?keyword=invoice&conversationId=CONVERSATION_ID&filesOnly=true&page=1
```

الكلمة 2–100 حرف، 20 نتيجة للصفحة، 30 بحثًا في الدقيقة. يمكن البحث في كل المحادثات المسموح بها دون conversationId، وإضافة `senderId` داخل محادثة، و`from/to` كتوقيت ISO. Files Only يطابق أسماء الملفات وليس محتواها أو النص المرافق وحده.

البحث يطبع العربي وحالة الأحرف ويطابق كل الكلمات كبدايات كلمات. النتائج تعطي مقطعًا ومواضع تظليل في النص الأصلي. فتح نتيجة لا يقرأ الرسائل الأحدث غير المعروضة.

| الحالة                         | الوصول                                                               |
| ------------------------------ | -------------------------------------------------------------------- |
| مشروع Closed                   | التاريخ للقراءة فقط للمصرح لهم                                       |
| فريق Inactive                  | شاته للقراءة فقط، ويعود للإرسال عند Active                           |
| مغادرة/إزالة مشارك من مشروع    | تاريخ نصي حتى المغادرة، بدون رسائل أحدث أو تنزيل ملفات               |
| مغادرة/إزالة عضو من شات الفريق | يفقد الوصول للشات                                                    |
| فك الفريق                      | الأعضاء وقت الفك يحتفظون بتاريخ مجمد للقراءة فقط                     |
| حساب Suspended                 | لا إرسال أو تنزيل ملفات أو بحث؛ يقرأ التاريخ المسموح ومركز الإشعارات |

إعادة الانضمام للفريق لا تعيد تلقائيًا عضوية مشروع غادره الشخص. العضو الجديد لا يرى رسائل الفريق السابقة له. إشعارات الموبايل عند إغلاق التطبيق تخص US57 وليست نتيجة مضمونة لاتصال Socket.IO.

<a id="notifications"></a>

## 13. مركز الإشعارات US55

`GET /notifications?filter=All&page=1&language=ar` يجمع إشعارات التقديمات والدعوات والفرق والمشاريع والبحث المحفوظ والأحداث المنفذة ذات الصلة. 20 في الصفحة، مرتبة بالأحدث، مع عدد غير المقروء وعرض `99+` عند الحاجة.

| العملية                     | الطلب                                                             |
| --------------------------- | ----------------------------------------------------------------- |
| غير المقروء فقط             | GET `/notifications?filter=Unread&page=1`                         |
| تغيير لغة العرض             | `language=ar` أو `en` أو `both`                                   |
| تعليم إشعار مقروء/غير مقروء | PUT `/notifications/:id/read-state` مع `{ "read":true }` أو false |
| تعليم الكل                  | PUT `/notifications/read-all`                                     |
| فتح الإشعار وتعليمه مقروءًا | POST `/notifications/:id/open`                                    |

خذ ID المركز كما أُعيد بالكامل، مثل `activity:...`، ولا تستبدله بمعرّف من قائمة قديمة بلا البادئة. فتح القائمة لا يعلّمها مقروءة. تعليم الكل يشمل غير المحمل في الصفحة. الهدف غير المتاح يرجع `available:false` مع بقاء الإشعار.

الاحتفاظ 90 يومًا. الحالة متزامنة على مستوى الحساب. تفضيلات البريد لا توقف سجل الإشعارات داخل التطبيق. **رسائل الشات لا تدخل جرس المركز**؛ لها عداد Messages منفصل.

المسارات القديمة `/notifications/activity` و`/notifications/projects` و`/notifications/team-invitations` ما زالت موجودة. المركز الموحد يعرض مصادرها وحالة قراءتها. تفضيلات البريد الحالية مستقلة:

| المسار GET/PUT                           | الحقول                                   |
| ---------------------------------------- | ---------------------------------------- |
| `/me/preferences/team-invitations`       | `teamInvitationEmails`                   |
| `/me/preferences/team-membership`        | `teamMembershipEmails`                   |
| `/me/preferences/projects`               | `projectUpdateEmails`                    |
| `/me/preferences/discovery-applications` | `applicationEmails`, `savedSearchEmails` |
| `/me/preferences/messaging`              | `readReceipts`، وهي ليست إعداد بريد      |

الميل يُرسل في الخلفية. قبول المهمة أو ظهور إشعار لا يضمن وصول Gmail إلى Inbox. التشغيل قد يستكمل مهام معلقة سابقة؛ لا يرسل رسالة اختبار افتراضية فقط لمجرد فتح السيرفر. أحداث الإدارة أو مشاهدة البروفايل غير المنفذة لا تُختلق في المركز.

<a id="walkthrough"></a>

## 14. سيناريو تجربة كامل بالترتيب

هذا المسار يستخدم حصة مشروعين منشورين للعميل بشكل مقصود. استخدم حسابات إضافية لاختبارات المنافسة والحدود. لا تنفّذ كل طلبات الكولكشن وراء بعضها تلقائيًا.

| الخطوة | الحساب        | ما تفعله وما تتحقق منه                                                       |
| ------ | ------------- | ---------------------------------------------------------------------------- |
| 1      | المشغّل       | شغّل DB، ثم db:check، ثم الباك، وافتح Swagger وFE                            |
| 2      | D1 وD2 وC1    | Register لكل حساب ثم تفعيل البريد ثم Login                                   |
| 3      | D1 وD2        | اقرأ skills/countries وأكمل البروفايلين                                      |
| 4      | D1            | أضف Portfolio، عدله، وافتح العرض العام؛ اترك الحذف لاختبار مستقل             |
| 5      | C1            | احفظ بروفايل العميل                                                          |
| 6      | D1            | أنشئ فريقًا؛ تحقق أنه Inactive بعضو واحد                                     |
| 7      | D1 ثم D2      | أرسل دعوة انضمام للفريق ثم اقبلها بـD2؛ تحقق أنه Active                      |
| 8      | D1 وD2        | افتح شات الفريق في FE وأرسل رسائل داخلية                                     |
| 9      | C1            | أنشئ Draft للمشروع A، اختبر خصوصيته، ثم انشره كـEither                       |
| 10     | زائر/مسجل     | جرّب تفاصيل المشروع والبحث والفلاتر والترتيب والاقتراحات                     |
| 11     | D1            | احفظ بحثًا؛ تحقق من قائمة الحفظ، دون انتظار تنبيه فوري                       |
| 12     | D1            | جرّب تقديمًا فرديًا على A، ثم اسحبه إن أردت متابعة مسار الفريق               |
| 13     | قائد الفريق   | قدّم الفريق على A باختيار D1 وD2                                             |
| 14     | C1            | راجع التقديم ثم اقبله؛ احفظ conversationId وتحقق من In Progress              |
| 15     | C1 وD1 وD2    | افتح محادثة المشروع، اختبر الرسائل والقراءة والبحث؛ قارنها بشات الفريق الخاص |
| 16     | المشاركون     | جرّب المرفقات بعد تجهيز ClamAV/S3، ثم التنزيل والصلاحيات                     |
| 17     | C1            | انشر المشروع B؛ هذه حصة النشر الثانية للحساب في هذا السيناريو                |
| 18     | D1 ثم C1      | قدّم فرديًا على B ثم ارفضه بالعميل؛ تحقق من منع إعادة التقديم                |
| 19     | C1            | أرسل دعوة مباشرة لنفس المطور على B؛ الرفض السابق لا يمنع الدعوة              |
| 20     | D1            | اقبل الدعوة؛ تحقق من بدء B وظهور محادثة جديدة                                |
| 21     | الحسابات      | افتح مركز الإشعارات واختبر read/unread/mark all وعزل عداد الشات              |
| 22     | C1            | بعد انتهاء تجربة الإرسال، أغلق A وB وتحقق من القراءة فقط                     |
| 23     | أعضاء الفريق  | اختبر إزالة/مغادرة/نقل قيادة بعد مراجعة موانع الإدارة                        |
| 24     | القائد الحالي | جرّب فك الفريق فقط عندما تنتهي حاجتك إليه وتُرفع الموانع                     |
| 25     | حساب مخصص     | غيّر كلمة مروره، جرّب الاستعادة وLogout، ثم الحذف النهائي آخر شيء            |

للاختبارات المتعارضة استخدم فروعًا مستقلة: Decline مقابل Accept، أو Cancelled مقابل Completed، أو فرد مقابل فريق. قبول طرف يمنع قبول المنافس على نفس المشروع، وهذا نجاح لقواعد العمل وليس خطأ في الاختبار.

<a id="limits"></a>

## 15. الحدود المهمة

| المجال                              | الحد أو القاعدة                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| كلمة المرور                         | 8 أحرف على الأقل مع كبير/صغير/رقم؛ حتى 72 بايت UTF-8                                 |
| توكن الوصول والجلسة                 | access 15 دقيقة؛ حد الجلسة 7 أيام مع تدوير refresh                                   |
| التفعيل والاستعادة                  | تفعيل 24 ساعة؛ reset ساعة؛ استخدام نهائي واحد                                        |
| إعادة إرسال البريد                  | cooldown 60 ثانية، وحدود الساعة موضحة برد الـAPI                                     |
| مهارات البروفايل / تقنيات Portfolio | 1–20 / 1–10، نشطة وغير مكررة                                                         |
| صور البروفايل والـPortfolio         | 2 MiB للصورة، حتى 5 صور للعنصر                                                       |
| Portfolio المطور أو الفريق          | 20 عنصرًا                                                                            |
| الفريق                              | 10 أعضاء شامل القائد، و3 فرق يقودها الحساب كحد أقصى                                  |
| دعوات الانضمام للفريق               | 10 Pending، و14 يومًا صلاحية، و7 أيام بعد Decline لنفس الزوج                         |
| مشروعات Client                      | 10 Drafts ومرتا نشر طوال عمر الحساب؛ الإغلاق لا يعيد الحصة                           |
| التقديمات Pending                   | 5 للفرد، و3 للفريق                                                                   |
| المشروعات الجارية                   | حتى 3 لكل مطور، مع احتساب المشاركات التاريخية المطلوبة حتى الإغلاق                   |
| مشاركو الفريق في مشروع              | 2–10 مؤهلين، والقائد ليس مطلوبًا ضمنهم                                               |
| الدعوات المباشرة للمشروع            | 10 Pending لكل مشروع، وصلاحية 14 يومًا                                               |
| ملفات المشروع أو رسالة الشات        | 5 ملفات؛ كل ملف حتى 10 MiB وغير فارغ                                                 |
| مساحة مرفقات المحادثة               | افتراضيًا 500 MiB شاملة المعاينات                                                    |
| النصوص في الشات                     | 1–2000 حرف؛ 20 رسالة/دقيقة/مستخدم/محادثة                                             |
| البحث المحفوظ                       | 10 أبحاث؛ تنبيه يومي افتراضيًا 09:00 القاهرة                                         |
| البحث في الشات                      | 2–100 حرف؛ 30 بحثًا/دقيقة/مستخدم؛ 20 نتيجة للصفحة                                    |
| القوائم                             | البحث والتقديمات والمشاريع والدعوات المباشرة 10؛ المحادثات والإشعارات 20؛ الرسائل 30 |
| الإشعارات                           | الاحتفاظ 90 يومًا؛ العداد يعرض 99+ مع العدد الفعلي في الرد                           |

<a id="troubleshooting"></a>

## 16. حل الأخطاء الشائعة

| المشكلة                                   | ما تراجعه                                                                                                  |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ECONNREFUSED` أو Failed to fetch         | الباك شغال؟ العنوان والبورت صحيحان؟ استخدم HTTP بدل file:// للواجهة                                        |
| MongoDB لا يتصل                           | شغّل القاعدة الصحيحة وراجع DB_URI ثم `npm run db:check`                                                    |
| `APPLICATION_TRANSACTIONS_REQUIRED`       | الاتصال Standalone؛ تحتاج Replica Set صحيحة، لا مجرد تشغيل قاعدة أخرى على بورت مختلف                       |
| `401` / `SESSION_INVALID`                 | استعمل access token الصحيح؛ حدّث بأحدث refresh token أو أعد Login                                          |
| Refresh توقف بعد نجاحه مرة                | غالبًا أُعيد استخدام توكن refresh قديم؛ احفظ القيمة الجديدة                                                |
| `EMAIL_NOT_VERIFIED`                      | افتح أحدث رابط تفعيل أو استخدم Resend بعد انتهاء المهلة                                                    |
| البريد لا يصل رغم نجاح الطلب              | راجع البريد/Spam وGmail App Password وإعدادات المرسل وسجلات الخلفية؛ الرد قد يكون محايدًا أو المهمة queued |
| رابط البريد يفتح عنوانًا غير صحيح         | راجع APP_URL للباك، وFRONTEND_URL لروابط التطبيق؛ اطلب رسالة جديدة بعد تعديل الإعداد                       |
| `403` في تعديل/رد/قبول                    | الحساب أو الدور أو ملكية المورد غير مناسبة؛ راجع D1/D2/C1 والقائد الحالي والحالة                           |
| `APPLICATION_PROFILE_REQUIRED`            | أكمل بروفايل المطور أولًا                                                                                  |
| `SKILL_INVALID` في technologies أو skills | خذ ID نشطًا من GET /skills، أرسله كمصفوفة بلا تكرار؛ مثل `["nestjs","mongodb"]`                            |
| `409` بعد تعديل مشروع                     | اقرأ أحدث revision وأعد التعديل بعد مراجعة الحالة الجديدة                                                  |
| `409` بعد قبول/رفض/سحب                    | أول قرار سبق وحُفظ؛ افتح المورد الحالي بدل إعادة إجراء معاكس                                               |
| نفدت حصة نشر Client                       | الحد الحالي مرتا نشر طوال عمر الحساب؛ حذف Draft أو إغلاق منشور لا يعيد الحصة                               |
| الفريق لا يظهر في البحث                   | تأكد من live وActive وعضوين على الأقل                                                                      |
| لا توجد محادثة مشروع                      | تحتاج قبول تقديم أو دعوة أولًا، مع دخول أحد المشاركين المختارين                                            |
| السوكت لا يتصل                            | استخدم Socket.IO على `/realtime`، وaccessToken في auth، وعنوان الباك وأصل الواجهة الصحيحين                 |
| الرسالة Sent ولا تصبح Delivered/Read      | افتح الحساب المستلم؛ يحتاج تأكيد جهازه، وRead يحتاج العرض الفعلي وإعدادات القراءة                          |
| رسالة جديدة تتعارض مع requestId           | امسح chat_request_id لرسالة جديدة؛ احتفظ به فقط لنفس المحتوى عند Retry                                     |
| رفع الملفات `503`                         | ClamAV جاهز؟ التخزين الخاص متحقق؟ العلامة المناسبة مفعلة؟ لا تتجاوز الفحص                                  |
| رفع صورة بروفايل يفشل                     | راجع حد 2 MiB والنوع الحقيقي للصورة وإعدادات S3؛ صور البروفايل تختلف عن ملفات الشات                        |
| تنزيل مرفق من رابط عادي يعطي 401          | الرابط يحتاج Authorization؛ استخدم Postman أو fetch في الواجهة ثم Blob                                     |
| `429`                                     | انتظر `retryAfterSeconds` إن أعيد، وراجع حد العملية بدل تكرارها سريعًا                                     |
| لا يظهر تنبيه Saved Search فورًا          | التشغيل يومي والنتائج الأولية baseline؛ راجع الوقت والمنطقة ووجود مطابقات جديدة                            |
| بورت FE مستخدم                            | افتح السيرفر الجاري أو أوقف نسخته السابقة؛ لا تشغّل نسختين على 5500                                        |

رد التحقق عادة يحتوي `code` و`message.en/ar`، وقد يحتوي `errors` بكل `field` وسببها. اعتمد على **الكود والحقل** وليس statusCode وحده. لا تغيّر بيانات قاعدة التطبيق يدويًا لتجاوز الحالة أثناء تجربة مسار طبيعي.

<a id="verification"></a>

## 17. التحقق والإيقاف والتشغيل للإنتاج

### 17.1 التحقق من المشروع

```powershell
cd E:\DEVSYNC\dev-sync
npm run build
npm run lint
npm test
npm run test:e2e
```

آخر تحقق مسجل لدفعة US46–US55 نجح فيه **426 Unit + 364 E2E = 790 اختبارًا**، مع بناء وLint وفحص استيراد فعلي بـNode. الرقم وصف للتحقق المسجل، وقد يزيد مع إضافة اختبارات لاحقًا.

الاختبارات تستخدم قواعد بيانات معزولة وSMTP/S3 بدائل اختبار. لا تحمّل `.env` الحقيقي ولا ترسل Gmail أو تعدّل AWS. الفاحص الحقيقي والتخزين الخاص يحتاجان تجربة تشغيل حية بعد تجهيزهما؛ لا تعتبر Scanner double في الاختبار خدمة حماية للإنتاج.

لتشخيص مشكلة import وقت التشغيل بعد نجاح TypeScript، يمكن فحص تحميل الموديول المبني:

```powershell
node --input-type=module -e "await import('./dist/app.module.js'); console.log('ESM import OK')"
```

هذا فحص تحميل للكود؛ لا يغني عن تشغيل السيرفر واختبار اتصاله بالقاعدة والخدمات.

### 17.2 الإيقاف والتشغيل التالي

- أوقف الباك وسيرفر FE بـCtrl+C في الـTerminal الخاص بكل منهما.
- لإيقاف Replica التطوير: `npm run dev:db:stop` من الباك. البيانات تبقى في `.local/dev-mongo-rs`.
- لإيقاف ClamAV: `docker compose -f compose.clamav.yml stop`.
- عند الرجوع، شغّل الخدمات المطلوبة ثم الباك ثم FE. لا تكرر النقل الأولي للبيانات.

### 17.3 إعداد إنتاج

البناء والتشغيل متاحان بـ`npm run build` ثم `npm run start:prod`. استخدم إعدادات إنتاج مستقلة وقاعدة Replica Set مناسبة، واضبط `NODE_ENV=production` و`APP_URL` و`FRONTEND_URL` على عناوين HTTPS الصحيحة وأسرار توقيع مستقلة قوية. خدمة Replica المحلية وواجهة FE التجريبية أدوات تطوير وليستا نشر الإنتاج.

راجع حفظ اتصال Socket.IO عبر الـproxy، وخصوصية S3 وCDN، وتوفر ClamAV، ومهام الخلفية. عند تشغيل أكثر من نسخة باك يلزم إعداد توزيع مشترك لأحداث السوكت. بيانات Observe تساعد في تشخيص أخطاء وأداء الإنتاج بدل الاعتماد على قراءة الكود فقط.

<a id="references"></a>

## 18. روابط الأدلة التفصيلية

| الملف                                                                | التفاصيل                                       |
| -------------------------------------------------------------------- | ---------------------------------------------- |
| [README](../README.md)                                               | إعدادات وهوية الحسابات والجلسات وتاريخ الدفعات |
| [تحضير البروفايلات](profile-preparation.md)                          | الحدود وكتالوج المهارات والتحضير               |
| [بروفايل المطور](developer-profiles.md)                              | US10–US12 والصور والـPortfolio                 |
| [S3 Service](s3-service.md)                                          | إعدادات التخزين وخدمات الملفات                 |
| [التعاون US13–US20](collaboration-us13-us20.md)                      | التعديل والحذف والعميل والفرق ودعوات الانضمام  |
| [الفرق والمشاريع US21–US28](team-lifecycle-projects-us21-us28.md)    | إدارة الفريق وحصة النشر والمسودات              |
| [المشاريع والبحث US29–US37](projects-search-us29-us37.md)            | التعديل والإغلاق والفحص وخصوصية الملفات والبحث |
| [التقديمات والاكتشاف US38–US45](applications-discovery-us38-us45.md) | Transactions والتقديمات والبحث المحفوظ         |
| [الدعوات والشات US46–US55](messaging-invitations-us46-us55.md)       | عقد Socket.IO والخصوصية والملفات والإشعارات    |
| [كولكشن Postman](../postman/DevSync.postman_collection.json)         | أمثلة الطلبات لكل المسارات                     |
| `E:\DEVSYNC\FE\README.md`                                            | تشغيل الواجهة المستقلة خارج مستودع الباك       |

<a id="api-index"></a>

## 19. فهرس كل مسارات HTTP

الفهرس التالي مأخوذ من Controllers الحالية. استخدم أقسام القصص أعلاه لمعرفة ترتيب التجربة والصلاحيات، وSwagger وشكل الطلب في Postman لتفاصيل كل حقل. مسارات صفحة Reset Password الثلاثة موضوعة منفصلة عن عمليات JSON.

<!-- API_INDEX_START -->

### عمليات HTTP الموثقة وعددها 183

| الطريقة | المسار | الوحدة |
| --- | --- | --- |
| GET | `/` | App |
| GET | `/admin/cases` | Moderation |
| POST | `/admin/cases/:id/claim` | Moderation |
| POST | `/admin/cases/:id/dispute-decision` | Disputes |
| GET | `/admin/cases/:id/evidence/:fileId` | Moderation |
| GET | `/admin/cases/:id/project-chat` | Disputes |
| POST | `/admin/cases/:id/report-decision` | Moderation |
| GET | `/admin/cases/:id/reports` | Moderation |
| POST | `/admin/cases/:id/request-information` | Disputes |
| POST | `/admin/cases/:id/verification-decision` | Moderation |
| GET | `/admin/settings` | Governance |
| PUT | `/admin/settings/:key` | Governance |
| GET | `/admin/settings/:key/history` | Governance |
| POST | `/admin/settings/:key/preview` | Governance |
| POST | `/admin/settings/:key/restore` | Governance |
| GET | `/admin/users` | AdminUsers |
| GET | `/admin/users/:id` | AdminUsers |
| POST | `/admin/users/:id/reactivate` | AdminUsers |
| POST | `/admin/users/:id/suspend` | AdminUsers |
| GET | `/admin/users/:id/suspension-impact` | AdminUsers |
| GET | `/applications/:id` | Applications |
| POST | `/applications/:id/accept` | Applications |
| POST | `/applications/:id/reject` | Applications |
| POST | `/applications/:id/withdraw` | Applications |
| GET | `/applications/me` | Applications |
| DELETE | `/auth/account` | Account |
| POST | `/auth/change-password` | Password |
| GET | `/auth/delete-account/eligibility` | Account |
| POST | `/auth/forgot-password` | Password |
| POST | `/auth/google` | GoogleAuth |
| POST | `/auth/google/complete-registration` | GoogleAuth |
| POST | `/auth/login` | Session |
| POST | `/auth/logout` | Session |
| GET | `/auth/me` | Session |
| POST | `/auth/refresh` | Session |
| POST | `/auth/register` | Auth |
| POST | `/auth/resend-verification` | Account |
| GET | `/auth/reset-password` | Password |
| POST | `/auth/reset-password` | Password |
| POST | `/auth/two-factor/verify` | Session |
| GET | `/auth/verify-email` | Auth |
| GET | `/clients/:id/profile` | Clients |
| GET | `/clients/me/profile` | Clients |
| PUT | `/clients/me/profile` | Clients |
| GET | `/configuration` | RuntimeConfiguration |
| GET | `/conversations` | Chat |
| GET | `/conversations/:id` | Applications |
| POST | `/conversations/:id/delivered` | Chat |
| GET | `/conversations/:id/messages` | Chat |
| POST | `/conversations/:id/messages` | Chat |
| GET | `/conversations/:id/messages/:messageId/files/:fileId` | Chat |
| GET | `/conversations/:id/messages/:messageId/info` | Chat |
| POST | `/conversations/:id/read` | Chat |
| GET | `/countries` | Skills |
| GET | `/developers/:id/portfolio/:itemId` | Profiles |
| GET | `/developers/:id/profile` | Profiles |
| PATCH | `/developers/me/availability` | Profiles |
| GET | `/developers/me/portfolio` | Profiles |
| POST | `/developers/me/portfolio` | Profiles |
| DELETE | `/developers/me/portfolio/:itemId` | Profiles |
| GET | `/developers/me/portfolio/:itemId` | Profiles |
| PUT | `/developers/me/portfolio/:itemId` | Profiles |
| GET | `/developers/me/profile` | Profiles |
| PUT | `/developers/me/profile` | Profiles |
| GET | `/disputes/:id` | Disputes |
| POST | `/disputes/:id/reply` | Disputes |
| GET | `/me/moderation-decisions` | MyModeration |
| GET | `/me/preferences/discovery-applications` | Activity |
| PUT | `/me/preferences/discovery-applications` | Activity |
| GET | `/me/preferences/messaging` | Chat |
| PUT | `/me/preferences/messaging` | Chat |
| GET | `/me/preferences/notifications` | NotificationPreferences |
| PATCH | `/me/preferences/notifications` | NotificationPreferences |
| GET | `/me/preferences/notifications/email-status` | NotificationPreferences |
| POST | `/me/preferences/notifications/restore` | NotificationPreferences |
| POST | `/me/preferences/notifications/test-email` | NotificationPreferences |
| GET | `/me/preferences/projects` | ProjectNotifications |
| PUT | `/me/preferences/projects` | ProjectNotifications |
| GET | `/me/preferences/team-invitations` | Teams |
| PUT | `/me/preferences/team-invitations` | Teams |
| GET | `/me/preferences/team-membership` | TeamLifecycle |
| PUT | `/me/preferences/team-membership` | TeamLifecycle |
| GET | `/me/push-devices` | Push |
| POST | `/me/push-devices` | Push |
| DELETE | `/me/push-devices/:id` | Push |
| POST | `/me/push-devices/:id/presence` | Push |
| GET | `/me/push-devices/badge` | Push |
| GET | `/me/verification` | MyModeration |
| GET | `/messages/search` | Chat |
| GET | `/notifications` | NotificationCenter |
| POST | `/notifications/:id/open` | NotificationCenter |
| PUT | `/notifications/:id/read-state` | NotificationCenter |
| GET | `/notifications/activity` | Activity |
| PUT | `/notifications/activity/:id/read` | Activity |
| GET | `/notifications/email/unsubscribe` | NotificationEmail |
| POST | `/notifications/email/unsubscribe` | NotificationEmail |
| GET | `/notifications/projects` | ProjectNotifications |
| PUT | `/notifications/projects/:id/read` | ProjectNotifications |
| PUT | `/notifications/read-all` | NotificationCenter |
| GET | `/notifications/team-invitations` | Teams |
| PUT | `/notifications/team-invitations/:id/read` | Teams |
| GET | `/profile-views/:id` | ProfileViews |
| GET | `/project-invitations` | DirectInvitations |
| GET | `/project-invitations/:id` | DirectInvitations |
| POST | `/project-invitations/:id/respond` | DirectInvitations |
| GET | `/project-invitations/options` | DirectInvitations |
| GET | `/projects` | Projects |
| DELETE | `/projects/:id` | Projects |
| GET | `/projects/:id` | Projects |
| PUT | `/projects/:id` | Projects |
| GET | `/projects/:id/application-eligibility` | Applications |
| GET | `/projects/:id/applications` | Applications |
| POST | `/projects/:id/applications/individual` | Applications |
| POST | `/projects/:id/applications/team` | Applications |
| POST | `/projects/:id/close` | Projects |
| POST | `/projects/:id/disputes` | Disputes |
| GET | `/projects/:id/files/:fileId` | Projects |
| GET | `/projects/:id/invitations` | DirectInvitations |
| POST | `/projects/:id/invitations` | DirectInvitations |
| POST | `/projects/:id/publish` | Projects |
| GET | `/projects/:id/publish-eligibility` | Projects |
| POST | `/projects/drafts` | Projects |
| POST | `/projects/files/validate` | Projects |
| GET | `/projects/me` | Projects |
| POST | `/projects/publish` | Projects |
| POST | `/reports` | Reports |
| GET | `/reports/me` | Reports |
| GET | `/saved-searches` | SavedSearch |
| POST | `/saved-searches` | SavedSearch |
| DELETE | `/saved-searches/:id` | SavedSearch |
| PATCH | `/saved-searches/:id/alerts` | SavedSearch |
| GET | `/saved-searches/:id/open` | SavedSearch |
| GET | `/search` | Search |
| GET | `/search/options` | Search |
| GET | `/search/suggestions` | Suggestions |
| GET | `/skills` | Skills |
| GET | `/team-invitations` | Teams |
| GET | `/team-invitations/:id` | Teams |
| POST | `/team-invitations/:id/respond` | Teams |
| POST | `/teams` | Teams |
| DELETE | `/teams/:id` | TeamLifecycle |
| GET | `/teams/:id` | Teams |
| PUT | `/teams/:id` | Teams |
| GET | `/teams/:id/invitations` | Teams |
| POST | `/teams/:id/invitations` | Teams |
| GET | `/teams/:id/invite-candidates` | Teams |
| POST | `/teams/:id/leadership` | TeamLifecycle |
| POST | `/teams/:id/leave` | TeamLifecycle |
| GET | `/teams/:id/management/eligibility` | TeamLifecycle |
| DELETE | `/teams/:id/members/:memberId` | TeamLifecycle |
| GET | `/teams/:id/portfolio` | TeamLifecycle |
| POST | `/teams/:id/portfolio` | TeamLifecycle |
| DELETE | `/teams/:id/portfolio/:itemId` | TeamLifecycle |
| GET | `/teams/:id/portfolio/:itemId` | TeamLifecycle |
| PUT | `/teams/:id/portfolio/:itemId` | TeamLifecycle |
| GET | `/teams/:id/profile` | TeamPublic |
| GET | `/teams/:id/profile/portfolio/:itemId` | TeamPublic |
| GET | `/teams/me` | Teams |

| GET | `/projects/:id/matches` | Matching |
| POST | `/projects/:id/matches/refresh` | Matching |
| GET | `/projects/:id/matching-weights` | Matching |
| PUT | `/projects/:id/matching-weights` | Matching |
| POST | `/projects/:id/matching-weights/reset` | Matching |
| GET | `/me/recommended-projects` | Matching |
| GET | `/teams/:id/missing-skills/projects` | Matching |
| POST | `/teams/:id/missing-skills/analyze` | Matching |
| POST | `/matching/feedback` | Matching |
| GET | `/matching/hidden` | Matching |
| POST | `/matching/feedback/:id/remove` | Matching |
| POST | `/matching/signals` | Matching |
| GET | `/admin/matching/defaults` | Matching |
| PUT | `/admin/matching/defaults` | Matching |
| GET | `/admin/matching/statistics` | Matching |
| POST | `/me/verification/document` | VerificationRequests |
| DELETE | `/me/verification/document/:id` | VerificationRequests |
| POST | `/me/verification` | VerificationRequests |
| POST | `/me/verification/:id/cancel` | VerificationRequests |
| GET | `/me/security/two-factor` | TwoFactorManagement |
| POST | `/me/security/two-factor/setup` | TwoFactorManagement |
| POST | `/me/security/two-factor/verify-setup` | TwoFactorManagement |
| POST | `/me/security/two-factor/complete-setup` | TwoFactorManagement |
| POST | `/me/security/two-factor/disable` | TwoFactorManagement |
| POST | `/me/security/two-factor/recovery-codes` | TwoFactorManagement |

### صفحة Reset Password وملفاتها وعددها 3

| الطريقة | المسار | الوحدة |
| --- | --- | --- |
| GET | `/reset-password` | PasswordResetPage |
| GET | `/reset-password/app.js` | PasswordResetPage |
| GET | `/reset-password/styles.css` | PasswordResetPage |

طلبات Socket.IO ليست مسارات HTTP مستقلة في هذا الفهرس؛ راجع جدول الأحداث في قسم الشات.

<!-- API_INDEX_END -->

<a id="notifications-administration"></a>

## 20. الإشعارات والإدارة US56–US65

دليل الدفعة الكامل: [notifications-administration-us56-us65.md](notifications-administration-us56-us65.md). يتضمن المتغيرات الجديدة، تجهيز Firebase وAPNs، إنشاء Admin بأمر محلي صريح، وسياسة الأدلة الخاصة. الإعداد الحالي يعطّل Firebase وملفات الأدلة حتى تجهز الخدمات الحقيقية؛ لا يحتاج تشغيل بقية المشروع إلى بيانات Firebase.

| القصة | ترتيب التجربة |
| --- | --- |
| US56 | عدّل تفضيلات الإيميل، أنشئ حدثًا من حساب آخر، تابع الإرسال الخلفي، ثم جرّب رابط إلغاء النوع من الإيميل. رسالة الاختبار الحقيقية من إعدادات الإشعارات مرة في الساعة. |
| US57 | بعد تجهيز Firebase، سجّل installationId وFCM token للموبايل. جرّب أكثر من جهاز، heartbeat المحادثة، الخروج، وعداد badge. لا تُعد Push acknowledgement للرسالة. |
| US58 | افتح بروفايلًا مؤهلًا من Client نشط غير مرتبط بصاحبه؛ اقرأ مركز إشعارات صاحب البروفايل. تكرار نفس الزيارة خلال7 أيام لا يولد إشعارًا آخر. |
| US59 | GET ثم PATCH `/me/preferences/notifications`؛ جرّب اللغة وtimeZone وساعات الهدوء والمعاينة وإيصالات القراءة، وتحقق من بقاء opt-outs القديمة. |
| US60 | Admin يستلم قضية Verification موجودة ثم يقرر بالمراجعة الحالية. GET `/me/verification` لصاحب الطلب. إنشاء الطلب ومستنداته ينتظر US71. |
| US61 | بلاغ من مستخدم نشط عن محتوى يراه ولا يملكه؛ ثم GET `/reports/me`. الملفات التي تدخل الدليل تحتاج تخزينًا خاصًا. |
| US62 | Admin يفتح queue ويستلم البلاغ، ويستخدم revision الذي رجع له عند إصدار القرار. تحقق من إخفاء الملاحظات الداخلية وهوية المبلّغ. |
| US63 | افتح نزاعًا من طرف فعلي لمشروع جارٍ، اطلب معلومات من Admin، رد من الطرف المطلوب، ثم استلم مجددًا وخذ revision الحديث للقرار. لا تعيد فتح مشروع مغلق. |
| US64 | معاينة الأثر أولًا، ثم تعليق حساب اختبار. تحقق من بقاء الدخول وقراءة الحساب والتفضيلات، ومنع الكتابة. حدّث revision قبل إعادة التفعيل. |
| US65 | اقرأ `/configuration` و`/admin/settings`، عاين تغييرًا، ثم احفظ بسبب ورقم إصدار وتأكيد. تحقق من الأثر الفعلي وسجل التعديلات. |

متغيرات Postman الإضافية تشمل `admin_access_token`, `moderation_user_id`, `user_revision`, `case_id`, `case_revision`, `dispute_id`, `settings_version` وبيانات جهاز الموبايل. `confirm_admin_action` يبدأ `false`. لا ترسل كل الطلبات كـRunner؛ اختر سيناريوًا وحسابات الاختبار المناسبة. الطلبات قد ترسل Gmail أو تغيّر حسابًا أو تزيل محتوى حقيقيًا.

الأرقام في فصول الدفعات السابقة افتراضياتها الأصلية. بعد US65 اقرأ الحدود الحالية من `/configuration`؛ لا تعتمد على رقم مكتوب داخل مثال قديم. رسائل طلب التقديم المرفوض أصبحت تدعم إيميلًا عامًا في US56، مع بقاء السبب الخاص داخل التطبيق فقط. مشاريع Client المفتوحة تُحجب أثناء تعليق حسابه، وأعضاء طلب الفريق المعلّقون يظلون في الطلب حتى لو تعذر قبولهم مؤقتًا.

الاختبارات الآلية تستخدم قواعد وموفري SMTP/S3/FCM معزولين. الاختبار على أجهزة الموبايل الحقيقية وتأكيد خصوصية prefix في S3 وتشغيل ClamAV مسؤوليات إعداد التشغيل الموضحة في دليل الدفعة؛ نجاح الاختبارات المعزولة لا يعني أن هذه الخدمات أُعدت على حسابك.

متابعة US56–US65: النزاع يحتفظ بجولات طلب المعلومات السابقة وردودها ومراجع ملفاتها، ويستبعد فترة الانتظار مرة واحدة فقط من مهلة المراجعة. استخدم `information_round_id` في Postman؛ يتخزن من طلب المعلومات أو قراءة النزاع، ويرفض السيرفر الرد الخاص بجولة قديمة. إعدادات الإدارة تعرض أسماء عربية وإنجليزية واسم المسؤول في السجل وتعارض الحفظ. حظر إيميل الإشعارات مرتبط ببصمة العنوان؛ العنوان الجديد المؤكد لا يرث حظر السابق. تفاصيل التوافق والسلوك في [دليل الإشعارات والإدارة](notifications-administration-us56-us65.md).

شغّل `npm run services:check` لمعرفة حالة ClamAV ووجود إعدادات Firebase وأعلام التخزين الخاص دون إرسال أو رفع. النتيجة المحلية الحالية: ClamAV غير متاح، وFirebase غير مجهز، والتخزين الخاص لم تُتحقق سياسته. راجع إعداد الخدمات في دليل الدفعة قبل تفعيلها. تقديم طلب التوثيق المهني اكتمل في US71؛ راجع فصل الدفعة التالية.


<a id="matching-security"></a>

## 21. المطابقة والتوثيق والتحقق بخطوتين US66–US72

دليل الدفعة: [matching-verification-security-us66-us72.md](matching-verification-security-us66-us72.md). استخدم نفس كولكشن Postman؛ طلبات الدفعة تبدأ بـ`US66-72 |`.

- US66: بحساب Client، انشر مشروعًا بمهارات مطلوبة، ثم افتح `/projects/:id/matches`. انتظر Preparing ثم أعد القراءة. جرّب الشرح والتوفر وتغيير إعداد الظهور للمطور.
- US67: اقرأ أوزان المشروع وrevision، وطبّق مجموع100 بخطوات5 مع requiredSkills>=30. جرّب تعارض حفظ ثم إعادة الضبط، وافتراضيات الإدارة.
- US68: بحساب Developer مكتمل، افتح `/me/recommended-projects`. للقائد أضف teamId. تحقق من استبعاد الطلبات السابقة والدعوات المعلقة وإغلاق المشروع.
- US69: كقائد فريق غير ممتلئ، اختر مشروعًا أو1–5 مهارات عبر `/teams/:id/missing-skills/analyze`، ثم استخدم دعوة الفريق الحالية.
- US70: استخدم exposureId من عنصر عُرض لك، وأرسل Good أوBad إلى `/matching/feedback`. جرّب Undo خلال10 ثوانٍ وHidden matches، ومرر matchingExposureId في الدعوة أو التقديم لقياس التحويل الفعلي.
- US71: جهز ClamAV وS3 الخاص، ثم ارفع إثباتًا مهنيًا عبر `/me/verification/document`. أرسل uploadId والاسم والموافقة إلى `/me/verification` بمعرف طلب ثابت. جرّب الحالة والإلغاء قبل استلام الإداري والقرار من US60.
- US72: افتح `/me/security/two-factor`، وأكد الهوية وابدأ setup، وامسح QR بتطبيق المصادقة، ثم verify-setup. احفظ رموز الاسترداد قبل complete-setup. جرّب الدخول بكود واسترداد، وإعادة توليد الرموز والإيقاف.

المستند المقبول إثبات مهني فقط؛ نوع الشارة ليس تحقق هوية. الحساب المعلق يستطيع إدارة 2FA مع استمرار قيوده الأخرى. لا تُشارك أسرار QR ورموز الاسترداد في Postman أو Git. لا تُفعّل أعلام الملفات الخاصة قبل التحقق من سياسات S3. ما زالت اختبارات الخدمات الفعلية منفصلة عن اختبارات التطبيق المعزولة.
