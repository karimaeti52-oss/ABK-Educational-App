import {
  hasPermission,
  normalizeIdentifierValue,
  normalizeStaffRole,
  PERMISSIONS,
  resolveEffectivePermissions,
} from './rbac.js';
import {
  fetchYouTubePlaylistBatch,
  redactSecretsFromText,
  YouTubePlaylistError,
} from './youtubePlaylistService.js';
import { organizePlaylistWithAi } from './aiPlaylistOrganizer.js';

export const DEFAULT_FIREBASE_PROJECT_ID = 'gen-lang-client-0343268738';
export const DEFAULT_FIREBASE_DATABASE_ID = 'ai-studio-android-abk-452af8d1-cf14-40e7-aead-48a40e7f239d';
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://abk-educational-app.pages.dev',
  'https://abk-admin-portal.pages.dev',
  'https://gen-lang-client-0343268738.web.app',
  'https://gen-lang-client-0343268738.firebaseapp.com',
];

let cachedJwks = null;
let cachedJwksExpiresAt = 0;

export function clearPagesJwksCacheForTests() {
  cachedJwks = null;
  cachedJwksExpiresAt = 0;
}

export function resolvePagesRuntimeConfig(env = {}) {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const extraOrigins = String(safeEnv.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    firebaseProjectId:
      normalizeIdentifierValue(safeEnv.FIREBASE_PROJECT_ID) || DEFAULT_FIREBASE_PROJECT_ID,
    firebaseDatabaseId:
      normalizeIdentifierValue(safeEnv.FIREBASE_DATABASE_ID || safeEnv.FIREBASE_FIRESTORE_DATABASE_ID) ||
      DEFAULT_FIREBASE_DATABASE_ID,
    superAdminEmail: String(safeEnv.SUPER_ADMIN_EMAIL || '').trim().toLowerCase(),
    youtubeApiKey: String(safeEnv.YOUTUBE_API_KEY || '').trim(),
    geminiApiKey: String(safeEnv.GEMINI_API_KEY || '').trim(),
    geminiModel: String(safeEnv.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL,
    allowedOrigins: Array.from(new Set([...DEFAULT_ALLOWED_ORIGINS, ...extraOrigins])),
  };
}

function isOriginAllowed(origin, requestUrl, allowedOrigins) {
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;

  try {
    const reqOrigin = new URL(requestUrl).origin;
    if (origin === reqOrigin) return true;
  } catch {
    // ignore malformed request URL
  }

  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.abk-educational-app.pages.dev')) {
      return true;
    }
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

function buildSecurityHeaders(request, config) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Origin',
  });

  const origin = request?.headers?.get?.('Origin') || '';
  if (origin && isOriginAllowed(origin, request.url, config.allowedOrigins)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Firebase-AppCheck');
    headers.set('Access-Control-Max-Age', '86400');
  }

  return headers;
}

export function jsonResponse(body, status, request, env) {
  const config = resolvePagesRuntimeConfig(env);
  const serialized = JSON.stringify(body);
  return new Response(serialized, {
    status,
    headers: buildSecurityHeaders(request, config),
  });
}

export function handlePreflightRequest(request, env) {
  const config = resolvePagesRuntimeConfig(env);
  const origin = request?.headers?.get?.('Origin') || '';
  if (origin && !isOriginAllowed(origin, request.url, config.allowedOrigins)) {
    return jsonResponse(
      { error: 'CORS_DENIED', message: 'المصدر غير مصرح له بالوصول إلى هذه الواجهة.' },
      403,
      request,
      env
    );
  }
  const headers = buildSecurityHeaders(request, config);
  headers.delete('Content-Type');
  return new Response(null, { status: 204, headers });
}

export function methodNotAllowedResponse(allowedMethod, request, env) {
  const headers = buildSecurityHeaders(request, resolvePagesRuntimeConfig(env));
  headers.set('Allow', `${allowedMethod}, OPTIONS`);
  return new Response(
    JSON.stringify({
      error: 'METHOD_NOT_ALLOWED',
      message: `طريقة الطلب غير مدعومة لهذا المسار. استخدم ${allowedMethod}.`,
    }),
    { status: 405, headers }
  );
}

function base64UrlToUint8Array(input) {
  const padded = input
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJsonSegment(segment) {
  const bytes = base64UrlToUint8Array(segment);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function fetchJwksKeys(fetchImpl = globalThis.fetch) {
  const now = Date.now();
  if (cachedJwks && now < cachedJwksExpiresAt) {
    return cachedJwks;
  }
  const res = await fetchImpl(JWKS_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Google SecureToken JWKS (${res.status})`);
  }
  const data = await res.json();
  const cacheControl = res.headers?.get?.('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
  const ttlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 300_000;
  cachedJwks = Array.isArray(data?.keys) ? data.keys : [];
  cachedJwksExpiresAt = now + Math.max(60_000, ttlMs);
  return cachedJwks;
}

export async function verifyFirebaseIdToken(
  idToken,
  projectId,
  fetchImpl = globalThis.fetch,
  nowSeconds = Math.floor(Date.now() / 1000)
) {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Firebase ID token');
  }
  const parts = idToken.trim().split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT token');
  }

  const [encodedHeader, encodedPayload, encodedSig] = parts;
  const header = decodeJsonSegment(encodedHeader);
  const payload = decodeJsonSegment(encodedPayload);

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported JWT algorithm or missing kid');
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.iss !== expectedIssuer || payload.aud !== projectId) {
    throw new Error('Token issuer or audience mismatch');
  }
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    throw new Error('Invalid token subject');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSeconds - 30) {
    const expiredErr = new Error('Firebase ID token expired');
    expiredErr.code = 'auth/id-token-expired';
    throw expiredErr;
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSeconds + 300) {
    throw new Error('Invalid token issued-at timestamp');
  }

  let keys = await fetchJwksKeys(fetchImpl);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    // Key rotation retry once
    cachedJwks = null;
    cachedJwksExpiresAt = 0;
    keys = await fetchJwksKeys(fetchImpl);
    jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      throw new Error('Signing key not found in JWKS');
    }
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signingInput = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
  const signature = base64UrlToUint8Array(encodedSig);
  const verified = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, signature, signingInput);
  if (!verified) {
    throw new Error('Invalid Firebase ID token signature');
  }

  return payload;
}

function unwrapFirestoreValue(field) {
  if (!field || typeof field !== 'object') return undefined;
  if ('stringValue' in field) return field.stringValue;
  if ('booleanValue' in field) return field.booleanValue;
  if ('integerValue' in field) return Number(field.integerValue);
  if ('doubleValue' in field) return Number(field.doubleValue);
  if ('nullValue' in field) return null;
  if ('arrayValue' in field) {
    const vals = Array.isArray(field.arrayValue?.values) ? field.arrayValue.values : [];
    return vals.map(unwrapFirestoreValue).filter((item) => item !== undefined);
  }
  return undefined;
}

function parseFirestoreDocument(docJson) {
  const fields = docJson?.fields;
  if (!fields || typeof fields !== 'object') return null;
  const out = {};
  for (const [key, val] of Object.entries(fields)) {
    out[key] = unwrapFirestoreValue(val);
  }
  return out;
}

export async function fetchFirestoreDocWithToken(
  config,
  idToken,
  docPath,
  fetchImpl = globalThis.fetch,
  appCheckToken = ''
) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    config.firebaseProjectId
  )}/databases/${encodeURIComponent(config.firebaseDatabaseId)}/documents/${docPath}`;

  const headers = {
    Authorization: `Bearer ${idToken}`,
  };
  if (appCheckToken) {
    headers['X-Firebase-AppCheck'] = appCheckToken;
  }

  const res = await fetchImpl(url, { headers });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Firestore REST error (${res.status}) for ${docPath}`);
  }
  const json = await res.json();
  return parseFirestoreDocument(json);
}

export async function resolveStaffForPagesRequest(
  request,
  env,
  {
    fetchImpl = globalThis.fetch,
    nowSeconds = Math.floor(Date.now() / 1000),
    requiredPermissions = [PERMISSIONS.MANAGE_LESSONS, PERMISSIONS.MANAGE_BLOCKS],
    insufficientPermissionMessage = 'لا تملك صلاحية إدارة الدروس أو محتوى الفيديوهات لتنفيذ هذا الإجراء.',
  } = {}
) {
  const config = resolvePagesRuntimeConfig(env);
  const origin = request?.headers?.get?.('Origin') || '';
  if (origin && !isOriginAllowed(origin, request.url, config.allowedOrigins)) {
    return {
      ok: false,
      status: 403,
      error: 'CORS_DENIED',
      message: 'المصدر غير مصرح له.',
      config,
    };
  }

  const authHeader = request?.headers?.get?.('Authorization') || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) {
    return {
      ok: false,
      status: 401,
      error: 'UNAUTHORIZED',
      message: 'يرجى تسجيل الدخول أولاً.',
      config,
    };
  }

  const appCheckToken = request?.headers?.get?.('X-Firebase-AppCheck') || '';

  let payload;
  try {
    payload = await verifyFirebaseIdToken(idToken, config.firebaseProjectId, fetchImpl, nowSeconds);
  } catch (err) {
    const code = String(err?.code || err?.message || '');
    if (code.includes('expired')) {
      return {
        ok: false,
        status: 401,
        error: 'SESSION_EXPIRED',
        message: 'انتهت جلسة العمل، يرجى إعادة تسجيل الدخول.',
        config,
      };
    }
    return {
      ok: false,
      status: 401,
      error: 'INVALID_TOKEN',
      message: 'فشل التحقق من هوية المشرف.',
      config,
    };
  }

  const uid = payload.sub;
  const email = String(payload.email || '').trim().toLowerCase();
  const emailVerified = Boolean(payload.email_verified);

  let adminDoc = null;
  try {
    adminDoc = await fetchFirestoreDocWithToken(
      config,
      idToken,
      `admins/${encodeURIComponent(uid)}`,
      fetchImpl,
      appCheckToken
    );
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: 'AUTH_STORE_UNAVAILABLE',
      message: `تعذر التحقق من سجل الصلاحيات في Firestore حالياً: ${redactSecretsFromText(err?.message || '')}`,
      config,
    };
  }

  let effectiveRole = 'STUDENT';
  if (adminDoc) {
    const docUid = normalizeIdentifierValue(adminDoc.uid);
    const docRole = normalizeStaffRole(adminDoc.role);
    if (adminDoc.active === true && docUid === uid && docRole) {
      effectiveRole = docRole;
    } else {
      effectiveRole = 'STUDENT';
    }
  } else if (config.superAdminEmail && emailVerified && email === config.superAdminEmail) {
    effectiveRole = 'SUPER_ADMIN';
  } else {
    effectiveRole = normalizeStaffRole(payload.abkRole) || 'STUDENT';
  }

  if (effectiveRole === 'STUDENT') {
    return {
      ok: false,
      status: 403,
      error: 'FORBIDDEN',
      message: 'هذا الحساب لا يملك صلاحية الدخول إلى لوحة التحكم الإدارية.',
      config,
    };
  }

  const permissions = resolveEffectivePermissions(effectiveRole, payload, adminDoc);
  const staff = {
    uid,
    email,
    name: String(payload.name || '').trim(),
    role: effectiveRole,
    permissions,
    teacherId: adminDoc?.teacherId ? String(adminDoc.teacherId) : null,
  };

  if (Array.isArray(requiredPermissions) && requiredPermissions.length > 0) {
    const allowed = requiredPermissions.some((permission) => hasPermission(staff, permission));
    if (!allowed) {
      return {
        ok: false,
        status: 403,
        error: 'INSUFFICIENT_PERMISSION',
        message: insufficientPermissionMessage,
        config,
      };
    }
  }

  return {
    ok: true,
    staff,
    idToken,
    appCheckToken,
    config,
  };
}

function generateAuditDocId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `yt_${Date.now()}_${hex}`;
}

export async function writeAuditLogViaRest({
  config,
  idToken,
  appCheckToken = '',
  actor,
  action,
  entityType,
  entityId = '',
  summary = '',
  fetchImpl = globalThis.fetch,
}) {
  try {
    const logId = generateAuditDocId();
    const docName = `projects/${config.firebaseProjectId}/databases/${config.firebaseDatabaseId}/documents/auditLogs/${logId}`;
    const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      config.firebaseProjectId
    )}/databases/${encodeURIComponent(config.firebaseDatabaseId)}/documents:commit`;

    const headers = {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    };
    if (appCheckToken) {
      headers['X-Firebase-AppCheck'] = appCheckToken;
    }

    const res = await fetchImpl(commitUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields: {
                actorUid: { stringValue: String(actor.uid).slice(0, 128) },
                actorEmail: { stringValue: String(actor.email || '').slice(0, 160) },
                actorRole: { stringValue: String(actor.role || '').slice(0, 40) },
                action: { stringValue: String(action).slice(0, 80) },
                entityType: { stringValue: String(entityType).slice(0, 80) },
                entityId: { stringValue: String(entityId || '').slice(0, 128) },
                summary: { stringValue: redactSecretsFromText(summary).slice(0, 500) },
              },
            },
            currentDocument: { exists: false },
            updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
          },
        ],
      }),
    });

    return res.ok;
  } catch {
    return false;
  }
}

function scheduleBackgroundTask(context, promise) {
  if (context && typeof context.waitUntil === 'function') {
    context.waitUntil(promise);
    return null;
  }
  return promise;
}

function validateFetchPlaylistBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, message: 'صيغة الطلب غير صالحة.' };
  }
  const playlistUrl = typeof body.playlistUrl === 'string' ? body.playlistUrl.trim() : '';
  if (playlistUrl.length < 5) {
    return { valid: false, message: 'يرجى لصق رابط قائمة تشغيل YouTube كاملة.' };
  }
  if (playlistUrl.length > 500) {
    return { valid: false, message: 'رابط قائمة التشغيل طويل جداً.' };
  }
  const pageToken = typeof body.pageToken === 'string' ? body.pageToken.trim().slice(0, 256) : '';
  const rawBatchSize = body.batchSize === undefined ? 50 : Number(body.batchSize);
  const batchSize =
    Number.isFinite(rawBatchSize) && rawBatchSize >= 1 ? Math.min(50, Math.floor(rawBatchSize)) : 50;
  const includePlaylistMeta =
    body.includePlaylistMeta === undefined ? !pageToken : Boolean(body.includePlaylistMeta);
  const rawOffset = body.positionOffset === undefined ? 0 : Number(body.positionOffset);
  const positionOffset =
    Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(5000, Math.floor(rawOffset)) : 0;

  return {
    valid: true,
    data: {
      playlistUrl,
      pageToken,
      batchSize,
      includePlaylistMeta,
      positionOffset,
    },
  };
}

function validateAnalyzePlaylistBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, message: 'بيانات التحليل غير صالحة.' };
  }
  if (!Array.isArray(body.videos) || body.videos.length === 0) {
    return { valid: false, message: 'يجب تمرير فيديو واحد على الأقل للتحليل.' };
  }
  if (body.videos.length > 500) {
    return { valid: false, message: 'الحد الأقصى للتحليل في الطلب الواحد هو 500 فيديو.' };
  }

  const units = Array.isArray(body.units)
    ? body.units
        .slice(0, 300)
        .filter((u) => u && typeof u.id === 'string' && u.id.trim() && typeof u.title === 'string' && u.title.trim())
        .map((u) => ({
          id: u.id.trim().slice(0, 128),
          title: u.title.trim().slice(0, 140),
          sortOrder: Number.isFinite(Number(u.sortOrder)) ? Number(u.sortOrder) : 1,
        }))
    : [];

  const existingLessons = Array.isArray(body.existingLessons)
    ? body.existingLessons
        .slice(0, 600)
        .filter((l) => l && typeof l.id === 'string' && l.id.trim() && typeof l.title === 'string' && l.title.trim())
        .map((l) => ({
          id: l.id.trim().slice(0, 128),
          title: l.title.trim().slice(0, 160),
          unitTitle: typeof l.unitTitle === 'string' ? l.unitTitle.trim().slice(0, 120) : '',
        }))
    : [];

  const existingCatalogVideos = Array.isArray(body.existingCatalogVideos)
    ? body.existingCatalogVideos
        .slice(0, 1500)
        .filter((v) => v && typeof v === 'object')
        .map((v) => ({
          id: typeof v.id === 'string' ? v.id.trim().slice(0, 128) : '',
          title: typeof v.title === 'string' ? v.title.trim().slice(0, 180) : '',
          videoId: typeof v.videoId === 'string' ? v.videoId.trim().slice(0, 20) : '',
          videoUrl: typeof v.videoUrl === 'string' ? v.videoUrl.trim().slice(0, 1000) : '',
          mediaUrl: typeof v.mediaUrl === 'string' ? v.mediaUrl.trim().slice(0, 1000) : '',
        }))
    : [];

  const videos = [];
  for (let i = 0; i < body.videos.length; i += 1) {
    const v = body.videos[i];
    const order = Number(v?.originalOrder);
    if (!v || typeof v !== 'object' || !Number.isInteger(order) || order < 1 || order > 5000) {
      return { valid: false, message: 'بيانات ترتيب أحد الفيديوهات غير صالحة.' };
    }
    videos.push({
      videoId: typeof v.videoId === 'string' ? v.videoId.trim().slice(0, 20) : '',
      watchUrl: typeof v.watchUrl === 'string' ? v.watchUrl.trim().slice(0, 1000) : '',
      originalOrder: order,
      title: typeof v.title === 'string' ? v.title.trim().slice(0, 200) : '',
      originalDescription: typeof v.originalDescription === 'string' ? v.originalDescription.slice(0, 5000) : '',
      channelTitle: typeof v.channelTitle === 'string' ? v.channelTitle.trim().slice(0, 140) : '',
      thumbnailUrl: typeof v.thumbnailUrl === 'string' ? v.thumbnailUrl.trim().slice(0, 1000) : '',
      durationLabel: typeof v.durationLabel === 'string' ? v.durationLabel.trim().slice(0, 40) : '',
      playableInApp: v.playableInApp !== false,
      issueStatus: typeof v.issueStatus === 'string' ? v.issueStatus.trim().slice(0, 50) : 'ok',
      issueMessageAr: typeof v.issueMessageAr === 'string' ? v.issueMessageAr.trim().slice(0, 500) : '',
    });
  }

  return {
    valid: true,
    data: {
      playlistTitle: typeof body.playlistTitle === 'string' ? body.playlistTitle.trim().slice(0, 200) : '',
      subjectName: typeof body.subjectName === 'string' ? body.subjectName.trim().slice(0, 120) : '',
      units,
      existingLessons,
      existingCatalogVideos,
      videos,
    },
  };
}

export async function handleYoutubeStatusRequest(context, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const authResult = await resolveStaffForPagesRequest(context.request, context.env, {
    fetchImpl,
    nowSeconds: deps.nowSeconds,
  });

  if (!authResult.ok) {
    return jsonResponse(
      { error: authResult.error, message: authResult.message },
      authResult.status,
      context.request,
      context.env
    );
  }

  const { config } = authResult;
  return jsonResponse(
    {
      ok: true,
      runtime: 'cloudflare-pages-functions',
      youtubeConfigured: Boolean(config.youtubeApiKey),
      geminiConfigured: Boolean(config.geminiApiKey),
      geminiModel: config.geminiModel,
      maxPlaylistPages: 10,
      maxVideos: 500,
      batchSize: 50,
    },
    200,
    context.request,
    context.env
  );
}

export async function handleYoutubePlaylistFetchRequest(context, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const authResult = await resolveStaffForPagesRequest(context.request, context.env, {
    fetchImpl,
    nowSeconds: deps.nowSeconds,
  });

  if (!authResult.ok) {
    return jsonResponse(
      { error: authResult.error, message: authResult.message },
      authResult.status,
      context.request,
      context.env
    );
  }

  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonResponse(
      { error: 'INVALID_JSON', message: 'جسم الطلب ليس JSON صالحاً.' },
      400,
      context.request,
      context.env
    );
  }

  const parsed = validateFetchPlaylistBody(body);
  if (!parsed.valid) {
    return jsonResponse(
      { error: 'INVALID_PLAYLIST_URL', message: parsed.message },
      400,
      context.request,
      context.env
    );
  }

  const { config, staff, idToken, appCheckToken } = authResult;

  try {
    const result = await fetchYouTubePlaylistBatch({
      playlistUrl: parsed.data.playlistUrl,
      apiKey: config.youtubeApiKey,
      fetchImpl,
      pageToken: parsed.data.pageToken,
      batchSize: parsed.data.batchSize,
      includePlaylistMeta: parsed.data.includePlaylistMeta,
      positionOffset: parsed.data.positionOffset,
    });

    const auditPromise = writeAuditLogViaRest({
      config,
      idToken,
      appCheckToken,
      actor: staff,
      action: 'FETCH_YOUTUBE_PLAYLIST',
      entityType: 'YouTubePlaylist',
      entityId: result.playlist.id,
      summary: `جلب دفعة من قائمة "${result.playlist.title}" (${result.stats.total} فيديو، صالح: ${result.stats.playable})`,
      fetchImpl,
    });
    const pending = scheduleBackgroundTask(context, auditPromise);
    if (pending) await pending;

    return jsonResponse(result, 200, context.request, context.env);
  } catch (err) {
    if (err instanceof YouTubePlaylistError) {
      return jsonResponse(
        { error: err.code, message: redactSecretsFromText(err.message) },
        err.status,
        context.request,
        context.env
      );
    }
    return jsonResponse(
      {
        error: 'YOUTUBE_FETCH_FAILED',
        message: 'تعذر جلب قائمة التشغيل من YouTube حالياً. أعد المحاولة بعد قليل.',
      },
      502,
      context.request,
      context.env
    );
  }
}

export async function handleYoutubePlaylistAnalyzeRequest(context, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const authResult = await resolveStaffForPagesRequest(context.request, context.env, {
    fetchImpl,
    nowSeconds: deps.nowSeconds,
  });

  if (!authResult.ok) {
    return jsonResponse(
      { error: authResult.error, message: authResult.message },
      authResult.status,
      context.request,
      context.env
    );
  }

  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonResponse(
      { error: 'INVALID_JSON', message: 'جسم الطلب ليس JSON صالحاً.' },
      400,
      context.request,
      context.env
    );
  }

  const parsed = validateAnalyzePlaylistBody(body);
  if (!parsed.valid) {
    return jsonResponse(
      { error: 'VALIDATION_ERROR', message: parsed.message },
      400,
      context.request,
      context.env
    );
  }

  const { config, staff, idToken, appCheckToken } = authResult;

  try {
    const result = await organizePlaylistWithAi({
      ...parsed.data,
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      fetchImpl,
    });

    const auditPromise = writeAuditLogViaRest({
      config,
      idToken,
      appCheckToken,
      actor: staff,
      action: 'ANALYZE_YOUTUBE_PLAYLIST',
      entityType: 'YouTubePlaylist',
      entityId: '',
      summary: `تحليل ${result.summary.totalAnalyzed} فيديو (${result.analysisSource}) • تكرارات: ${result.summary.duplicatesCount}`,
      fetchImpl,
    });
    const pending = scheduleBackgroundTask(context, auditPromise);
    if (pending) await pending;

    return jsonResponse(result, 200, context.request, context.env);
  } catch {
    return jsonResponse(
      {
        error: 'AI_ANALYZE_FAILED',
        message: 'تعذر إتمام تحليل قائمة التشغيل بالذكاء الاصطناعي.',
      },
      500,
      context.request,
      context.env
    );
  }
}
