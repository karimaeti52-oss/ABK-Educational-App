import { firebaseAuth, getAppCheckTokenHeader } from './firebase';
import type {
  AdminEntry,
  AnalyzeYouTubePlaylistResponse,
  AuthUserRecord,
  FetchYouTubePlaylistResponse,
  StaffRole,
  UserAccountStatus,
  YouTubeImporterStatus,
} from './types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const user = firebaseAuth.currentUser;
  if (!user) throw new ApiError(401, 'UNAUTHORIZED', 'يرجى تسجيل الدخول أولاً.');
  const [token, appCheckToken] = await Promise.all([
    user.getIdToken(),
    getAppCheckTokenHeader(),
  ]);

  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (appCheckToken && !headers.has('X-Firebase-AppCheck')) {
    headers.set('X-Firebase-AppCheck', appCheckToken);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new ApiError(
      503,
      'API_HTML_FALLBACK',
      'نقطة الخدمة أعادت صفحة HTML بدلاً من JSON. تأكد من تفعيل Cloudflare Pages Functions (/functions/api/youtube/*) أو تشغيل الخادم الموثوق.'
    );
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      res.status,
      body.error || 'API_ERROR',
      body.message || 'تعذر تنفيذ الطلب عبر الخادم الموثوق.'
    );
  }
  return body as T;
}

export async function checkBackendHealth(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/api/health`);
    if (!res.ok) return false;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return false;
    const data = await res.json().catch(() => null);
    return Boolean(data && data.ok === true && data.service === 'abk-admin-backend');
  } catch {
    return false;
  }
}

export async function fetchBackendSession() {
  return apiFetch<{
    uid: string;
    email: string;
    name: string;
    role: StaffRole;
    permissions: string[];
    teacherId?: string | null;
    authTime: number;
    mfaVerified: boolean;
  }>('/api/auth/me');
}

export async function listAdminsViaBackend(): Promise<AdminEntry[]> {
  const data = await apiFetch<{ admins: AdminEntry[] }>('/api/admins');
  return data.admins;
}

export async function grantStaffRoleViaBackend(payload: {
  email: string;
  role: StaffRole;
  permissions?: string[];
  teacherId?: string;
  active?: boolean;
}) {
  return apiFetch<{ ok: boolean; uid: string; role: StaffRole }>('/api/admins/grant', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function revokeStaffRoleViaBackend(uid: string) {
  return apiFetch<{ ok: boolean }>('/api/admins/revoke', {
    method: 'POST',
    body: JSON.stringify({ uid }),
  });
}

export async function fetchUsersViaBackend(): Promise<AuthUserRecord[]> {
  const data = await apiFetch<{ users: AuthUserRecord[] }>('/api/users');
  return data.users;
}

export async function updateUserStatusViaBackend(
  uid: string,
  accountStatus: UserAccountStatus,
  reason?: string
) {
  return apiFetch<{ ok: boolean; accountStatus: UserAccountStatus; disabled: boolean }>(
    `/api/users/${encodeURIComponent(uid)}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ accountStatus, reason: reason?.trim() || undefined }),
    }
  );
}

export async function deleteUserViaBackend(uid: string, confirmTarget: string) {
  return apiFetch<{ ok: boolean; deletedDocsCount: number }>(
    `/api/users/${encodeURIComponent(uid)}`,
    {
      method: 'DELETE',
      body: JSON.stringify({ confirmTarget }),
    }
  );
}

export async function exportFullBackupViaBackend() {
  return apiFetch<Record<string, unknown>>('/api/backups/export');
}

export async function restoreBackupViaBackend(backupPayload: unknown) {
  return apiFetch<{ ok: boolean; restoredCount: number }>('/api/backups/restore', {
    method: 'POST',
    body: JSON.stringify(backupPayload),
  });
}

export async function fetchYouTubeImporterStatusViaBackend(): Promise<YouTubeImporterStatus> {
  return apiFetch<YouTubeImporterStatus>('/api/youtube/status');
}

export async function fetchYouTubePlaylistViaBackend(
  input:
    | string
    | {
        playlistUrl: string;
        pageToken?: string;
        batchSize?: number;
        includePlaylistMeta?: boolean;
        positionOffset?: number;
        batchMode?: boolean;
      }
): Promise<FetchYouTubePlaylistResponse> {
  const payload =
    typeof input === 'string'
      ? { playlistUrl: input, batchMode: true, batchSize: 50 }
      : {
          playlistUrl: input.playlistUrl,
          pageToken: input.pageToken || '',
          batchSize: input.batchSize ?? 50,
          includePlaylistMeta: input.includePlaylistMeta,
          positionOffset: input.positionOffset ?? 0,
          batchMode: input.batchMode ?? true,
        };
  return apiFetch<FetchYouTubePlaylistResponse>('/api/youtube/playlist/fetch', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function analyzeYouTubePlaylistViaBackend(payload: {
  playlistTitle: string;
  subjectName: string;
  units: Array<{ id: string; title: string; sortOrder: number }>;
  existingLessons: Array<{ id: string; title: string; unitTitle?: string }>;
  existingCatalogVideos: Array<{
    id?: string;
    title?: string;
    videoId?: string;
    videoUrl?: string;
    mediaUrl?: string;
  }>;
  videos: Array<{
    videoId: string;
    watchUrl: string;
    originalOrder: number;
    title: string;
    originalDescription: string;
    channelTitle: string;
    thumbnailUrl: string;
    durationLabel: string;
    playableInApp: boolean;
    issueStatus: string;
    issueMessageAr: string;
  }>;
}): Promise<AnalyzeYouTubePlaylistResponse> {
  return apiFetch<AnalyzeYouTubePlaylistResponse>('/api/youtube/playlist/analyze', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface SendAnnouncementPushResponse {
  ok: boolean;
  announcementId: string;
  pushStatus: 'NONE' | 'PENDING' | 'SENT' | 'PARTIAL' | 'FAILED' | 'NOT_CONFIGURED';
  sentCount: number;
  failedCount: number;
  registeredTokensCount?: number;
  cleanedTokensCount?: number;
  skippedDuplicate?: boolean;
  topicSent?: boolean;
  topic?: string;
  message: string;
}

export async function sendAnnouncementPushViaBackend(payload: {
  announcementId: string;
  forceResend?: boolean;
}): Promise<SendAnnouncementPushResponse> {
  return apiFetch<SendAnnouncementPushResponse>('/api/announcements/send-push', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}


