import type { BottomNavConfigItem, PlatformConfig, StaffRole, StaffSession, StorageProviderId } from '../types.ts';
import {
  runClientAdminDiagnostic,
  type ClientAdminAccessDiagnosis,
  type IdTokenResultLike,
  type OwnAdminDocSnapshotLike,
} from './staffRole.ts';

export const MIDAD_NAMED_FIRESTORE_DB_ID = 'ai-studio-android-abk-452af8d1-cf14-40e7-aead-48a40e7f239d';
export const PLATFORM_CONFIG_DOC_PATH = 'platformConfig/main';

export const PLATFORM_CONFIG_REQUIRED_BASE_KEYS = [
  'platformName',
  'homeHeadline',
  'primaryColorHex',
  'secondaryColorHex',
] as const;

export const PLATFORM_CONFIG_BRANDING_KEYS = [
  'platformName',
  'platformTagline',
  'homeHeadline',
  'welcomeTitle',
  'welcomeSubtitle',
  'logoUrl',
  'heroBannerUrl',
  'primaryColorHex',
  'secondaryColorHex',
  'accentColorHex',
  'bottomNavItems',
] as const;

export const PLATFORM_CONFIG_TOGGLE_KEYS = [
  'allowOfflinePdf',
  'showAnnouncements',
  'showContinueWatching',
  'maintenanceMode',
] as const;

export const PLATFORM_CONFIG_STORAGE_KEYS = [
  'r2WorkerBaseUrl',
  'maxVideoSizeMb',
  'maxPdfSizeMb',
  'maxImageSizeMb',
  'b2StorageLimitGb',
  'b2Enabled',
  'primaryStorageProvider',
  'totalStorageLimitGb',
] as const;

export const PLATFORM_CONFIG_ALLOWED_KEYS = new Set<string>([
  ...PLATFORM_CONFIG_BRANDING_KEYS,
  ...PLATFORM_CONFIG_TOGGLE_KEYS,
  ...PLATFORM_CONFIG_STORAGE_KEYS,
  'r2StorageLimitGb', // Accepted only when reading legacy docs; never written by Admin Portal.
  'updatedBy',
  'updatedAt',
]);

export function findStrayPlatformConfigKeys(rawDoc?: Record<string, unknown> | null): string[] {
  if (!rawDoc || typeof rawDoc !== 'object') return [];
  return Object.keys(rawDoc).filter((key) => !PLATFORM_CONFIG_ALLOWED_KEYS.has(key));
}

const FORBIDDEN_SECRET_KEYS = new Set([
  'b2keyid',
  'b2applicationkey',
  'b2_key_id',
  'b2_application_key',
  'b2secret',
  'b2secretkey',
  'r2accesskeyid',
  'r2secretaccesskey',
  'r2_access_key_id',
  'r2_secret_access_key',
  'secretaccesskey',
  'accesskeyid',
  'applicationkey',
  'apisecret',
  'privatekey',
]);

export const DEFAULT_PLATFORM_BASE_FALLBACK = {
  platformName: 'مداد التعليمية',
  platformTagline: 'طريقك نحو التفوق',
  homeHeadline: 'ماذا تدرس اليوم؟',
  welcomeTitle: 'ابدأ رحلتك التعليمية اليوم',
  welcomeSubtitle: 'دروس مرئية، شروحات لعدة أساتذة، ملخصات واختبارات تفاعلية',
  primaryColorHex: '#142A43',
  secondaryColorHex: '#167D83',
  accentColorHex: '#C7A15A',
} as const;

export type PlatformConfigWriteScope = 'full' | 'branding' | 'general';

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeBoundedString(
  value: unknown,
  fallback: string,
  maxLen: number,
  allowEmpty: boolean
): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return allowEmpty ? '' : fallback;
  }
  return trimmed.slice(0, maxLen);
}

export function normalizeHexColor(value: unknown, fallback: string, allowEmpty = false): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed && allowEmpty) return '';
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  return fallback;
}

function normalizeStorageProvider(_value: unknown): StorageProviderId {
  return 'b2';
}

function sanitizeBottomNavItems(items: unknown): BottomNavConfigItem[] | undefined {
  if (!Array.isArray(items)) return undefined;
  return items.slice(0, 8).map((raw, index) => {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Partial<BottomNavConfigItem>;
    return {
      route: typeof item.route === 'string' && item.route.trim() ? item.route.trim().slice(0, 40) : `tab_${index + 1}`,
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 40) : 'قسم',
      iconKey: typeof item.iconKey === 'string' && item.iconKey.trim() ? item.iconKey.trim().slice(0, 40) : 'home',
      visible: item.visible !== false,
      sortOrder: clampInt(item.sortOrder, index + 1, 0, 100),
    };
  });
}

export function assertNoStorageSecretsInConfig(input: Record<string, unknown>): void {
  for (const [key, val] of Object.entries(input)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (FORBIDDEN_SECRET_KEYS.has(normalizedKey) && val !== undefined && val !== null && val !== '') {
      throw new Error(
        `ممنوع حفظ مفاتيح Backblaze B2 أو أسرار التخزين داخل Firestore (${key}). أضفها في Cloudflare Worker Secrets فقط.`
      );
    }
  }
}

export function extractBrandingPlatformUpdates(config: Partial<PlatformConfig>): Partial<PlatformConfig> {
  const out: Partial<PlatformConfig> = {};
  for (const key of PLATFORM_CONFIG_BRANDING_KEYS) {
    if (key in config && config[key] !== undefined) {
      (out as Record<string, unknown>)[key] = config[key];
    }
  }
  return out;
}

export function extractGeneralToggleUpdates(config: Partial<PlatformConfig>): Partial<PlatformConfig> {
  const out: Partial<PlatformConfig> = {};
  for (const key of PLATFORM_CONFIG_REQUIRED_BASE_KEYS) {
    if (key in config && config[key] !== undefined) {
      (out as Record<string, unknown>)[key] = config[key];
    }
  }
  for (const key of PLATFORM_CONFIG_TOGGLE_KEYS) {
    if (key in config && config[key] !== undefined) {
      (out as Record<string, unknown>)[key] = config[key];
    }
  }
  return out;
}

export function buildSanitizedPlatformConfigPayload({
  config,
  scope = 'full',
  updatedBy,
  updatedAt,
}: {
  config: Partial<PlatformConfig> & Record<string, unknown>;
  scope?: PlatformConfigWriteScope;
  updatedBy: string;
  updatedAt: unknown;
}): Record<string, unknown> {
  assertNoStorageSecretsInConfig(config);

  const cleanUid = normalizeBoundedString(updatedBy, 'admin', 128, false);
  const payload: Record<string, unknown> = {
    platformName: normalizeBoundedString(
      config.platformName,
      DEFAULT_PLATFORM_BASE_FALLBACK.platformName,
      60,
      false
    ),
    homeHeadline: normalizeBoundedString(
      config.homeHeadline,
      DEFAULT_PLATFORM_BASE_FALLBACK.homeHeadline,
      100,
      false
    ),
    primaryColorHex: normalizeHexColor(
      config.primaryColorHex,
      DEFAULT_PLATFORM_BASE_FALLBACK.primaryColorHex
    ),
    secondaryColorHex: normalizeHexColor(
      config.secondaryColorHex,
      DEFAULT_PLATFORM_BASE_FALLBACK.secondaryColorHex
    ),
    updatedBy: cleanUid,
    updatedAt,
  };

  if (scope === 'full' || scope === 'branding') {
    payload.platformTagline = normalizeBoundedString(
      config.platformTagline,
      DEFAULT_PLATFORM_BASE_FALLBACK.platformTagline,
      100,
      true
    );
    payload.welcomeTitle = normalizeBoundedString(
      config.welcomeTitle,
      DEFAULT_PLATFORM_BASE_FALLBACK.welcomeTitle,
      140,
      true
    );
    payload.welcomeSubtitle = normalizeBoundedString(
      config.welcomeSubtitle,
      DEFAULT_PLATFORM_BASE_FALLBACK.welcomeSubtitle,
      300,
      true
    );
    if (config.logoUrl !== undefined && config.logoUrl !== null) {
      payload.logoUrl = normalizeBoundedString(config.logoUrl, '', 1000, true);
    }
    if (config.heroBannerUrl !== undefined && config.heroBannerUrl !== null) {
      payload.heroBannerUrl = normalizeBoundedString(config.heroBannerUrl, '', 1000, true);
    }
    if (config.accentColorHex !== undefined) {
      payload.accentColorHex =
        config.accentColorHex === null
          ? null
          : normalizeHexColor(config.accentColorHex, DEFAULT_PLATFORM_BASE_FALLBACK.accentColorHex, true);
    }
    const navItems = sanitizeBottomNavItems(config.bottomNavItems);
    if (navItems) {
      payload.bottomNavItems = navItems;
    }
  }

  if (scope === 'full' || scope === 'general') {
    if (config.allowOfflinePdf !== undefined) {
      payload.allowOfflinePdf = Boolean(config.allowOfflinePdf);
    }
    if (config.showAnnouncements !== undefined) {
      payload.showAnnouncements = Boolean(config.showAnnouncements);
    }
    if (config.showContinueWatching !== undefined) {
      payload.showContinueWatching = Boolean(config.showContinueWatching);
    }
    if (config.maintenanceMode !== undefined) {
      payload.maintenanceMode = Boolean(config.maintenanceMode);
    }
  }

  if (scope === 'full') {
    if (config.r2WorkerBaseUrl !== undefined && config.r2WorkerBaseUrl !== null) {
      payload.r2WorkerBaseUrl = String(config.r2WorkerBaseUrl)
        .trim()
        .replace(/\/+$/g, '')
        .slice(0, 1000);
    }
    if (config.maxVideoSizeMb !== undefined) {
      payload.maxVideoSizeMb = clampInt(config.maxVideoSizeMb, 200, 1, 2048);
    }
    if (config.maxPdfSizeMb !== undefined) {
      payload.maxPdfSizeMb = clampInt(config.maxPdfSizeMb, 100, 1, 1024);
    }
    if (config.maxImageSizeMb !== undefined) {
      payload.maxImageSizeMb = clampInt(config.maxImageSizeMb, 20, 1, 256);
    }
    const safeB2Enabled = config.b2Enabled === true;
    const safeB2Limit = clampInt(config.b2StorageLimitGb, 10, 1, 500);
    if (config.b2StorageLimitGb !== undefined) {
      payload.b2StorageLimitGb = safeB2Limit;
    }
    if (config.b2Enabled !== undefined) {
      payload.b2Enabled = safeB2Enabled;
    }
    if (config.primaryStorageProvider !== undefined || config.b2Enabled !== undefined) {
      payload.primaryStorageProvider = normalizeStorageProvider(config.primaryStorageProvider);
    }
    if (config.totalStorageLimitGb !== undefined || config.b2StorageLimitGb !== undefined) {
      payload.totalStorageLimitGb = safeB2Limit;
    }
  }

  return payload;
}

export function payloadIncludesStorageSettings(payload: Record<string, unknown>): boolean {
  return PLATFORM_CONFIG_STORAGE_KEYS.some((key) => key in payload);
}

export interface PlatformConfigRuleValidationResult {
  valid: boolean;
  errors: string[];
  includesStorageSettings: boolean;
}

function checkOptionalStringRule(
  payload: Record<string, unknown>,
  key: string,
  maxLen: number,
  errors: string[]
): void {
  if (!(key in payload) || payload[key] === null || payload[key] === undefined) return;
  const val = payload[key];
  if (typeof val !== 'string' || val.length > maxLen) {
    errors.push(`الحقل ${key} يجب أن يكون نصاً لا يتجاوز ${maxLen} حرفاً.`);
  }
}

function checkOptionalIntRange(
  payload: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  errors: string[]
): void {
  if (!(key in payload) || payload[key] === undefined) return;
  const val = payload[key];
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    errors.push(`الحقل ${key} يجب أن يكون عدداً صحيحاً بين ${min} و ${max}.`);
  }
}

export function validatePlatformConfigAgainstRules(
  payload: Record<string, unknown>,
  scope: PlatformConfigWriteScope = 'full'
): PlatformConfigRuleValidationResult {
  const errors: string[] = [];
  const includesStorage = payloadIncludesStorageSettings(payload);

  try {
    assertNoStorageSecretsInConfig(payload);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'حقول سرية غير مسموح بتخزينها في Firestore.');
  }

  for (const key of Object.keys(payload)) {
    if (!PLATFORM_CONFIG_ALLOWED_KEYS.has(key)) {
      errors.push(`الحقل (${key}) غير مدرج ضمن قائمة الحقول المسموحة في قواعد Firestore لـ platformConfig/main.`);
    }
  }

  if (scope !== 'full' && includesStorage) {
    errors.push('لا يُسمح بتضمين حقول التخزين ضمن نطاق التحديث العام أو الهوية فقط.');
  }

  if (typeof payload.platformName !== 'string' || payload.platformName.length < 1 || payload.platformName.length > 60) {
    errors.push('الحقل platformName مطلوب ويجب أن يكون نصاً بين 1 و 60 حرفاً.');
  }
  if (typeof payload.homeHeadline !== 'string' || payload.homeHeadline.length < 1 || payload.homeHeadline.length > 100) {
    errors.push('الحقل homeHeadline مطلوب ويجب أن يكون نصاً بين 1 و 100 حرف.');
  }
  if (typeof payload.primaryColorHex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(payload.primaryColorHex)) {
    errors.push('الحقل primaryColorHex يجب أن يكون لون Hex صالحاً بصيغة #RRGGBB.');
  }
  if (typeof payload.secondaryColorHex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(payload.secondaryColorHex)) {
    errors.push('الحقل secondaryColorHex يجب أن يكون لون Hex صالحاً بصيغة #RRGGBB.');
  }
  if (typeof payload.updatedBy !== 'string' || payload.updatedBy.length < 1 || payload.updatedBy.length > 128) {
    errors.push('الحقل updatedBy مطلوب ويجب أن يطابق معرف المشرف (1-128 حرفاً).');
  }
  if (!('updatedAt' in payload) || payload.updatedAt === undefined || payload.updatedAt === null) {
    errors.push('الحقل updatedAt (serverTimestamp) مطلوب في قواعد Firestore.');
  }

  checkOptionalStringRule(payload, 'platformTagline', 100, errors);
  checkOptionalStringRule(payload, 'welcomeTitle', 140, errors);
  checkOptionalStringRule(payload, 'welcomeSubtitle', 300, errors);
  checkOptionalStringRule(payload, 'logoUrl', 1000, errors);
  checkOptionalStringRule(payload, 'heroBannerUrl', 1000, errors);

  if (
    'accentColorHex' in payload &&
    payload.accentColorHex !== null &&
    payload.accentColorHex !== '' &&
    (typeof payload.accentColorHex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(payload.accentColorHex))
  ) {
    errors.push('الحقل accentColorHex يجب أن يكون فارغاً أو لون Hex بصيغة #RRGGBB.');
  }

  if ('bottomNavItems' in payload && payload.bottomNavItems !== undefined) {
    if (!Array.isArray(payload.bottomNavItems) || payload.bottomNavItems.length > 8) {
      errors.push('الحقل bottomNavItems يجب أن يكون مصفوفة لا تتجاوز 8 عناصر.');
    }
  }

  for (const boolKey of ['allowOfflinePdf', 'showAnnouncements', 'showContinueWatching', 'maintenanceMode', 'b2Enabled']) {
    if (boolKey in payload && payload[boolKey] !== undefined && typeof payload[boolKey] !== 'boolean') {
      errors.push(`الحقل ${boolKey} يجب أن يكون منطقياً (boolean).`);
    }
  }

  if ('r2WorkerBaseUrl' in payload && payload.r2WorkerBaseUrl !== null && payload.r2WorkerBaseUrl !== undefined) {
    if (
      typeof payload.r2WorkerBaseUrl !== 'string' ||
      payload.r2WorkerBaseUrl.length > 1000 ||
      (payload.r2WorkerBaseUrl !== '' && !/^https:\/\/.+/.test(payload.r2WorkerBaseUrl))
    ) {
      errors.push('الحقل r2WorkerBaseUrl يجب أن يكون فارغاً أو رابط HTTPS يبدأ بـ https:// (حتى 1000 حرف).');
    }
  }

  checkOptionalIntRange(payload, 'maxVideoSizeMb', 1, 2048, errors);
  checkOptionalIntRange(payload, 'maxPdfSizeMb', 1, 1024, errors);
  checkOptionalIntRange(payload, 'maxImageSizeMb', 1, 256, errors);
  checkOptionalIntRange(payload, 'b2StorageLimitGb', 1, 500, errors);
  checkOptionalIntRange(payload, 'totalStorageLimitGb', 1, 1000, errors);

  if (
    'primaryStorageProvider' in payload &&
    payload.primaryStorageProvider !== null &&
    payload.primaryStorageProvider !== undefined &&
    payload.primaryStorageProvider !== 'b2'
  ) {
    errors.push("الحقل primaryStorageProvider يجب أن يكون 'b2' فقط.");
  }

  return {
    valid: errors.length === 0,
    errors,
    includesStorageSettings: includesStorage,
  };
}

export interface AppCheckProbeSnapshot {
  siteKeyConfigured: boolean;
  sdkInitialized: boolean;
  initError: string | null;
  tokenReady: boolean | null;
  tokenError: string | null;
}

export type PlatformConfigPreflightReasonCode =
  | 'READY'
  | 'SCHEMA_VALIDATION_FAILED'
  | 'WRONG_DATABASE_ID'
  | 'NOT_SIGNED_IN'
  | 'ACCESS_DENIED'
  | 'NOT_SUPER_ADMIN'
  | 'FORMATTING_ARTIFACTS'
  | 'APP_CHECK_TOKEN_FAILED';

export interface PlatformConfigSavePreflightResult {
  ok: boolean;
  reasonCode: PlatformConfigPreflightReasonCode;
  userMessage: string;
  databaseId: string;
  documentPath: string;
  includesStorageSettings: boolean;
  resolvedRole: StaffRole | null;
  requiredRole: 'SUPER_ADMIN' | 'ADMIN';
  diagnosis: ClientAdminAccessDiagnosis | null;
  schemaValidation: PlatformConfigRuleValidationResult;
  appCheck: AppCheckProbeSnapshot | null;
  findings: string[];
  warnings: string[];
}

export async function runPlatformConfigSavePreflight({
  uid,
  databaseId = MIDAD_NAMED_FIRESTORE_DB_ID,
  payload,
  scope = 'full',
  staff,
  readIdTokenResult,
  readOwnAdminDoc,
  probeAppCheck,
}: {
  uid: string | null | undefined;
  databaseId?: string;
  payload: Record<string, unknown>;
  scope?: PlatformConfigWriteScope;
  staff?: Pick<StaffSession, 'role' | 'warnings'> | null;
  readIdTokenResult?: () => Promise<IdTokenResultLike>;
  readOwnAdminDoc?: (targetUid: string) => Promise<OwnAdminDocSnapshotLike>;
  probeAppCheck?: () => Promise<AppCheckProbeSnapshot>;
}): Promise<PlatformConfigSavePreflightResult> {
  const schemaValidation = validatePlatformConfigAgainstRules(payload, scope);
  const includesStorageSettings = schemaValidation.includesStorageSettings;
  const requiredRole: 'SUPER_ADMIN' | 'ADMIN' = includesStorageSettings ? 'SUPER_ADMIN' : 'ADMIN';
  const findings: string[] = [];
  const warnings: string[] = [];

  if (databaseId !== MIDAD_NAMED_FIRESTORE_DB_ID) {
    const msg = `عدم تطابق قاعدة بيانات Firestore: الاتصال الحالي (${databaseId || 'غير محدد'}) لا يطابق قاعدة البيانات المسماة المعتمدة (${MIDAD_NAMED_FIRESTORE_DB_ID}).`;
    return {
      ok: false,
      reasonCode: 'WRONG_DATABASE_ID',
      userMessage: msg,
      databaseId,
      documentPath: PLATFORM_CONFIG_DOC_PATH,
      includesStorageSettings,
      resolvedRole: staff?.role ?? null,
      requiredRole,
      diagnosis: null,
      schemaValidation,
      appCheck: null,
      findings: [msg],
      warnings: [],
    };
  }

  if (!schemaValidation.valid) {
    return {
      ok: false,
      reasonCode: 'SCHEMA_VALIDATION_FAILED',
      userMessage: `رفض الفحص المسبق للبيانات قبل الإرسال إلى Firestore: ${schemaValidation.errors[0]}`,
      databaseId,
      documentPath: PLATFORM_CONFIG_DOC_PATH,
      includesStorageSettings,
      resolvedRole: staff?.role ?? null,
      requiredRole,
      diagnosis: null,
      schemaValidation,
      appCheck: null,
      findings: [...schemaValidation.errors],
      warnings: [],
    };
  }

  let appCheck: AppCheckProbeSnapshot | null = null;
  if (probeAppCheck) {
    try {
      appCheck = await probeAppCheck();
    } catch (err) {
      appCheck = {
        siteKeyConfigured: true,
        sdkInitialized: false,
        initError: err instanceof Error ? err.message : 'فشل فحص App Check',
        tokenReady: false,
        tokenError: err instanceof Error ? err.message : 'فشل فحص App Check',
      };
    }

    if (appCheck.siteKeyConfigured && !appCheck.tokenReady) {
      findings.push(
        `App Check مفعّل بمفتاح reCAPTCHA v3 في هذه الحزمة، لكن تعذر إصدار توكن App Check صالح (${appCheck.tokenError || appCheck.initError || 'غير جاهز'}). تأكد من إضافة نطاق الاستضافة (مثل *.pages.dev) في reCAPTCHA v3.`
      );
      return {
        ok: false,
        reasonCode: 'APP_CHECK_TOKEN_FAILED',
        userMessage:
          'تعذر إصدار رمز Firebase App Check الصالح من reCAPTCHA v3 لهذه الاستضافة؛ سترفض Firestore الطلب إذا كان فرض App Check مفعّلاً. تحقق من تسجيل نطاق Cloudflare Pages في إعدادات reCAPTCHA v3.',
        databaseId,
        documentPath: PLATFORM_CONFIG_DOC_PATH,
        includesStorageSettings,
        resolvedRole: staff?.role ?? null,
        requiredRole,
        diagnosis: null,
        schemaValidation,
        appCheck,
        findings,
        warnings,
      };
    }

    if (!appCheck.siteKeyConfigured) {
      warnings.push(
        'App Check غير مفعّل في حزمة المتصفح الحالية (VITE_RECAPTCHA_SITE_KEY غير مضبوط أثناء البناء). إذا كان App Check Enforcement مفعّلاً على Firestore في Firebase Console فسيرفض الخادم الكتابة برمز permission-denied/unauthenticated.'
      );
    } else if (appCheck.tokenReady) {
      findings.push('Firebase App Check جاهز وأصدر رمز تحقق صالحاً دون كشفه.');
    }
  }

  if (!uid) {
    const msg = 'لا توجد جلسة Firebase Auth نشطة حالياً؛ سجل الدخول أولاً ثم أعد المحاولة.';
    return {
      ok: false,
      reasonCode: 'NOT_SIGNED_IN',
      userMessage: msg,
      databaseId,
      documentPath: PLATFORM_CONFIG_DOC_PATH,
      includesStorageSettings,
      resolvedRole: null,
      requiredRole,
      diagnosis: null,
      schemaValidation,
      appCheck,
      findings: [msg, ...findings],
      warnings,
    };
  }

  let diagnosis: ClientAdminAccessDiagnosis | null = null;
  let resolvedRole: StaffRole | null = staff?.role ?? null;

  if (readIdTokenResult && readOwnAdminDoc) {
    const diagRes = await runClientAdminDiagnostic({
      uid,
      readIdTokenResult,
      readOwnAdminDoc,
    });
    diagnosis = diagRes.diagnosis;
    resolvedRole = diagnosis.resolvedRole;
    findings.push(...diagnosis.findings);
    warnings.push(...diagnosis.warnings);

    if (!diagnosis.allowed || !diagnosis.resolvedRole) {
      return {
        ok: false,
        reasonCode: 'ACCESS_DENIED',
        userMessage: `تم إيقاف الحفظ قبل الإرسال: ${diagnosis.primaryMessage}`,
        databaseId,
        documentPath: PLATFORM_CONFIG_DOC_PATH,
        includesStorageSettings,
        resolvedRole: null,
        requiredRole,
        diagnosis,
        schemaValidation,
        appCheck,
        findings,
        warnings,
      };
    }

    if (
      diagnosis.adminDocCheck.exists &&
      (diagnosis.adminDocCheck.hasRoleFormattingArtifacts || diagnosis.adminDocCheck.hasUidFormattingArtifacts)
    ) {
      const artifactMsg =
        'تحذير حاسم قبل الحفظ: وثيقة admins/{uid} في Firestore تحتوي مسافات أو محارف غير مرئية في حقل role أو uid، وقد ترفضها قواعد Firestore حرفياً بـ permission-denied. نظّف الحقل في Firebase Console على القاعدة المسماة ثم أعد تسجيل الدخول.';
      return {
        ok: false,
        reasonCode: 'FORMATTING_ARTIFACTS',
        userMessage: artifactMsg,
        databaseId,
        documentPath: PLATFORM_CONFIG_DOC_PATH,
        includesStorageSettings,
        resolvedRole,
        requiredRole,
        diagnosis,
        schemaValidation,
        appCheck,
        findings,
        warnings: [...warnings, artifactMsg],
      };
    }
  }

  if (includesStorageSettings && resolvedRole !== 'SUPER_ADMIN') {
    const detail = diagnosis?.conflictCheck.hasConflict
      ? ` (${diagnosis.conflictCheck.summary})`
      : '';
    return {
      ok: false,
      reasonCode: 'NOT_SUPER_ADMIN',
      userMessage: `تم منع الحفظ مسبقاً: تعديل إعدادات التخزين (Backblaze B2 / Worker URL) يتطلب دور SUPER_ADMIN نشطاً في وثيقة admins/{uid}، بينما الدور الفعلي المعتمد في قواعد Firestore هو ${resolvedRole || 'STUDENT'}${detail}.`,
      databaseId,
      documentPath: PLATFORM_CONFIG_DOC_PATH,
      includesStorageSettings,
      resolvedRole,
      requiredRole,
      diagnosis,
      schemaValidation,
      appCheck,
      findings,
      warnings,
    };
  }

  if (!includesStorageSettings && resolvedRole !== 'SUPER_ADMIN' && resolvedRole !== 'ADMIN') {
    return {
      ok: false,
      reasonCode: 'ACCESS_DENIED',
      userMessage: `تم منع الحفظ مسبقاً: حفظ إعدادات المنصة يتطلب دور ADMIN أو SUPER_ADMIN، والدور الفعلي هو ${resolvedRole || 'STUDENT'}.`,
      databaseId,
      documentPath: PLATFORM_CONFIG_DOC_PATH,
      includesStorageSettings,
      resolvedRole,
      requiredRole,
      diagnosis,
      schemaValidation,
      appCheck,
      findings,
      warnings,
    };
  }

  return {
    ok: true,
    reasonCode: 'READY',
    userMessage: includesStorageSettings
      ? `جاهز للحفظ على ${PLATFORM_CONFIG_DOC_PATH} في القاعدة ${databaseId} بدور SUPER_ADMIN نشط.`
      : `جاهز لحفظ الإعدادات غير التخزينية على ${PLATFORM_CONFIG_DOC_PATH} بدور ${resolvedRole}.`,
    databaseId,
    documentPath: PLATFORM_CONFIG_DOC_PATH,
    includesStorageSettings,
    resolvedRole,
    requiredRole,
    diagnosis,
    schemaValidation,
    appCheck,
    findings,
    warnings,
  };
}

export function formatPlatformSettingsSaveError(
  err: unknown,
  staff?: Pick<StaffSession, 'role' | 'warnings'> | null,
  context?: {
    preflight?: PlatformConfigSavePreflightResult | null;
    databaseId?: string;
  }
): string {
  const preflight = context?.preflight;
  if (preflight && !preflight.ok) {
    return preflight.userMessage;
  }

  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  const isPermissionDenied =
    /permission-denied|permission_denied|unauthenticated|Missing or insufficient permissions|appcheck/i.test(
      `${code} ${msg}`
    );

  if (!isPermissionDenied) {
    return msg || 'فشل حفظ إعدادات المنصة';
  }

  const targetDb = context?.databaseId || preflight?.databaseId || MIDAD_NAMED_FIRESTORE_DB_ID;

  if (staff && staff.role !== 'SUPER_ADMIN') {
    return 'رفضت قواعد Firestore التعديل: تغيير إعدادات التخزين (Backblaze B2) مقتصر على المدير العام النشط (SUPER_ADMIN) فقط.';
  }

  if (staff?.warnings && staff.warnings.length > 0) {
    return 'رفضت قواعد Firestore حفظ الإعدادات (permission-denied) بسبب مشكلة تنسيق في وثيقة admins/{uid}. نظّف حقل role أو uid في Firebase Console ثم أعد المحاولة.';
  }

  if (preflight?.diagnosis?.conflictCheck.conflictType === 'DOC_WITHOUT_VALID_CLAIM') {
    const appCheckNote =
      preflight.appCheck && !preflight.appCheck.siteKeyConfigured
        ? ' كما أن VITE_RECAPTCHA_SITE_KEY غير مضبوط في حزمة المتصفح (تحقق هل App Check Enforcement مفعّل فعلاً على Firestore أم لا).'
        : '';
    return `رفضت Firestore الحفظ (${code || 'permission-denied'}) على ${PLATFORM_CONFIG_DOC_PATH} في القاعدة ${targetDb} رغم أن وثيقة admins/{uid} نشطة بدور ${preflight.resolvedRole || 'SUPER_ADMIN'}. الأسباب المحتملة: (1) قواعد firestore.rules المنشورة على القاعدة المسماة قديمة (لا تطابق الملف الحالي أو تعتمد على abkRole فقط أو لا تشمل حقول B2 الجديدة)، أو (2) Custom Claim (abkRole) غير مضبوط في التوكن الحالي — شغّل المزامنة ثم حدّث التوكن.${appCheckNote}`;
  }

  if (preflight?.appCheck && !preflight.appCheck.siteKeyConfigured) {
    return `رفضت Firestore الحفظ (${code || 'permission-denied'}) رغم اجتياز فحص الصلاحية المحلي للوثيقة على القاعدة ${targetDb}. الأسباب المحتملة: (1) أن أحدث firestore.rules لم تُنشر بعد على القاعدة المسماة ${targetDb}، أو (2) فرض App Check مفعّل على Firestore في Firebase Console دون ضبط VITE_RECAPTCHA_SITE_KEY وVITE_FIREBASE_APP_ID الخاص بتطبيق الويب.`;
  }

  return `رفضت قواعد Firestore حفظ إعدادات المنصة (${code || 'permission-denied'}) على المسار ${PLATFORM_CONFIG_DOC_PATH} في القاعدة ${targetDb}. تأكد من نشر firestore.rules على القاعدة المسماة، وأن وثيقة admins/{uid} نشطة (active=true boolean، uid مطابق، role=SUPER_ADMIN)، ثم حدّث التوكن وأعد المحاولة.`;
}
