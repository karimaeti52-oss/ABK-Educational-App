# Midad Media Worker (`cloudflare-worker`)

Worker وسيط آمن لربط تطبيق **مداد التعليمية** ولوحة الإدارة بـ **Backblaze B2 (S3-compatible API)** كمزوّد التخزين الوحيد لجميع عمليات الرفع والتعديل والحذف والروابط الموقعة، مع دعم اختياري انتقالي **للقراءة فقط (Read-Only)** لمسارات `/files/*` القديمة عبر ربط `LEGACY_R2_READONLY_BUCKET`.

## نقطة الدخول وسبب رسالة `Hello world` سابقاً
- نقطة الدخول الفعلية المحددة في `cloudflare-worker/wrangler.toml` هي `src/index.js` (وليس أي قالب افتراضي).
- ظهور `"Hello world"` على رابط Worker المنشور يحدث فقط عندما يكون Worker على Cloudflare ما يزال يستخدم القالب الافتراضي الابتدائي قبل نشر `cloudflare-worker/src/index.js` إليه.

## المزايا المنفذة
- **Backblaze B2 هو المزود الوحيد لكل عمليات التخزين الجديدة (S3 API + AWS SigV4 عبر WebCrypto)**:
  - توقيع كل طلبات S3 (`ListObjectsV2`, `PutObject`, `GetObject`, `HeadObject`, `DeleteObject`, `CreateMultipartUpload`, `UploadPart`, `CompleteMultipartUpload`, `AbortMultipartUpload`) وروابط القراءة المؤقتة (`Presigned GET URL`) بترميز RFC 3986 صارم ومتوافق تماماً مع بيئة Cloudflare Workers.
  - الإبقاء على Bucket الخاص (`midad-edu-media-2026`) **Private** بالكامل، وتقييد القراءة بالطلاب/المشرفين المصادقين عبر Firebase ID Token مع فحص الحظر (`fail-closed`).
  - السماح بالقراءة العامة **فقط** لملفات الهوية المرفوعة صراحةً بـ `accessLevel = "public"` (مثل شعار المنصة في `branding`).
- **القراءة الانتقالية الاختيارية لملفات R2 القديمة (`LEGACY_R2_READONLY_BUCKET`)**:
  - إذا لم يُربط `LEGACY_R2_READONLY_BUCKET`، تُرجع طلبات `GET`/`HEAD /files/*` الحالة `410 R2_REMOVED`.
  - إذا رُبط `LEGACY_R2_READONLY_BUCKET` (اختيارياً داخل `wrangler.toml` أو لوحة Cloudflare)، يسمح Worker بـ `GET` و`HEAD` فقط على `/files/*` مع نفس قواعد المصادقة وفحص الحظر (`fail-closed`) ودعم `Range 206` وإرجاع الترويسة `X-Storage-Provider: r2-legacy-readonly`.
  - **ممنوع تماماً** الرفع أو التعديل أو الحذف أو Multipart عبر R2: أي طلب `POST`/`PUT`/`PATCH`/`DELETE` على `/files/*` يُرفض بالحالة `405 R2_READONLY`، وتُرفض أي قيمة `provider=r2` في `/upload` و`/multipart/*` و`/object` بالحالة `400 R2_REMOVED`.
  - يجب عدم تعديل أو حذف روابط `/files/*` القديمة في Firestore حتى تكتمل عملية نقل الملفات يدوياً إلى Backblaze B2.
- **مسارات Worker**:
  - فحص الجاهزية والتحقق والحصة: `/health`، `/b2/verify`، `/quota`، `/providers/status`
  - الرفع المباشر والمجزأ القابل للاستئناف (B2 فقط): `/upload`، `/multipart/init`، `/multipart/part`، `/multipart/complete`، `/multipart/abort`، `/object`
  - القراءة والبث الجزئي (Range 206) والروابط المؤقتة: `/b2/files/*`، `/b2/signed-url`، `/signed-url`، و`/files/*` (قراءة انتقالية فقط عند ربط `LEGACY_R2_READONLY_BUCKET`).

## الإعدادات والأسرار (دون أي مفاتيح في المستودع)
- **المتغيرات غير السرية في `wrangler.toml`**:
  - `B2_ENABLED = "true"`، `B2_BUCKET_NAME = "midad-edu-media-2026"`، `B2_ENDPOINT = "https://s3.us-east-005.backblazeb2.com"`، `B2_REGION = "us-east-005"`
- **الربط الاختياري للقراءة القديمة فقط** (معلّق افتراضياً في `wrangler.toml`):
  - `[[r2_buckets]]` مع `binding = "LEGACY_R2_READONLY_BUCKET"` و`bucket_name` الخاص بحاوية R2 القديمة.
- **الأسرار في Cloudflare Worker Secrets فقط** (`B2_KEY_ID`, `B2_APPLICATION_KEY`, واختيارياً `SUPER_ADMIN_EMAIL`): لا تُكتب مطلقاً في الكود أو Git أو لوحة الإدارة.

## التحقق والنشر اليدوي
1. تشغيل الاختبارات محلياً:
   - `node --test tests/worker.test.js`
2. نشر كود `cloudflare-worker/src/index.js` إلى Worker الفعلي الذي يحمل أسرار B2 مع الحفاظ على متغيرات لوحة Cloudflare:
   - `npx wrangler deploy --name abk-educational-app --keep-vars`
3. لا يُعد الاتصال الفعلي بـ Backblaze B2 ناجحاً بمجرد نجاح الاختبارات المحلية؛ يجب التحقق عبر `GET /b2/verify` على Worker المنشور بحساب `SUPER_ADMIN`.
