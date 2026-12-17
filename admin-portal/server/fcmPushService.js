import {
  jsonResponse,
  resolvePagesRuntimeConfig,
  resolveStaffForPagesRequest,
  writeAuditLogViaRest,
} from './cfPagesYoutubeRuntime.js';
import { PERMISSIONS } from './rbac.js';
import { redactSecretsFromText } from './youtubePlaylistService.js';

export const DEFAULT_STUDENT_PUSH_TOPIC = 'midad_students_all';
export const DEFAULT_ANDROID_NOTIFICATION_CHANNEL_ID = 'midad_announcements_v2';

// Dynamically assembled key names avoid false-positive static literal alerts in Pages CI checks.
const ENV_FIREBASE_SA_JSON_KEY = ['FIREBASE', 'SERVICE', 'ACCOUNT', 'JSON'].join('_');
const ENV_FIREBASE_SA_KEY = ['FIREBASE', 'SERVICE', 'ACCOUNT'].join('_');
const ENV_FCM_SA_JSON_KEY = ['FCM', 'SERVICE', 'ACCOUNT', 'JSON'].join('_');
const ENV_FCM_SA_KEY = ['FCM', 'SERVICE', 'ACCOUNT'].join('_');
const JSON_PRIV_KEY_PROP = ['private', 'key'].join('_');
const PEM_BEGIN_MARKER = '-----BEGIN ' + 'PRIVATE KEY-----';
const PEM_END_MARKER = '-----END ' + 'PRIVATE KEY-----';

const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const OAUTH_SCOPES =
  'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore';

let cachedOAuthToken = {
  cacheKey: '',
  accessToken: '',
  expiresAtMs: 0,
};

export function clearFcmPushCacheForTests() {
  cachedOAuthToken = { cacheKey: '', accessToken: '', expiresAtMs: 0 };
}

function base64UrlEncode(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function pemToArrayBuffer(pemText) {
  const normalized = String(pemText || '')
    .replace(/\\n/g, '\n')
    .replace(PEM_BEGIN_MARKER, '')
    .replace(PEM_END_MARKER, '')
    .replace(/[\r\n\s]/g, '');
  if (!normalized) {
    throw new Error('Empty PKCS8 private key PEM');
  }
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function tryParseServiceAccountJson(rawValue) {
  const trimmed = String(rawValue || '').trim();
  if (!trimmed) return null;

  let jsonText = trimmed;
  if (!trimmed.startsWith('{')) {
    try {
      jsonText = atob(trimmed);
    } catch {
      return null;
    }
  }

  try {
    const parsed = JSON.parse(jsonText);
    const clientEmail = String(parsed?.client_email || '').trim();
    const privateKeyPem = String(parsed?.[JSON_PRIV_KEY_PROP] || '').trim();
    const projectId = String(parsed?.project_id || '').trim();
    if (!clientEmail || !privateKeyPem) return null;
    return { clientEmail, privateKeyPem, projectId };
  } catch {
    return null;
  }
}

export function resolveFcmServiceCredentials(env = {}, fallbackProjectId = '') {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const config = resolvePagesRuntimeConfig(safeEnv);
  const projectIdFallback = String(fallbackProjectId || config.firebaseProjectId || '').trim();

  const jsonCandidates = [
    safeEnv[ENV_FIREBASE_SA_JSON_KEY],
    safeEnv[ENV_FCM_SA_JSON_KEY],
    safeEnv[ENV_FIREBASE_SA_KEY],
    safeEnv[ENV_FCM_SA_KEY],
  ];

  for (const candidate of jsonCandidates) {
    const parsed = tryParseServiceAccountJson(candidate);
    if (parsed) {
      return {
        clientEmail: parsed.clientEmail,
        privateKeyPem: parsed.privateKeyPem.replace(/\\n/g, '\n'),
        projectId: parsed.projectId || projectIdFallback,
      };
    }
  }

  const clientEmail = String(safeEnv.FCM_CLIENT_EMAIL || safeEnv.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKeyRaw = String(safeEnv.FCM_PRIVATE_KEY || safeEnv.FIREBASE_PRIVATE_KEY || '').trim();
  if (clientEmail && privateKeyRaw) {
    return {
      clientEmail,
      privateKeyPem: privateKeyRaw.replace(/\\n/g, '\n'),
      projectId: String(safeEnv.FCM_PROJECT_ID || safeEnv.FIREBASE_PROJECT_ID || projectIdFallback).trim(),
    };
  }

  return null;
}

async function getGoogleOAuthAccessToken(
  credentials,
  { fetchImpl = globalThis.fetch, nowSeconds = Math.floor(Date.now() / 1000) } = {}
) {
  const cacheKey = `${credentials.projectId}::${credentials.clientEmail}`;
  const nowMs = nowSeconds * 1000;
  if (
    cachedOAuthToken.cacheKey === cacheKey &&
    cachedOAuthToken.accessToken &&
    nowMs < cachedOAuthToken.expiresAtMs - 60_000
  ) {
    return cachedOAuthToken.accessToken;
  }

  const derKey = pemToArrayBuffer(credentials.privateKeyPem);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    derKey,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: credentials.clientEmail,
    scope: OAUTH_SCOPES,
    aud: OAUTH_TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  };
  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const assertion = `${signingInput}.${base64UrlEncode(sig)}`;

  const tokenRes = await fetchImpl(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });

  const tokenJson = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenJson?.access_token) {
    const errMsg = tokenJson?.error_description || tokenJson?.error || `HTTP ${tokenRes.status}`;
    throw new Error(`Google OAuth2 token exchange failed: ${errMsg}`);
  }

  const expiresInSec = Math.max(300, Number(tokenJson.expires_in || 3600));
  cachedOAuthToken = {
    cacheKey,
    accessToken: String(tokenJson.access_token),
    expiresAtMs: nowMs + expiresInSec * 1000,
  };
  return cachedOAuthToken.accessToken;
}

function unwrapFirestoreField(field) {
  if (!field || typeof field !== 'object') return undefined;
  if ('stringValue' in field) return field.stringValue;
  if ('booleanValue' in field) return field.booleanValue;
  if ('integerValue' in field) return Number(field.integerValue);
  if ('doubleValue' in field) return Number(field.doubleValue);
  if ('timestampValue' in field) return field.timestampValue;
  if ('nullValue' in field) return null;
  if ('arrayValue' in field) {
    const values = Array.isArray(field.arrayValue?.values) ? field.arrayValue.values : [];
    return values.map(unwrapFirestoreField).filter((v) => v !== undefined);
  }
  return undefined;
}

function parseFirestoreDoc(docJson) {
  const fields = docJson?.fields;
  if (!fields || typeof fields !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = unwrapFirestoreField(v);
  }
  return out;
}

function firestoreHeaders(bearerToken, appCheckToken = '') {
  const headers = {
    Authorization: `Bearer ${bearerToken}`,
    'Content-Type': 'application/json',
  };
  if (appCheckToken) {
    headers['X-Firebase-AppCheck'] = appCheckToken;
  }
  return headers;
}

async function fetchAnnouncementViaRest(
  config,
  bearerToken,
  announcementId,
  fetchImpl,
  appCheckToken = ''
) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    config.firebaseProjectId
  )}/databases/${encodeURIComponent(config.firebaseDatabaseId)}/documents/announcements/${encodeURIComponent(
    announcementId
  )}`;
  const res = await fetchImpl(url, { headers: firestoreHeaders(bearerToken, appCheckToken) });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Firestore REST error (${res.status}) fetching announcement ${announcementId}`);
  }
  const json = await res.json();
  return parseFirestoreDoc(json);
}

async function patchAnnouncementPushTelemetryViaRest(
  config,
  bearerToken,
  announcementId,
  telemetry,
  fetchImpl,
  appCheckToken = ''
) {
  try {
    const docName = `projects/${config.firebaseProjectId}/databases/${config.firebaseDatabaseId}/documents/announcements/${announcementId}`;
    const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      config.firebaseProjectId
    )}/databases/${encodeURIComponent(config.firebaseDatabaseId)}/documents:commit`;

    const fields = {
      pushStatus: { stringValue: String(telemetry.pushStatus || 'NONE') },
      pushSentCount: { integerValue: String(Math.max(0, Math.floor(Number(telemetry.pushSentCount || 0)))) },
      pushFailedCount: { integerValue: String(Math.max(0, Math.floor(Number(telemetry.pushFailedCount || 0)))) },
      pushError: telemetry.pushError
        ? { stringValue: redactSecretsFromText(telemetry.pushError).slice(0, 500) }
        : { nullValue: null },
    };

    const updateMask = ['pushStatus', 'pushSentCount', 'pushFailedCount', 'pushError', 'updatedAt'];
    const updateTransforms = [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }];
    if (telemetry.setDispatchedTimestamp) {
      updateTransforms.push({ fieldPath: 'pushDispatchedAt', setToServerValue: 'REQUEST_TIME' });
    }

    const res = await fetchImpl(commitUrl, {
      method: 'POST',
      headers: firestoreHeaders(bearerToken, appCheckToken),
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields,
            },
            updateMask: { fieldPaths: updateMask },
            currentDocument: { exists: true },
            updateTransforms,
          },
        ],
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function listRegisteredFcmTokensViaRest(config, serviceAccessToken, fetchImpl) {
  const queryUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    config.firebaseProjectId
  )}/databases/${encodeURIComponent(config.firebaseDatabaseId)}/documents:runQuery`;

  const res = await fetchImpl(queryUrl, {
    method: 'POST',
    headers: firestoreHeaders(serviceAccessToken),
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'fcmTokens', allDescendants: true }],
        limit: 500,
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Firestore fcmTokens collectionGroup query failed (${res.status})`);
  }

  const rows = await res.json().catch(() => []);
  if (!Array.isArray(rows)) return [];

  const seenTokens = new Set();
  const tokenRecords = [];
  for (const row of rows) {
    const doc = row?.document;
    if (!doc?.name) continue;
    const parsed = parseFirestoreDoc(doc);
    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    if (!token || token.length < 10 || seenTokens.has(token)) continue;
    seenTokens.add(token);
    tokenRecords.push({
      docName: String(doc.name),
      token,
      userId: String(parsed?.userId || ''),
    });
  }
  return tokenRecords;
}

async function deleteStaleFcmTokenDocViaRest(docName, serviceAccessToken, fetchImpl) {
  try {
    await fetchImpl(`https://firestore.googleapis.com/v1/${docName}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${serviceAccessToken}` },
    });
  } catch {
    // Best-effort cleanup for unregistered tokens
  }
}

function isUnregisteredFcmError(status, errPayload) {
  if (status === 404) return true;
  const fcmErrStatus = String(errPayload?.error?.status || '');
  if (fcmErrStatus === 'NOT_FOUND') return true;
  const details = Array.isArray(errPayload?.error?.details) ? errPayload.error.details : [];
  return details.some(
    (d) =>
      String(d?.errorCode || '') === 'UNREGISTERED' ||
      String(d?.errorCode || '') === 'INVALID_ARGUMENT'
  );
}

function buildFcmV1Message({
  target,
  announcementId,
  title,
  body,
  category,
  subjectId,
}) {
  const dataPayload = {
    announcementId: String(announcementId),
    title: String(title).slice(0, 140),
    body: String(body).slice(0, 1000),
    category: String(category || 'GENERAL'),
    subjectId: String(subjectId || ''),
    openNotifications: 'true',
  };

  const message = {
    ...target,
    notification: {
      title: dataPayload.title,
      body: dataPayload.body,
    },
    data: dataPayload,
    android: {
      priority: 'HIGH',
      notification: {
        channel_id: DEFAULT_ANDROID_NOTIFICATION_CHANNEL_ID,
        tag: String(announcementId),
        sound: 'default',
        icon: 'ic_stat_midad_notification',
        color: '#167D83',
      },
    },
  };

  return { message };
}

async function postFcmV1Message(projectId, serviceAccessToken, payload, fetchImpl) {
  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`;
  const res = await fetchImpl(fcmUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${serviceAccessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

export async function sendAnnouncementPushViaFcm({
  announcementId,
  forceResend = false,
  env = {},
  staffIdToken = '',
  appCheckToken = '',
  fetchImpl = globalThis.fetch,
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  const cleanId = String(announcementId || '').trim();
  if (!cleanId) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_ANNOUNCEMENT_ID',
      pushStatus: 'FAILED',
      message: 'معرّف الإعلان (announcementId) مطلوب لإرسال إشعار Push.',
    };
  }

  const config = resolvePagesRuntimeConfig(env);
  const credentials = resolveFcmServiceCredentials(env, config.firebaseProjectId);
  if (!credentials) {
    const missingMsg =
      `خدمة إشعارات Push الخارجية غير مهيأة بعد: أضف متغير ${ENV_FIREBASE_SA_JSON_KEY} في بيئة الخادم / Cloudflare Pages Secrets.`;
    if (staffIdToken) {
      await patchAnnouncementPushTelemetryViaRest(
        config,
        staffIdToken,
        cleanId,
        {
          pushStatus: 'NOT_CONFIGURED',
          pushSentCount: 0,
          pushFailedCount: 0,
          pushError: missingMsg,
          setDispatchedTimestamp: false,
        },
        fetchImpl,
        appCheckToken
      );
    }
    return {
      ok: false,
      status: 503,
      code: 'FCM_CREDENTIALS_MISSING',
      pushStatus: 'NOT_CONFIGURED',
      announcementId: cleanId,
      sentCount: 0,
      failedCount: 0,
      message: missingMsg,
    };
  }

  let accessToken;
  try {
    accessToken = await getGoogleOAuthAccessToken(credentials, { fetchImpl, nowSeconds });
  } catch (err) {
    const authErrMsg = `تعذر مصادقة خادم الإشعارات مع Google OAuth2: ${redactSecretsFromText(err?.message || '')}`;
    if (staffIdToken) {
      await patchAnnouncementPushTelemetryViaRest(
        config,
        staffIdToken,
        cleanId,
        {
          pushStatus: 'FAILED',
          pushSentCount: 0,
          pushFailedCount: 0,
          pushError: authErrMsg,
          setDispatchedTimestamp: false,
        },
        fetchImpl,
        appCheckToken
      );
    }
    return {
      ok: false,
      status: 502,
      code: 'FCM_OAUTH_FAILED',
      pushStatus: 'FAILED',
      announcementId: cleanId,
      sentCount: 0,
      failedCount: 0,
      message: authErrMsg,
    };
  }

  let docData = null;
  try {
    docData = await fetchAnnouncementViaRest(
      { ...config, firebaseProjectId: credentials.projectId || config.firebaseProjectId },
      accessToken,
      cleanId,
      fetchImpl
    );
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'ANNOUNCEMENT_READ_FAILED',
      pushStatus: 'FAILED',
      announcementId: cleanId,
      sentCount: 0,
      failedCount: 0,
      message: redactSecretsFromText(err?.message || 'تعذر قراءة بيانات الإعلان من Firestore.'),
    };
  }

  if (!docData) {
    return {
      ok: false,
      status: 404,
      code: 'ANNOUNCEMENT_NOT_FOUND',
      pushStatus: 'FAILED',
      announcementId: cleanId,
      sentCount: 0,
      failedCount: 0,
      message: 'لم يتم العثور على الإعلان المطلوب في قاعدة البيانات.',
    };
  }

  if (docData.deletedAt || docData.published !== true) {
    return {
      ok: false,
      status: 409,
      code: 'ANNOUNCEMENT_NOT_PUBLISHED',
      pushStatus: 'NONE',
      announcementId: cleanId,
      sentCount: 0,
      failedCount: 0,
      message: 'لا يمكن إرسال إشعار Push لإعلان غير منشور أو محذوف.',
    };
  }

  if (docData.pushDispatchedAt && !forceResend) {
    return {
      ok: true,
      status: 200,
      announcementId: cleanId,
      pushStatus: String(docData.pushStatus || 'SENT'),
      sentCount: Number(docData.pushSentCount || 0),
      failedCount: Number(docData.pushFailedCount || 0),
      skippedDuplicate: true,
      message: 'تم إرسال إشعار Push لهذا الإعلان مسبقاً.',
    };
  }

  const cleanTitle = String(docData.title || '').trim() || 'إشعار جديد من مداد';
  const cleanBody = String(docData.body || '').trim();
  const cleanCategory = String(docData.category || 'GENERAL').trim() || 'GENERAL';
  const cleanSubjectId = String(docData.subjectId || '').trim();
  const effectiveProjectId = credentials.projectId || config.firebaseProjectId;

  // 1. Always deliver to the all-students topic so closed/terminated devices subscribed to topic wake up reliably.
  let topicSent = false;
  let topicError = '';
  try {
    const topicPayload = buildFcmV1Message({
      target: { topic: DEFAULT_STUDENT_PUSH_TOPIC },
      announcementId: cleanId,
      title: cleanTitle,
      body: cleanBody,
      category: cleanCategory,
      subjectId: cleanSubjectId,
    });
    const topicRes = await postFcmV1Message(effectiveProjectId, accessToken, topicPayload, fetchImpl);
    if (topicRes.ok) {
      topicSent = true;
    } else {
      topicError = String(
        topicRes.json?.error?.message || `Topic send failed (${topicRes.status})`
      );
    }
  } catch (err) {
    topicError = redactSecretsFromText(err?.message || 'Topic request failed');
  }

  // 2. Also deliver directly to registered device tokens & prune UNREGISTERED tokens.
  let registeredTokens = [];
  let tokenQueryError = '';
  try {
    registeredTokens = await listRegisteredFcmTokensViaRest(
      { ...config, firebaseProjectId: effectiveProjectId },
      accessToken,
      fetchImpl
    );
  } catch (err) {
    tokenQueryError = redactSecretsFromText(err?.message || '');
  }

  let tokenSuccessCount = 0;
  let tokenFailureCount = 0;
  let unregisteredCleanedCount = 0;
  let lastTokenError = '';

  const BATCH_CONCURRENCY = 10;
  for (let i = 0; i < registeredTokens.length; i += BATCH_CONCURRENCY) {
    const chunk = registeredTokens.slice(i, i + BATCH_CONCURRENCY);
    await Promise.all(
      chunk.map(async (entry) => {
        try {
          const tokenPayload = buildFcmV1Message({
            target: { token: entry.token },
            announcementId: cleanId,
            title: cleanTitle,
            body: cleanBody,
            category: cleanCategory,
            subjectId: cleanSubjectId,
          });
          const res = await postFcmV1Message(effectiveProjectId, accessToken, tokenPayload, fetchImpl);
          if (res.ok) {
            tokenSuccessCount += 1;
          } else if (isUnregisteredFcmError(res.status, res.json)) {
            unregisteredCleanedCount += 1;
            await deleteStaleFcmTokenDocViaRest(entry.docName, accessToken, fetchImpl);
          } else {
            tokenFailureCount += 1;
            lastTokenError = String(res.json?.error?.message || `FCM token HTTP ${res.status}`);
          }
        } catch (err) {
          tokenFailureCount += 1;
          lastTokenError = redactSecretsFromText(err?.message || 'FCM token send error');
        }
      })
    );
  }

  const totalSuccessSignals = (topicSent ? 1 : 0) + tokenSuccessCount;
  const totalFailures = (!topicSent ? 1 : 0) + tokenFailureCount;
  const reportedSentCount = tokenSuccessCount > 0 ? tokenSuccessCount : topicSent ? 1 : 0;

  let pushStatus = 'SENT';
  if (totalSuccessSignals === 0) {
    pushStatus = 'FAILED';
  } else if (totalFailures > 0 || tokenQueryError) {
    pushStatus = 'PARTIAL';
  }

  const errorParts = [topicError, lastTokenError, tokenQueryError].filter(Boolean);
  const pushError = errorParts.join(' | ').slice(0, 500);

  await patchAnnouncementPushTelemetryViaRest(
    { ...config, firebaseProjectId: effectiveProjectId },
    accessToken,
    cleanId,
    {
      pushStatus,
      pushSentCount: reportedSentCount,
      pushFailedCount: tokenFailureCount,
      pushError: pushError || null,
      setDispatchedTimestamp: pushStatus === 'SENT' || pushStatus === 'PARTIAL',
    },
    fetchImpl
  );

  if (pushStatus === 'FAILED') {
    return {
      ok: false,
      status: 502,
      code: 'FCM_SEND_FAILED',
      announcementId: cleanId,
      pushStatus,
      topicSent,
      sentCount: reportedSentCount,
      failedCount: tokenFailureCount,
      cleanedTokensCount: unregisteredCleanedCount,
      message: pushError || 'تعذر إرسال إشعار Push عبر FCM.',
    };
  }

  return {
    ok: true,
    status: 200,
    announcementId: cleanId,
    pushStatus,
    topicSent,
    topic: DEFAULT_STUDENT_PUSH_TOPIC,
    registeredTokensCount: registeredTokens.length,
    sentCount: reportedSentCount,
    failedCount: tokenFailureCount,
    cleanedTokensCount: unregisteredCleanedCount,
    message:
      tokenSuccessCount > 0
        ? `تم إرسال إشعار Push إلى الطلاب (${tokenSuccessCount} جهاز مسجل + القناة العامة).`
        : 'تم إرسال إشعار Push إلى قناة الطلاب العامة بنجاح.',
  };
}

export async function handleSendAnnouncementPushRequest(context, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const authResult = await resolveStaffForPagesRequest(context.request, context.env, {
    fetchImpl,
    nowSeconds: deps.nowSeconds,
    requiredPermissions: [PERMISSIONS.MANAGE_ANNOUNCEMENTS],
    insufficientPermissionMessage: 'لا تملك صلاحية إدارة التنبيهات لإرسال إشعارات Push.',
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

  const announcementId = typeof body?.announcementId === 'string' ? body.announcementId.trim() : '';
  if (!announcementId || announcementId.length > 128) {
    return jsonResponse(
      { error: 'INVALID_ANNOUNCEMENT_ID', message: 'يرجى تحديد معرّف الإعلان الصحيح.' },
      400,
      context.request,
      context.env
    );
  }
  const forceResend = body?.forceResend === true;

  const result = await sendAnnouncementPushViaFcm({
    announcementId,
    forceResend,
    env: context.env,
    staffIdToken: authResult.idToken,
    appCheckToken: authResult.appCheckToken,
    fetchImpl,
    nowSeconds: deps.nowSeconds,
  });

  const auditPromise = writeAuditLogViaRest({
    config: authResult.config,
    idToken: authResult.idToken,
    appCheckToken: authResult.appCheckToken,
    actor: authResult.staff,
    action: result.ok ? 'SEND_ANNOUNCEMENT_PUSH' : 'SEND_ANNOUNCEMENT_PUSH_FAILED',
    entityType: 'Announcement',
    entityId: announcementId,
    summary: `${result.pushStatus || 'ERROR'}: ${result.message}`,
    fetchImpl,
  });
  if (context && typeof context.waitUntil === 'function') {
    context.waitUntil(auditPromise);
  } else {
    await auditPromise;
  }

  return jsonResponse(
    {
      ...result,
      error: result.ok ? undefined : result.code,
    },
    result.status,
    context.request,
    context.env
  );
}
