import {
  fetchFirestoreDocWithToken,
  resolveStaffAuthorization,
  verifyReaderNotBanned,
} from './auth.js';
import { createB2S3Client, diagnoseB2Config, hasB2Credentials } from './b2S3Client.js';
import {
  buildSafeObjectKey,
  getMaxBytesForKind,
  guessContentTypeFromKey,
  inferMediaDescriptor,
  isValidObjectKey,
  MAX_SINGLE_UPLOAD_BYTES,
  normalizeEnvLimits,
  parseHttpRangeHeader,
  PART_SIZE_BYTES,
  QUOTA_WARNING_RATIO,
} from './storageLimits.js';

const GIB = 1024 * 1024 * 1024;

let cachedLimits = null;
let cachedLimitsExpiresAt = 0;

function encodeObjectKeySegments(objectKey) {
  return objectKey
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function decodeObjectKeyFromPath(pathname, prefix) {
  const raw = pathname.slice(prefix.length).replace(/^\/+/, '');
  if (!raw) return '';
  return raw
    .split('/')
    .map((seg) => decodeURIComponent(seg))
    .join('/');
}

function parseAllowedOrigins(env) {
  return String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildCorsHeaders(request, env, allowPublicMedia = false) {
  const origin = request.headers.get('Origin');
  const allowed = parseAllowedOrigins(env);
  const headers = new Headers({
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Authorization, Content-Type, Range, X-File-Name, X-Folder, X-File-Size, X-Storage-Provider, X-Access-Level',
    'Access-Control-Expose-Headers':
      'Accept-Ranges, Content-Range, Content-Length, Content-Type, ETag, Cache-Control',
    'Access-Control-Max-Age': '86400',
  });

  if (origin) {
    const isAllowedPreviewOrigin =
      allowed.includes('https://abk-educational-app.pages.dev') &&
      /^https:\/\/[a-z0-9-]+\.abk-educational-app\.pages\.dev$/i.test(origin);
    if (allowed.includes(origin) || isAllowedPreviewOrigin) {
      headers.set('Access-Control-Allow-Origin', origin);
    } else if (allowPublicMedia && allowed.length === 0) {
      headers.set('Access-Control-Allow-Origin', origin);
    }
  }
  return headers;
}

function jsonResponse(data, status, request, env) {
  const headers = buildCorsHeaders(request, env, false);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(data), { status, headers });
}

function extractBearerToken(request) {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  return token || null;
}

function sanitizeErrorDetail(message, env) {
  let clean = String(message || '');
  const secrets = [env?.B2_KEY_ID, env?.B2_APPLICATION_KEY]
    .map((val) => String(val || '').trim())
    .filter((val) => val.length >= 6);
  for (const secret of secrets) {
    clean = clean.split(secret).join('[REDACTED]');
  }
  clean = clean
    .replace(/AWS4-HMAC-SHA256[^\r\n]*/gi, 'AWS4-HMAC-SHA256 [REDACTED]')
    .replace(/Signature=[a-f0-9]{16,}/gi, 'Signature=[REDACTED]')
    .replace(/Credential=[^,\s]+/gi, 'Credential=[REDACTED]');
  return clean;
}

function rejectInvalidProvider(rawValue, request, env) {
  const cleaned = rawValue === undefined || rawValue === null ? '' : String(rawValue).trim().toLowerCase();
  if (!cleaned || cleaned === 'b2') {
    return null;
  }
  if (cleaned === 'r2') {
    return jsonResponse(
      {
        error: 'تم إزالة Cloudflare R2 نهائياً. مزود التخزين الوحيد المعتمد هو Backblaze B2.',
        code: 'R2_REMOVED',
      },
      400,
      request,
      env
    );
  }
  return jsonResponse(
    {
      error: 'مزود التخزين غير صالح (المعتمد فقط: b2).',
      code: 'INVALID_STORAGE_PROVIDER',
    },
    400,
    request,
    env
  );
}

function extractB2KeyFromUrlOrParam(rawKey, rawUrl) {
  const cleanKey = String(rawKey || '').trim();
  if (cleanKey) return cleanKey;
  const cleanUrl = String(rawUrl || '').trim();
  if (!cleanUrl) return '';
  try {
    const parsed = new URL(cleanUrl);
    if (parsed.pathname.startsWith('/b2/files/')) {
      return decodeObjectKeyFromPath(parsed.pathname, '/b2/files/');
    }
    return '';
  } catch {
    return '';
  }
}

function resolveAccessLevelParam(rawValue, folder = '') {
  const normalized = String(rawValue || '').trim().toLowerCase();
  if (normalized === 'public') return 'public';
  if (normalized === 'private') return 'private';
  return String(folder || '').trim().toLowerCase() === 'branding' ? 'public' : 'private';
}

function buildPublicMediaUrl(origin, objectKey) {
  return `${origin}/b2/files/${encodeObjectKeySegments(objectKey)}`;
}

function isMissingMultipartSessionError(err) {
  if (err?.status === 404 || err?.s3Code === 'NoSuchUpload') return true;
  const msg = String(err?.message || '');
  return /not found|NoSuchUpload|aborted|expired|\(404\)/i.test(msg);
}

function storageErrorResponse(err, request, env, { allowSessionNotFound = false } = {}) {
  if (allowSessionNotFound && isMissingMultipartSessionError(err)) {
    return jsonResponse(
      {
        error: 'انتهت جلسة الرفع المجزأ أو لم تعد موجودة على الخادم. سيتم بدء جلسة جديدة تلقائياً.',
        code: 'UPLOAD_SESSION_NOT_FOUND',
      },
      404,
      request,
      env
    );
  }
  return jsonResponse(
    {
      error: 'تعذر تنفيذ العملية على خادم Backblaze B2 حالياً.',
      code: 'B2_UNAVAILABLE',
      detail: sanitizeErrorDetail(err?.message, env),
    },
    503,
    request,
    env
  );
}

async function resolveDynamicLimits(env, idToken, fetchImpl, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedLimits && now < cachedLimitsExpiresAt) {
    return cachedLimits;
  }
  let dynamicDoc = null;
  if (idToken) {
    try {
      dynamicDoc = await fetchFirestoreDocWithToken(env, idToken, 'platformConfig/main', fetchImpl);
    } catch {
      dynamicDoc = null;
    }
  }
  const normalized = normalizeEnvLimits(env, dynamicDoc);
  cachedLimits = normalized;
  cachedLimitsExpiresAt = now + 30_000;
  return normalized;
}

export function clearLimitsCacheForTests() {
  cachedLimits = null;
  cachedLimitsExpiresAt = 0;
}

function formatSizeMb(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

async function requireStaff(request, env, fetchImpl) {
  const idToken = extractBearerToken(request);
  if (!idToken) {
    return { ok: false, response: jsonResponse({ error: 'مطلوب تسجيل الدخول بحساب مشرف.' }, 401, request, env) };
  }
  try {
    const auth = await resolveStaffAuthorization(env, idToken, fetchImpl);
    if (!auth.authorized) {
      return {
        ok: false,
        response: jsonResponse({ error: 'هذا الحساب لا يملك صلاحية رفع أو إدارة الملفات.' }, 403, request, env),
      };
    }
    return { ok: true, idToken, auth };
  } catch (err) {
    return {
      ok: false,
      response: jsonResponse(
        { error: 'تعذر التحقق من جلسة المصادقة.', code: 'AUTH_INVALID', detail: sanitizeErrorDetail(err?.message, env) },
        401,
        request,
        env
      ),
    };
  }
}

async function checkReaderAccess(request, env, fetchImpl) {
  const bearerToken = extractBearerToken(request);
  if (!bearerToken) {
    return { hasToken: false, ok: true };
  }
  try {
    const reader = await verifyReaderNotBanned(env, bearerToken, fetchImpl);
    if (!reader.allowed) {
      return {
        hasToken: true,
        ok: false,
        response: jsonResponse({ error: 'حسابك موقوف أو محظور.' }, 403, request, env),
      };
    }
    return { hasToken: true, ok: true, reader };
  } catch (err) {
    const message = String(err?.message || '');
    const isServiceError =
      message.includes('Firestore REST error') ||
      message.includes('Failed to fetch Google SecureToken JWKS') ||
      err?.name === 'TypeError';
    if (isServiceError) {
      return {
        hasToken: true,
        ok: false,
        response: jsonResponse(
          { error: 'تعذر التحقق من حالة الحساب حالياً.', code: 'AUTH_CHECK_UNAVAILABLE' },
          503,
          request,
          env
        ),
      };
    }
    return {
      hasToken: true,
      ok: false,
      response: jsonResponse({ error: 'رمز الجلسة غير صالح أو منتهي الصلاحية.' }, 401, request, env),
    };
  }
}

async function handleB2MediaRead({ request, env, fetchImpl, path }) {
  const objectKey = decodeObjectKeyFromPath(path, '/b2/files/');
  if (!isValidObjectKey(objectKey)) {
    return jsonResponse({ error: 'مسار الملف غير صالح.' }, 400, request, env);
  }

  if (!hasB2Credentials(env)) {
    return jsonResponse(
      { error: 'خدمة Backblaze B2 غير مهيأة حالياً.', code: 'B2_NOT_CONFIGURED' },
      503,
      request,
      env
    );
  }

  const readMode = String(env?.READ_ACCESS_MODE || 'authenticated').trim().toLowerCase();
  const readerCheck = await checkReaderAccess(request, env, fetchImpl);
  if (!readerCheck.ok) {
    return readerCheck.response;
  }

  let headObj = null;
  let b2Client = null;
  try {
    b2Client = createB2S3Client(env, fetchImpl);
    headObj = await b2Client.headObject(objectKey);
  } catch (err) {
    return jsonResponse(
      {
        error: 'تعذر الوصول إلى ملف Backblaze B2.',
        code: 'B2_UNAVAILABLE',
        detail: sanitizeErrorDetail(err?.message, env),
      },
      503,
      request,
      env
    );
  }

  const isExplicitPublic =
    String(headObj?.customMetadata?.accessLevel || '').trim().toLowerCase() === 'public';

  if (readMode === 'authenticated' && !readerCheck.hasToken && !isExplicitPublic) {
    // Reject unauthenticated access uniformly with 401 whether key exists (private) or not,
    // preventing both unauthorized student media reads and key enumeration.
    return jsonResponse({ error: 'يرجى تسجيل الدخول لمشاهدة هذا الملف.' }, 401, request, env);
  }

  if (!headObj) {
    return jsonResponse({ error: 'الملف غير موجود في Backblaze B2.' }, 404, request, env);
  }

  const totalSize = Number(headObj.size || 0);
  const contentType = guessContentTypeFromKey(objectKey, headObj.httpMetadata?.contentType);
  const rangeHeader = request.headers.get('Range');
  const parsedRange = parseHttpRangeHeader(rangeHeader, totalSize);

  if (parsedRange.type === 'invalid' || parsedRange.type === 'unsatisfiable') {
    const headers = buildCorsHeaders(request, env, true);
    headers.set('Content-Range', `bytes */${totalSize}`);
    headers.set('Accept-Ranges', 'bytes');
    return new Response(null, { status: 416, headers });
  }

  const headers = buildCorsHeaders(request, env, true);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', isExplicitPublic ? 'public, max-age=3600' : 'private, no-store');
  if (headObj.httpEtag) {
    headers.set('ETag', headObj.httpEtag);
  } else if (headObj.etag) {
    headers.set('ETag', headObj.etag);
  }

  if (request.method === 'HEAD') {
    if (parsedRange.type === 'partial') {
      headers.set(
        'Content-Range',
        `bytes ${parsedRange.offset}-${parsedRange.end}/${parsedRange.totalSize}`
      );
      headers.set('Content-Length', String(parsedRange.length));
      return new Response(null, { status: 206, headers });
    }
    headers.set('Content-Length', String(totalSize));
    return new Response(null, { status: 200, headers });
  }

  const forwardedRange =
    parsedRange.type === 'partial' ? `bytes=${parsedRange.offset}-${parsedRange.end}` : null;
  const b2Response = await b2Client.getObject(objectKey, forwardedRange);
  if (!b2Response) {
    return jsonResponse({ error: 'الملف غير موجود في Backblaze B2.' }, 404, request, env);
  }
  if (b2Response.status === 416) {
    headers.set('Content-Range', `bytes */${totalSize}`);
    return new Response(null, { status: 416, headers });
  }
  if (!b2Response.ok) {
    await b2Response.body?.cancel?.().catch(() => {});
    return storageErrorResponse(
      new Error(`Backblaze B2 GetObject failed (${b2Response.status})`),
      request,
      env
    );
  }
  if (parsedRange.type === 'partial') {
    headers.set(
      'Content-Range',
      b2Response.headers.get('Content-Range') ||
        `bytes ${parsedRange.offset}-${parsedRange.end}/${parsedRange.totalSize}`
    );
    headers.set(
      'Content-Length',
      b2Response.headers.get('Content-Length') || String(parsedRange.length)
    );
    return new Response(b2Response.body, { status: 206, headers });
  }
  headers.set('Content-Length', b2Response.headers.get('Content-Length') || String(totalSize));
  return new Response(b2Response.body, { status: 200, headers });
}

function getLegacyReadOnlyR2Bucket(env) {
  const bucket = env?.LEGACY_R2_READONLY_BUCKET;
  if (!bucket || typeof bucket.head !== 'function' || typeof bucket.get !== 'function') {
    return null;
  }
  return bucket;
}

async function handleLegacyR2ReadOnly({ request, env, fetchImpl, path }) {
  const bucket = getLegacyReadOnlyR2Bucket(env);
  if (!bucket) {
    return jsonResponse(
      {
        error:
          'تم إيقاف Cloudflare R2 لعدم ربط LEGACY_R2_READONLY_BUCKET. الملفات المعتمدة متاحة عبر Backblaze B2 (/b2/files/*) أو روابط HTTPS الخارجية.',
        code: 'R2_REMOVED',
      },
      410,
      request,
      env
    );
  }

  let objectKey = '';
  try {
    objectKey = decodeObjectKeyFromPath(path, '/files/');
  } catch {
    return jsonResponse({ error: 'مسار الملف غير صالح.' }, 400, request, env);
  }
  if (!isValidObjectKey(objectKey)) {
    return jsonResponse({ error: 'مسار الملف غير صالح.' }, 400, request, env);
  }

  const readMode = String(env?.READ_ACCESS_MODE || 'authenticated').trim().toLowerCase();
  const readerCheck = await checkReaderAccess(request, env, fetchImpl);
  if (!readerCheck.ok) {
    return readerCheck.response;
  }

  let headObj = null;
  try {
    headObj = await bucket.head(objectKey);
  } catch (err) {
    return jsonResponse(
      {
        error: 'تعذر الوصول إلى ملف R2 القديم حالياً.',
        code: 'R2_LEGACY_UNAVAILABLE',
        detail: sanitizeErrorDetail(err?.message, env),
      },
      503,
      request,
      env
    );
  }

  const isExplicitPublic =
    String(headObj?.customMetadata?.accessLevel || '').trim().toLowerCase() === 'public';

  if (readMode === 'authenticated' && !readerCheck.hasToken && !isExplicitPublic) {
    // Uniform 401 prevents unauthorized student media reads and key enumeration.
    return jsonResponse({ error: 'يرجى تسجيل الدخول لمشاهدة هذا الملف.' }, 401, request, env);
  }

  if (!headObj) {
    return jsonResponse({ error: 'الملف غير موجود في أرشيف R2 القديم.' }, 404, request, env);
  }

  const totalSize = Number(headObj.size || 0);
  const contentType = guessContentTypeFromKey(objectKey, headObj.httpMetadata?.contentType);
  const rangeHeader = request.headers.get('Range');
  const parsedRange = parseHttpRangeHeader(rangeHeader, totalSize);

  if (parsedRange.type === 'invalid' || parsedRange.type === 'unsatisfiable') {
    const headers = buildCorsHeaders(request, env, true);
    headers.set('Content-Range', `bytes */${totalSize}`);
    headers.set('Accept-Ranges', 'bytes');
    return new Response(null, { status: 416, headers });
  }

  const headers = buildCorsHeaders(request, env, true);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', isExplicitPublic ? 'public, max-age=3600' : 'private, no-store');
  headers.set('X-Storage-Provider', 'r2-legacy-readonly');
  if (headObj.httpEtag) {
    headers.set('ETag', headObj.httpEtag);
  } else if (headObj.etag) {
    headers.set('ETag', headObj.etag);
  }

  if (request.method === 'HEAD') {
    if (parsedRange.type === 'partial') {
      headers.set(
        'Content-Range',
        `bytes ${parsedRange.offset}-${parsedRange.end}/${parsedRange.totalSize}`
      );
      headers.set('Content-Length', String(parsedRange.length));
      return new Response(null, { status: 206, headers });
    }
    headers.set('Content-Length', String(totalSize));
    return new Response(null, { status: 200, headers });
  }

  let r2Obj = null;
  try {
    r2Obj =
      parsedRange.type === 'partial'
        ? await bucket.get(objectKey, {
            range: { offset: parsedRange.offset, length: parsedRange.length },
          })
        : await bucket.get(objectKey);
  } catch (err) {
    return jsonResponse(
      {
        error: 'تعذر قراءة ملف R2 القديم حالياً.',
        code: 'R2_LEGACY_UNAVAILABLE',
        detail: sanitizeErrorDetail(err?.message, env),
      },
      503,
      request,
      env
    );
  }

  if (!r2Obj) {
    return jsonResponse({ error: 'الملف غير موجود في أرشيف R2 القديم.' }, 404, request, env);
  }

  if (parsedRange.type === 'partial') {
    headers.set(
      'Content-Range',
      `bytes ${parsedRange.offset}-${parsedRange.end}/${parsedRange.totalSize}`
    );
    headers.set('Content-Length', String(parsedRange.length));
    return new Response(r2Obj.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(totalSize));
  return new Response(r2Obj.body, { status: 200, headers });
}

export function createWorkerHandler({ fetchImpl = fetch } = {}) {
  return {
    async fetch(request, env) {
      try {
        const url = new URL(request.url);
        const path = url.pathname;
        const isLegacyR2Path = path.startsWith('/files/');
        const isLegacyR2Read =
          (request.method === 'GET' || request.method === 'HEAD') && isLegacyR2Path;
        const isB2Read =
          (request.method === 'GET' || request.method === 'HEAD') && path.startsWith('/b2/files/');
        const isMediaRead = isLegacyR2Read || isB2Read;

        if (request.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: buildCorsHeaders(request, env, isMediaRead || isLegacyR2Path),
          });
        }

        if (request.method === 'GET' && path === '/health') {
          const limits = normalizeEnvLimits(env);
          const b2Diag = diagnoseB2Config(env);
          const legacyR2ReadOnlyBound = Boolean(getLegacyReadOnlyR2Bucket(env));
          const b2VerificationState = !b2Diag.enabledFlag
            ? 'disabled'
            : !b2Diag.valid
              ? 'not_configured'
              : 'not_checked';
          return jsonResponse(
            {
              ok: true,
              // Preserved service identifier for existing GitHub Actions Worker verification guard.
              service: 'midad-r2-worker',
              provider: 'backblaze-b2',
              primaryProvider: 'b2',
              readAccessMode: String(env?.READ_ACCESS_MODE || 'authenticated').trim().toLowerCase(),
              b2Bound: limits.b2CredentialsConfigured,
              legacyR2ReadOnlyBound,
              // /health is public and fast: it validates static env configuration only, NOT live B2 S3 connectivity.
              verified: false,
              connectionChecked: false,
              b2Enabled: limits.b2Enabled,
              b2WorkerConfigured: limits.b2WorkerConfigured,
              b2CredentialsConfigured: limits.b2CredentialsConfigured,
              b2Verified: false,
              b2VerificationState,
              b2VerificationEndpoint: '/b2/verify',
              b2ConfigStatus: {
                valid: b2Diag.valid,
                enabledFlag: b2Diag.enabledFlag,
                region: b2Diag.region,
                hasEndpoint: b2Diag.hasEndpoint,
                hasBucketName: b2Diag.hasBucketName,
                hasKeyId: b2Diag.hasKeyId,
                hasApplicationKey: b2Diag.hasApplicationKey,
                missingVars: b2Diag.missingVars,
                invalidVars: b2Diag.invalidVars,
                credentialIssues: b2Diag.credentialIssues,
              },
              limits,
            },
            200,
            request,
            env
          );
        }

        // ---------------------------------------------------------
        // GET / HEAD /files/* (Optional Legacy R2 read-only transition)
        // Any write/delete method on /files/* is strictly rejected (405).
        // ---------------------------------------------------------
        if (isLegacyR2Path) {
          if (!isLegacyR2Read) {
            const resp = jsonResponse(
              {
                error:
                  'مسار R2 القديم (/files/*) للقراءة فقط (GET/HEAD). ممنوع الرفع أو التعديل أو الحذف عبر R2؛ استخدم Backblaze B2 لجميع عمليات الكتابة.',
                code: 'R2_READONLY',
              },
              405,
              request,
              env
            );
            resp.headers.set('Allow', 'GET, HEAD, OPTIONS');
            return resp;
          }
          return await handleLegacyR2ReadOnly({
            request,
            env,
            fetchImpl,
            path,
          });
        }

        // ---------------------------------------------------------
        // GET / HEAD /b2/files/* (Backblaze B2 media read)
        // ---------------------------------------------------------
        if (isB2Read) {
          return await handleB2MediaRead({
            request,
            env,
            fetchImpl,
            path,
          });
        }

        // ---------------------------------------------------------
        // GET /signed-url or /b2/signed-url (short-lived private B2 S3 V4 URL)
        // ---------------------------------------------------------
        if (request.method === 'GET' && (path === '/signed-url' || path === '/b2/signed-url')) {
          if (!hasB2Credentials(env)) {
            return jsonResponse(
              { error: 'خدمة Backblaze B2 غير مهيأة حالياً.', code: 'B2_NOT_CONFIGURED' },
              503,
              request,
              env
            );
          }

          const objectKey = extractB2KeyFromUrlOrParam(
            url.searchParams.get('key'),
            url.searchParams.get('url')
          );
          if (!isValidObjectKey(objectKey)) {
            return jsonResponse({ error: 'مفتاح أو رابط الملف غير صالح.' }, 400, request, env);
          }

          const readMode = String(env?.READ_ACCESS_MODE || 'authenticated').trim().toLowerCase();
          const readerCheck = await checkReaderAccess(request, env, fetchImpl);
          if (!readerCheck.ok) {
            return readerCheck.response;
          }

          const b2Client = createB2S3Client(env, fetchImpl);
          let headObj = null;
          try {
            headObj = await b2Client.headObject(objectKey);
          } catch (err) {
            return storageErrorResponse(err, request, env);
          }

          const isExplicitPublic =
            String(headObj?.customMetadata?.accessLevel || '').trim().toLowerCase() === 'public';
          if (readMode === 'authenticated' && !readerCheck.hasToken && !isExplicitPublic) {
            return jsonResponse({ error: 'يرجى تسجيل الدخول للحصول على رابط التحميل المؤقت.' }, 401, request, env);
          }
          if (!headObj) {
            return jsonResponse({ error: 'الملف غير موجود في Backblaze B2.' }, 404, request, env);
          }

          const requestedExpires = Number(url.searchParams.get('expiresIn') || 300);
          const asAttachment = url.searchParams.get('download') === '1';
          const rawOriginalName = (
            headObj.customMetadata?.originalName ||
            objectKey.split('/').pop() ||
            'file'
          )
            .replace(/["\\\r\n]/g, '_')
            .trim() || 'file';
          const asciiFilename = rawOriginalName.replace(/[^\x20-\x7E]/g, '_') || 'download';
          const isPureAscii = /^[\x20-\x7E]+$/.test(rawOriginalName);
          const responseContentDisposition = asAttachment
            ? isPureAscii
              ? `attachment; filename="${asciiFilename}"`
              : `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(rawOriginalName)}`
            : '';

          const presigned = await b2Client.getPresignedGetUrl(objectKey, {
            expiresInSec: requestedExpires,
            responseContentDisposition,
          });

          return jsonResponse(
            {
              ok: true,
              storageProvider: 'b2',
              accessLevel: isExplicitPublic ? 'public' : 'private',
              objectKey,
              signedUrl: presigned.signedUrl,
              expiresInSec: presigned.expiresInSec,
              expiresAt: presigned.expiresAt,
              sizeBytes: Number(headObj.size || 0),
              contentType: guessContentTypeFromKey(objectKey, headObj.httpMetadata?.contentType),
            },
            200,
            request,
            env
          );
        }

        // ---------------------------------------------------------
        // All Admin / Storage Write Routes Require Staff Auth
        // ---------------------------------------------------------
        const staffCheck = await requireStaff(request, env, fetchImpl);
        if (!staffCheck.ok) {
          return staffCheck.response;
        }
        const { idToken, auth } = staffCheck;
        const forceLimitsRefresh = path === '/quota' || path === '/providers/status';
        const limits = await resolveDynamicLimits(env, idToken, fetchImpl, forceLimitsRefresh);
        const b2AllocatedBytes = limits.b2StorageLimitGb * GIB;

      if (request.method === 'GET' && path === '/b2/verify') {
        if (auth.role !== 'SUPER_ADMIN') {
          return jsonResponse(
            {
              ok: false,
              error: 'اختبار الاتصال الفعلي مع Backblaze B2 (/b2/verify) مقتصر على المدير العام النشط (SUPER_ADMIN) فقط.',
              code: 'FORBIDDEN_SUPER_ADMIN_ONLY',
            },
            403,
            request,
            env
          );
        }
        const b2Diag = diagnoseB2Config(env);
        const checkedAt = new Date().toISOString();
        if (!limits.b2WorkerConfigured) {
          const verificationState = !b2Diag.enabledFlag ? 'disabled' : 'not_configured';
          const issues = [
            b2Diag.missingVars.length ? `مفقود: ${b2Diag.missingVars.join(', ')}` : '',
            b2Diag.invalidVars.length ? `غير صالح: ${b2Diag.invalidVars.join(', ')}` : '',
          ].filter(Boolean);
          const errorMsg = !b2Diag.enabledFlag
            ? 'متغير B2_ENABLED مضبوط على false في إعدادات Worker.'
            : `إعدادات Backblaze B2 غير مكتملة في Worker (${issues.join(' | ')}).`;
          return jsonResponse(
            {
              ok: false,
              provider: 'backblaze-b2',
              configValid: b2Diag.valid,
              credentialsConfigured: limits.b2CredentialsConfigured,
              workerConfigured: false,
              b2Verified: false,
              verificationState,
              checkedAt,
              code: 'B2_NOT_CONFIGURED',
              error: errorMsg,
              errorCode: verificationState === 'disabled' ? 'B2_DISABLED' : 'B2_NOT_CONFIGURED',
              httpStatus: 503,
            },
            503,
            request,
            env
          );
        }

        try {
          const b2Client = createB2S3Client(env, fetchImpl);
          const check = await b2Client.verifyConnection();
          return jsonResponse(
            {
              ok: true,
              provider: 'backblaze-b2',
              configValid: b2Diag.valid,
              credentialsConfigured: limits.b2CredentialsConfigured,
              workerConfigured: true,
              b2Verified: true,
              verificationState: 'verified',
              checkedAt: check.checkedAt,
              sampleObjectCount: check.sampleObjectCount,
              isTruncated: check.isTruncated,
              region: check.region,
              error: null,
              errorCode: null,
              httpStatus: 200,
            },
            200,
            request,
            env
          );
        } catch (err) {
          const status = Number(err?.status) || 503;
          const errorCode = err?.s3Code || `HTTP_${status}`;
          const baseErr = sanitizeErrorDetail(
            err?.message || 'فشل اختبار الاتصال الفعلي مع Backblaze B2 عبر ListObjectsV2.',
            env
          );
          const hint =
            errorCode === 'SignatureDoesNotMatch'
              ? ' | تحقق من تطابق B2_APPLICATION_KEY مع B2_KEY_ID داخل Cloudflare Worker Secrets وعدم وجود علامات اقتباس أو مسافات/محارف مخفية، وتأكد من مطابقة B2_ENDPOINT وB2_REGION للحاوية.'
              : '';
          return jsonResponse(
            {
              ok: false,
              provider: 'backblaze-b2',
              configValid: b2Diag.valid,
              credentialsConfigured: limits.b2CredentialsConfigured,
              workerConfigured: true,
              b2Verified: false,
              verificationState: 'failed',
              checkedAt,
              credentialIssues: b2Diag.credentialIssues,
              code: 'B2_VERIFY_FAILED',
              error: `${baseErr}${hint}`,
              errorCode,
              httpStatus: status,
            },
            503,
            request,
            env
          );
        }
      }

      if (request.method === 'GET' && (path === '/quota' || path === '/providers/status')) {
        const b2Diag = diagnoseB2Config(env);
        const b2CheckedAt = new Date().toISOString();
        let b2Usage = { usedBytes: 0, fileCount: 0 };
        let b2Verified = false;
        let b2Error = null;
        let b2ErrorCode = null;
        let b2HttpStatus = null;
        let b2VerificationState = !b2Diag.enabledFlag ? 'disabled' : 'not_configured';
        if (limits.b2WorkerConfigured) {
          try {
            const b2Client = createB2S3Client(env, fetchImpl);
            b2Usage = await b2Client.computeBucketUsage();
            b2Verified = true;
            b2VerificationState = 'verified';
          } catch (err) {
            b2Error = sanitizeErrorDetail(err?.message || 'فشل التحقق من اتصال Backblaze B2', env);
            b2HttpStatus = Number(err?.status) || null;
            b2ErrorCode = err?.s3Code || (b2HttpStatus ? `HTTP_${b2HttpStatus}` : 'NETWORK_ERROR');
            b2VerificationState = 'failed';
          }
        } else {
          if (!b2Diag.enabledFlag) {
            b2Error = 'متغير B2_ENABLED مضبوط على false في إعدادات Worker.';
            b2ErrorCode = 'B2_DISABLED';
          } else if (b2Diag.missingVars.length > 0 || b2Diag.invalidVars.length > 0) {
            const issues = [
              b2Diag.missingVars.length ? `مفقود: ${b2Diag.missingVars.join(', ')}` : '',
              b2Diag.invalidVars.length ? `غير صالح: ${b2Diag.invalidVars.join(', ')}` : '',
            ].filter(Boolean);
            b2Error = `إعدادات Backblaze B2 غير مكتملة في Worker (${issues.join(' | ')}).`;
            b2ErrorCode = 'B2_NOT_CONFIGURED';
          }
        }

        const b2EnabledAndVerified = Boolean(limits.b2Enabled && b2Verified);
        const b2ActiveLimitBytes = b2EnabledAndVerified ? b2AllocatedBytes : 0;
        const b2RemainingBytes = Math.max(0, b2ActiveLimitBytes - b2Usage.usedBytes);
        const b2UsedRatio = b2ActiveLimitBytes > 0 ? b2Usage.usedBytes / b2ActiveLimitBytes : 0;

        return jsonResponse(
          {
            provider: 'backblaze-b2',
            primaryProvider: 'b2',
            verified: b2EnabledAndVerified,
            b2Bound: limits.b2CredentialsConfigured,
            usedBytes: b2EnabledAndVerified ? b2Usage.usedBytes : 0,
            totalLimitBytes: b2ActiveLimitBytes,
            remainingBytes: b2RemainingBytes,
            fileCount: b2EnabledAndVerified ? b2Usage.fileCount : 0,
            usedPercent: Number((b2UsedRatio * 100).toFixed(2)),
            nearLimit: b2UsedRatio >= QUOTA_WARNING_RATIO,
            limits,
            b2: {
              provider: 'backblaze-b2',
              workerConfigured: limits.b2WorkerConfigured,
              credentialsConfigured: limits.b2CredentialsConfigured,
              configValid: b2Diag.valid,
              enabled: b2EnabledAndVerified,
              verified: b2Verified,
              verificationState: b2VerificationState,
              connectionCheckedAt: b2CheckedAt,
              usedBytes: b2Usage.usedBytes,
              allocatedLimitBytes: b2AllocatedBytes,
              activeLimitBytes: b2ActiveLimitBytes,
              remainingBytes: b2RemainingBytes,
              fileCount: b2Usage.fileCount,
              usedPercent: Number((b2UsedRatio * 100).toFixed(2)),
              nearLimit: b2UsedRatio >= QUOTA_WARNING_RATIO,
              error: b2Error,
              errorCode: b2ErrorCode,
              httpStatus: b2HttpStatus,
            },
          },
          200,
          request,
          env
        );
      }

      // Single-shot direct upload (<= 20 MB; multipart encouraged > 5 MB)
      if (request.method === 'POST' && path === '/upload') {
        const rawContentType = request.headers.get('Content-Type') || '';
        let fileName = '';
        let folder = 'general';
        let mimeType = '';
        let bodyBytes = null;
        let providerRaw =
          request.headers.get('X-Storage-Provider') || url.searchParams.get('provider') || '';
        let accessLevelRaw =
          request.headers.get('X-Access-Level') || url.searchParams.get('accessLevel') || '';

        if (rawContentType.includes('multipart/form-data')) {
          const form = await request.formData();
          const fileEntry = form.get('file');
          folder = String(form.get('folder') || 'general');
          providerRaw = String(form.get('provider') || providerRaw);
          accessLevelRaw = String(form.get('accessLevel') || accessLevelRaw);
          if (!fileEntry || typeof fileEntry === 'string') {
            return jsonResponse({ error: 'لم يتم إرفاق ملف في الطلب.' }, 400, request, env);
          }
          fileName = fileEntry.name || 'asset';
          mimeType = fileEntry.type || '';
          bodyBytes = await fileEntry.arrayBuffer();
        } else {
          fileName = decodeURIComponent(request.headers.get('X-File-Name') || url.searchParams.get('fileName') || '');
          folder = request.headers.get('X-Folder') || url.searchParams.get('folder') || 'general';
          mimeType = rawContentType;
          bodyBytes = await request.arrayBuffer();
        }

        const providerError = rejectInvalidProvider(providerRaw, request, env);
        if (providerError) {
          return providerError;
        }
        const accessLevel = resolveAccessLevelParam(accessLevelRaw, folder);

        const sizeBytes = bodyBytes.byteLength;
        if (!fileName || sizeBytes <= 0) {
          return jsonResponse({ error: 'الملف فارغ أو اسم الملف مفقود.' }, 400, request, env);
        }
        if (sizeBytes > MAX_SINGLE_UPLOAD_BYTES) {
          return jsonResponse(
            {
              error: 'حجم الملف يتجاوز حد الرفع المباشر المفرد (20 MB). استخدم الرفع المجزأ القابل للاستئناف.',
              code: 'USE_MULTIPART',
            },
            413,
            request,
            env
          );
        }

        const descriptor = inferMediaDescriptor(fileName, mimeType);
        if (!descriptor) {
          return jsonResponse({ error: 'صيغة أو امتداد الملف غير مدعوم.' }, 415, request, env);
        }

        const maxAllowed = getMaxBytesForKind(descriptor.mediaKind, limits);
        if (sizeBytes > maxAllowed) {
          return jsonResponse(
            {
              error: `حجم الملف (${formatSizeMb(sizeBytes)} MB) يتجاوز الحد الأقصى المسموح لهذا النوع (${formatSizeMb(maxAllowed)} MB).`,
              code: 'FILE_TOO_LARGE',
            },
            413,
            request,
            env
          );
        }

        if (!limits.b2Enabled) {
          return jsonResponse(
            {
              error: 'خدمة Backblaze B2 غير مفعّلة أو لم تُربط مفاتيحها في Worker بعد.',
              code: 'B2_NOT_CONFIGURED',
            },
            503,
            request,
            env
          );
        }
        const b2Client = createB2S3Client(env, fetchImpl);
        let b2Usage;
        try {
          b2Usage = await b2Client.computeBucketUsage();
        } catch (err) {
          return jsonResponse(
            {
              error: 'تعذر الاتصال بحساب Backblaze B2 للتحقق من السعة.',
              code: 'B2_UNAVAILABLE',
              detail: sanitizeErrorDetail(err?.message, env),
            },
            503,
            request,
            env
          );
        }
        if (b2Usage.usedBytes + sizeBytes > b2AllocatedBytes) {
          return jsonResponse(
            {
              error: `حصة Backblaze B2 (${limits.b2StorageLimitGb} GB) ممتلئة ولا تكفي لرفع هذا الملف.`,
              code: 'QUOTA_EXCEEDED',
            },
            507,
            request,
            env
          );
        }

        const objectKey = buildSafeObjectKey(folder, fileName);
        try {
          await b2Client.putObject(objectKey, bodyBytes, {
            httpMetadata: { contentType: descriptor.contentType },
            customMetadata: {
              uploadedBy: auth.uid,
              mediaKind: descriptor.mediaKind,
              originalName: fileName.slice(0, 120),
              accessLevel,
            },
          });
        } catch (err) {
          return storageErrorResponse(err, request, env);
        }

        const publicUrl = buildPublicMediaUrl(url.origin, objectKey);
        return jsonResponse(
          {
            ok: true,
            storageProvider: 'b2',
            accessLevel,
            objectKey,
            publicUrl,
            sizeBytes,
            contentType: descriptor.contentType,
            mediaKind: descriptor.mediaKind,
          },
          201,
          request,
          env
        );
      }

      // Multipart Step 1: Initialize Resumable Multipart Upload
      if (request.method === 'POST' && path === '/multipart/init') {
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: 'بيانات JSON غير صالحة.' }, 400, request, env);
        }

        const fileName = String(body?.fileName || '').trim();
        const contentType = String(body?.contentType || '').trim();
        const folder = String(body?.folder || 'general');
        const sizeBytes = Number(body?.sizeBytes || 0);
        const providerError = rejectInvalidProvider(
          body?.provider || url.searchParams.get('provider'),
          request,
          env
        );
        if (providerError) {
          return providerError;
        }
        const accessLevel = resolveAccessLevelParam(body?.accessLevel, folder);

        if (!fileName || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
          return jsonResponse({ error: 'بيانات الملف أو الحجم غير صالحة.' }, 400, request, env);
        }

        const descriptor = inferMediaDescriptor(fileName, contentType);
        if (!descriptor) {
          return jsonResponse({ error: 'صيغة أو امتداد الملف غير مدعوم.' }, 415, request, env);
        }

        const maxAllowed = getMaxBytesForKind(descriptor.mediaKind, limits);
        if (sizeBytes > maxAllowed) {
          return jsonResponse(
            {
              error: `حجم الملف (${formatSizeMb(sizeBytes)} MB) يتجاوز الحد الأقصى المسموح (${formatSizeMb(maxAllowed)} MB).`,
              code: 'FILE_TOO_LARGE',
            },
            413,
            request,
            env
          );
        }

        if (!limits.b2Enabled) {
          return jsonResponse(
            {
              error: 'خدمة Backblaze B2 غير مفعّلة أو لم تُربط مفاتيحها في Worker بعد.',
              code: 'B2_NOT_CONFIGURED',
            },
            503,
            request,
            env
          );
        }
        const b2Client = createB2S3Client(env, fetchImpl);
        let b2Usage;
        try {
          b2Usage = await b2Client.computeBucketUsage();
        } catch (err) {
          return jsonResponse(
            {
              error: 'تعذر الاتصال بحساب Backblaze B2 للتحقق من السعة.',
              code: 'B2_UNAVAILABLE',
              detail: sanitizeErrorDetail(err?.message, env),
            },
            503,
            request,
            env
          );
        }
        if (b2Usage.usedBytes + sizeBytes > b2AllocatedBytes) {
          return jsonResponse(
            {
              error: `المساحة التخزينية المخصصة لـ Backblaze B2 (${limits.b2StorageLimitGb} GB) لا تكفي لهذا الملف.`,
              code: 'QUOTA_EXCEEDED',
            },
            507,
            request,
            env
          );
        }

        const objectKey = buildSafeObjectKey(folder, fileName);
        let multipartUpload;
        try {
          multipartUpload = await b2Client.createMultipartUpload(objectKey, {
            httpMetadata: { contentType: descriptor.contentType },
            customMetadata: {
              uploadedBy: auth.uid,
              mediaKind: descriptor.mediaKind,
              originalName: fileName.slice(0, 120),
              accessLevel,
            },
          });
        } catch (err) {
          return storageErrorResponse(err, request, env);
        }

        return jsonResponse(
          {
            ok: true,
            storageProvider: 'b2',
            accessLevel,
            uploadId: multipartUpload.uploadId,
            objectKey: multipartUpload.key,
            partSizeBytes: PART_SIZE_BYTES,
            contentType: descriptor.contentType,
            mediaKind: descriptor.mediaKind,
          },
          201,
          request,
          env
        );
      }

      // Multipart Step 2: Upload Chunk Part
      if (request.method === 'PUT' && path === '/multipart/part') {
        const objectKey = url.searchParams.get('key') || '';
        const uploadId = url.searchParams.get('uploadId') || '';
        const partNumber = Number(url.searchParams.get('partNumber'));
        const providerError = rejectInvalidProvider(
          url.searchParams.get('provider') || request.headers.get('X-Storage-Provider'),
          request,
          env
        );
        if (providerError) {
          return providerError;
        }
        if (!isValidObjectKey(objectKey) || !uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
          return jsonResponse({ error: 'معاملات جزء الرفع (key/uploadId/partNumber) غير صالحة.' }, 400, request, env);
        }

        const chunkBuffer = await request.arrayBuffer();
        if (chunkBuffer.byteLength <= 0 || chunkBuffer.byteLength > PART_SIZE_BYTES * 4) {
          return jsonResponse({ error: 'حجم الجزء المرفوع غير صالح.' }, 400, request, env);
        }

        if (!limits.b2Enabled) {
          return jsonResponse({ error: 'خدمة Backblaze B2 غير مفعّلة.', code: 'B2_NOT_CONFIGURED' }, 503, request, env);
        }
        try {
          const b2Client = createB2S3Client(env, fetchImpl);
          const uploadedPart = await b2Client.uploadPart(objectKey, uploadId, partNumber, chunkBuffer);
          return jsonResponse(
            {
              ok: true,
              storageProvider: 'b2',
              partNumber: uploadedPart.partNumber,
              etag: uploadedPart.etag,
            },
            200,
            request,
            env
          );
        } catch (err) {
          return storageErrorResponse(err, request, env, { allowSessionNotFound: true });
        }
      }

      // Multipart Step 3: Complete Upload
      if (request.method === 'POST' && path === '/multipart/complete') {
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: 'بيانات JSON غير صالحة.' }, 400, request, env);
        }

        const objectKey = String(body?.objectKey || '').trim();
        const uploadId = String(body?.uploadId || '').trim();
        const parts = Array.isArray(body?.parts) ? body.parts : [];
        const providerError = rejectInvalidProvider(
          body?.provider || url.searchParams.get('provider'),
          request,
          env
        );
        if (providerError) {
          return providerError;
        }
        if (!isValidObjectKey(objectKey) || !uploadId || parts.length === 0) {
          return jsonResponse({ error: 'بيانات إتمام الرفع غير مكتملة.' }, 400, request, env);
        }

        const normalizedParts = parts
          .map((p) => ({
            partNumber: Number(p?.partNumber),
            etag: String(p?.etag || '').trim(),
          }))
          .filter((p) => Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.etag.length > 0)
          .sort((a, b) => a.partNumber - b.partNumber);

        if (normalizedParts.length !== parts.length) {
          return jsonResponse({ error: 'بعض أجزاء الملف غير صالحة.' }, 400, request, env);
        }

        if (!limits.b2Enabled) {
          return jsonResponse({ error: 'خدمة Backblaze B2 غير مفعّلة.', code: 'B2_NOT_CONFIGURED' }, 503, request, env);
        }
        const b2Client = createB2S3Client(env, fetchImpl);
        let finalObj;
        try {
          finalObj = await b2Client.completeMultipartUpload(objectKey, uploadId, normalizedParts);
        } catch (err) {
          return storageErrorResponse(err, request, env, { allowSessionNotFound: true });
        }
        const finalSize = Number(finalObj?.size || 0);
        const contentType = guessContentTypeFromKey(objectKey, finalObj?.httpMetadata?.contentType);
        const descriptor = inferMediaDescriptor(objectKey, contentType);
        const maxAllowed = descriptor ? getMaxBytesForKind(descriptor.mediaKind, limits) : b2AllocatedBytes;

        if (finalSize > maxAllowed) {
          await b2Client.deleteObject(objectKey).catch(() => {});
          return jsonResponse(
            {
              error: `الحجم النهائي للملف (${formatSizeMb(finalSize)} MB) يتجاوز الحد الأقصى المسموح وتم إلغاؤه.`,
              code: 'FILE_TOO_LARGE',
            },
            413,
            request,
            env
          );
        }

        const publicUrl = buildPublicMediaUrl(url.origin, objectKey);
        return jsonResponse(
          {
            ok: true,
            storageProvider: 'b2',
            accessLevel: finalObj?.customMetadata?.accessLevel || 'private',
            objectKey,
            publicUrl,
            sizeBytes: finalSize,
            contentType,
            mediaKind: descriptor?.mediaKind || 'ATTACHMENT',
          },
          200,
          request,
          env
        );
      }

      // Multipart Step 4: Abort Upload
      if (request.method === 'DELETE' && path === '/multipart/abort') {
        const objectKey = url.searchParams.get('key') || '';
        const uploadId = url.searchParams.get('uploadId') || '';
        const providerError = rejectInvalidProvider(url.searchParams.get('provider'), request, env);
        if (providerError) {
          return providerError;
        }
        if (!isValidObjectKey(objectKey) || !uploadId) {
          return jsonResponse({ error: 'بيانات الإلغاء غير مكتملة.' }, 400, request, env);
        }
        if (!hasB2Credentials(env)) {
          return jsonResponse({ error: 'خدمة Backblaze B2 غير مهيأة.', code: 'B2_NOT_CONFIGURED' }, 503, request, env);
        }
        try {
          await createB2S3Client(env, fetchImpl).abortMultipartUpload(objectKey, uploadId);
        } catch (err) {
          if (!isMissingMultipartSessionError(err)) {
            return storageErrorResponse(err, request, env);
          }
        }
        return jsonResponse({ ok: true, storageProvider: 'b2', aborted: true }, 200, request, env);
      }

      // Delete stored Backblaze B2 object only
      if (request.method === 'DELETE' && path === '/object') {
        const objectKey = url.searchParams.get('key') || '';
        const providerError = rejectInvalidProvider(url.searchParams.get('provider'), request, env);
        if (providerError) {
          return providerError;
        }
        if (!isValidObjectKey(objectKey)) {
          return jsonResponse({ error: 'مفتاح الملف غير صالح.' }, 400, request, env);
        }
        if (!hasB2Credentials(env)) {
          return jsonResponse({ error: 'خدمة Backblaze B2 غير مهيأة.', code: 'B2_NOT_CONFIGURED' }, 503, request, env);
        }
        try {
          await createB2S3Client(env, fetchImpl).deleteObject(objectKey);
        } catch (err) {
          return storageErrorResponse(err, request, env);
        }
        return jsonResponse({ ok: true, storageProvider: 'b2', deletedKey: objectKey }, 200, request, env);
      }

        return jsonResponse({ error: 'المسار غير موجود.' }, 404, request, env);
      } catch (err) {
        return jsonResponse(
          {
            error: 'حدث خطأ غير متوقع في خادم الوسائط.',
            code: 'WORKER_INTERNAL_ERROR',
            detail: sanitizeErrorDetail(err?.message, env),
          },
          500,
          request,
          env
        );
      }
    },
  };
}

export default createWorkerHandler();
