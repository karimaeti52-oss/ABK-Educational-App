import { z } from 'zod';
import { ALL_PERMISSIONS, STAFF_ROLES } from './rbac.js';

export const GrantAdminSchema = z.object({
  email: z.string().trim().email('البريد الإلكتروني غير صالح').max(160),
  role: z.enum(['SUPER_ADMIN', 'ADMIN', 'CONTENT_MANAGER', 'TEACHER', 'VIEWER']),
  permissions: z.array(z.enum(ALL_PERMISSIONS)).max(30).optional(),
  teacherId: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional().or(z.literal('')),
  active: z.boolean().optional().default(true),
});

export const RevokeAdminSchema = z.object({
  uid: z.string().trim().min(1).max(128),
});

export const UpdateUserStatusSchema = z.object({
  accountStatus: z.enum(['ACTIVE', 'SUSPENDED', 'BANNED']),
  reason: z.string().trim().max(300).optional().or(z.literal('')),
});

export const DeleteUserSchema = z.object({
  confirmTarget: z.string().trim().min(1, 'يرجى تأكيد البريد الإلكتروني أو المعرف قبل الحذف').max(160),
});

export const AuditLogSchema = z.object({
  action: z.string().trim().min(1).max(80),
  entityType: z.string().trim().min(1).max(80),
  entityId: z.string().trim().max(128).optional().default(''),
  summary: z.string().trim().max(500).optional().default(''),
});

export const BACKUP_COLLECTIONS = [
  'platformConfig',
  'catalogNodes',
  'subjects',
  'units',
  'teachers',
  'lessons',
  'lessonExplanations',
  'contentBlocks',
  'customSectionTypes',
  'materials',
  'announcements',
  'mediaAssets',
];

export const BackupPayloadSchema = z.object({
  version: z.literal('abk-backup-v1'),
  exportedAt: z.string().min(1),
  databaseId: z.string().min(1),
  collections: z.record(
    z.enum(BACKUP_COLLECTIONS),
    z.array(
      z.object({
        id: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,128}$/),
        data: z.record(z.unknown()),
      })
    ).max(5000)
  ),
});

export function validateSafeMediaUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isAllowedStaffRole(role) {
  return STAFF_ROLES.includes(role);
}

export const FetchYouTubePlaylistSchema = z.object({
  playlistUrl: z
    .string()
    .trim()
    .min(5, 'يرجى لصق رابط قائمة تشغيل YouTube كاملة.')
    .max(500, 'رابط قائمة التشغيل طويل جداً.'),
  pageToken: z.string().trim().max(256).optional().default(''),
  batchSize: z.number().int().min(1).max(50).optional().default(50),
  includePlaylistMeta: z.boolean().optional(),
  positionOffset: z.number().int().min(0).max(5000).optional().default(0),
  batchMode: z.boolean().optional().default(false),
});

export const AnalyzeYouTubePlaylistSchema = z.object({
  playlistTitle: z.string().trim().max(200).optional().default(''),
  subjectName: z.string().trim().max(120).optional().default(''),
  units: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(128),
        title: z.string().trim().min(1).max(140),
        sortOrder: z.number().finite().optional().default(1),
      })
    )
    .max(300)
    .optional()
    .default([]),
  existingLessons: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(128),
        title: z.string().trim().min(1).max(160),
        unitTitle: z.string().trim().max(120).optional().default(''),
      })
    )
    .max(600)
    .optional()
    .default([]),
  existingCatalogVideos: z
    .array(
      z.object({
        id: z.string().trim().max(128).optional().default(''),
        title: z.string().trim().max(180).optional().default(''),
        videoId: z.string().trim().max(20).optional().default(''),
        videoUrl: z.string().trim().max(1000).optional().default(''),
        mediaUrl: z.string().trim().max(1000).optional().default(''),
      })
    )
    .max(1500)
    .optional()
    .default([]),
  videos: z
    .array(
      z.object({
        videoId: z.string().trim().max(20).optional().default(''),
        watchUrl: z.string().trim().max(1000).optional().default(''),
        originalOrder: z.number().int().min(1).max(1000),
        title: z.string().trim().max(200).optional().default(''),
        originalDescription: z.string().max(5000).optional().default(''),
        channelTitle: z.string().trim().max(140).optional().default(''),
        thumbnailUrl: z.string().trim().max(1000).optional().default(''),
        durationLabel: z.string().trim().max(40).optional().default(''),
        playableInApp: z.boolean().optional().default(true),
        issueStatus: z.string().trim().max(50).optional().default('ok'),
        issueMessageAr: z.string().trim().max(500).optional().default(''),
      })
    )
    .min(1, 'يجب تمرير فيديو واحد على الأقل للتحليل.')
    .max(500, 'الحد الأقصى للتحليل في المرة الواحدة هو 500 فيديو.'),
});

