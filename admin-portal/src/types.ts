export type StaffRole =
  | 'SUPER_ADMIN'
  | 'ADMIN'
  | 'CONTENT_MANAGER'
  | 'TEACHER'
  | 'VIEWER';

export type PublishStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
export type CatalogNodeType = 'STAGE' | 'GRADE' | 'BRANCH' | 'COURSE' | 'CUSTOM';
export type VideoSourceType = 'YOUTUBE' | 'MP4' | 'EXTERNAL';
export type MediaKind = 'VIDEO' | 'PDF' | 'IMAGE' | 'ATTACHMENT';
export type StorageProviderId = 'r2' | 'b2';
export type MediaAccessLevel = 'private' | 'public';
export type MaterialType =
  | 'TEXTBOOK'
  | 'STUDY_NOTE'
  | 'SUMMARY'
  | 'IMPORTANT_QUESTIONS'
  | 'WORKSHEET'
  | 'PRACTICE_EXAM'
  | 'ASSIGNMENT';
export type AnnouncementCategory = 'NEW_LESSON' | 'NEW_MATERIAL' | 'GENERAL' | 'URGENT';
export type ContentBlockType =
  | 'YOUTUBE_VIDEO'
  | 'EXTERNAL_VIDEO'
  | 'PDF_FILE'
  | 'IMAGE'
  | 'NOTE_SUMMARY'
  | 'QA'
  | 'QUIZ_MCQ'
  | 'QUIZ_TRUE_FALSE'
  | 'INTERACTIVE_EXAM'
  | 'RICH_TEXT'
  | 'EXTERNAL_LINK'
  | 'DOWNLOAD_FILE'
  | 'ASSIGNMENT'
  | 'CUSTOM';

export type NavSectionId =
  | 'dashboard'
  | 'stages'
  | 'branches'
  | 'subjects'
  | 'units'
  | 'lessons'
  | 'teachers'
  | 'explanations'
  | 'videos'
  | 'youtube_importer'
  | 'materials'
  | 'science_diagrams'
  | 'quizzes'
  | 'media'
  | 'students'
  | 'admins'
  | 'branding'
  | 'announcements'
  | 'audit'
  | 'backups'
  | 'settings';

export interface StaffSession {
  uid: string;
  email: string;
  name: string;
  role: StaffRole;
  permissions: string[];
  teacherId?: string | null;
  authTime: number;
  mfaVerified: boolean;
  backendOnline: boolean;
  warnings?: string[];
}

export interface QaItem {
  question: string;
  answer: string;
}

export interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
  questionType: 'MCQ' | 'TRUE_FALSE';
}

export interface CatalogNode {
  id: string;
  parentId?: string;
  nodeType: CatalogNodeType;
  typeLabel: string;
  title: string;
  subtitle?: string;
  imageUrl?: string;
  iconKey?: string;
  accentColorHex?: string;
  sortOrder: number;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Subject {
  id: string;
  title: string;
  description: string;
  imageUrl?: string;
  iconKey: string;
  nodeIds?: string[];
  nodePathLabel?: string;
  teacherIds?: string[];
  sortOrder: number;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UnitItem {
  id: string;
  subjectId: string;
  subjectName: string;
  title: string;
  description?: string;
  sortOrder: number;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Teacher {
  id: string;
  name: string;
  headline?: string;
  bio?: string;
  photoUrl?: string;
  linkedUid?: string;
  subjectIds?: string[];
  nodeIds?: string[];
  youtubeUrl?: string;
  telegramUrl?: string;
  websiteUrl?: string;
  sortOrder: number;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Lesson {
  id: string;
  subjectId: string;
  subjectName: string;
  unitId?: string;
  unitTitle: string;
  unitOrder: number;
  lessonOrder: number;
  title: string;
  description: string;
  teacherName?: string;
  durationLabel?: string;
  thumbnailUrl?: string;
  videoUrl: string;
  videoSourceType: VideoSourceType;
  r2ObjectKey?: string;
  storageProvider?: StorageProviderId;
  sizeBytes?: number;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LessonExplanation {
  id: string;
  lessonId: string;
  lessonTitle?: string;
  subjectId: string;
  subjectName?: string;
  teacherId: string;
  teacherName: string;
  teacherPhotoUrl?: string;
  teacherUid?: string;
  title: string;
  summary?: string;
  sortOrder: number;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ContentBlock {
  id: string;
  explanationId: string;
  lessonId: string;
  subjectId: string;
  teacherId: string;
  teacherUid?: string;
  blockType: ContentBlockType;
  customTypeKey?: string;
  title: string;
  subtitle?: string;
  bodyText?: string;
  mediaUrl?: string;
  thumbnailUrl?: string;
  durationLabel?: string;
  fileSizeLabel?: string;
  r2ObjectKey?: string;
  storageProvider?: StorageProviderId;
  sizeBytes?: number;
  qaItems?: QaItem[];
  quizQuestions?: QuizQuestion[];
  sortOrder: number;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CustomSectionType {
  id: string;
  key: string;
  labelAr: string;
  description?: string;
  iconKey?: string;
  accentColorHex?: string;
  published: boolean;
  createdBy: string;
}

export interface BottomNavConfigItem {
  route: string;
  label: string;
  iconKey: string;
  visible: boolean;
  sortOrder: number;
}

export interface PlatformConfig {
  platformName: string;
  platformTagline: string;
  homeHeadline: string;
  welcomeTitle: string;
  welcomeSubtitle: string;
  logoUrl?: string;
  heroBannerUrl?: string;
  primaryColorHex: string;
  secondaryColorHex: string;
  accentColorHex?: string;
  bottomNavItems?: BottomNavConfigItem[];
  allowOfflinePdf?: boolean;
  showAnnouncements?: boolean;
  showContinueWatching?: boolean;
  maintenanceMode?: boolean;
  r2WorkerBaseUrl?: string;
  maxVideoSizeMb?: number;
  maxPdfSizeMb?: number;
  maxImageSizeMb?: number;
  r2StorageLimitGb?: number;
  b2StorageLimitGb?: number;
  b2Enabled?: boolean;
  primaryStorageProvider?: StorageProviderId;
  totalStorageLimitGb?: number;
  updatedBy: string;
  updatedAt?: unknown;
}

export interface AndroidReleaseManifest {
  versionCode: number;
  versionName: string;
  minSupportedVersionCode?: number;
  apkUrl: string;
  sha256: string;
  fileSizeBytes?: number;
  releaseNotes: string;
  mandatory: boolean;
  publishedAtMillis?: number;
  updatedBy?: string;
  updatedAt?: unknown;
}

export interface StudyMaterial {
  id: string;
  subjectId: string;
  subjectName: string;
  lessonId?: string;
  lessonTitle?: string;
  teacherId?: string;
  teacherUid?: string;
  nodeIds?: string[];
  materialType: MaterialType;
  title: string;
  description: string;
  coverUrl?: string;
  fileUrl: string;
  r2ObjectKey?: string;
  storageProvider?: StorageProviderId;
  sizeBytes?: number;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MediaAsset {
  id: string;
  title: string;
  description?: string;
  fileName: string;
  objectKey: string;
  storageProvider?: StorageProviderId;
  fileUrl: string;
  contentType: string;
  mediaKind: MediaKind;
  sizeBytes: number;
  durationLabel?: string;
  nodeIds?: string[];
  subjectId?: string;
  unitId?: string;
  lessonId?: string;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface R2StorageLimits {
  maxVideoSizeMb: number;
  maxPdfSizeMb: number;
  maxImageSizeMb: number;
  r2StorageLimitGb: number;
  b2StorageLimitGb: number;
  b2Enabled: boolean;
  totalStorageLimitGb: number;
}

export interface R2ProviderQuotaDetail {
  provider: 'cloudflare-r2';
  bound: boolean;
  verified: boolean;
  usedBytes: number;
  allocatedLimitBytes: number;
  activeLimitBytes: number;
  remainingBytes: number;
  fileCount: number;
  usedPercent: number;
  nearLimit: boolean;
  error?: string | null;
}

export interface B2QuotaStatus {
  provider: 'backblaze-b2';
  workerConfigured?: boolean;
  credentialsConfigured?: boolean;
  configValid?: boolean;
  enabled: boolean;
  verified: boolean;
  verificationState?: 'verified' | 'failed' | 'not_configured' | 'disabled' | 'not_checked';
  connectionCheckedAt?: string | null;
  allocatedLimitBytes: number;
  activeLimitBytes?: number;
  usedBytes: number;
  remainingBytes?: number;
  fileCount?: number;
  usedPercent?: number;
  nearLimit?: boolean;
  error?: string | null;
  errorCode?: string | null;
  httpStatus?: number | null;
}

export interface R2QuotaStatus {
  provider?: 'cloudflare-r2' | 'backblaze-b2';
  primaryProvider?: StorageProviderId;
  verified?: boolean;
  r2Bound?: boolean;
  b2Bound?: boolean;
  usedBytes: number;
  totalLimitBytes: number;
  targetTotalBytes?: number;
  remainingBytes: number;
  fileCount: number;
  usedPercent: number;
  nearLimit: boolean;
  limits: R2StorageLimits;
  r2?: R2ProviderQuotaDetail;
  b2?: B2QuotaStatus;
}

export interface ProviderStorageSummary {
  provider: 'cloudflare-r2' | 'backblaze-b2';
  label: string;
  enabled: boolean;
  verified: boolean;
  credentialsConfigured?: boolean;
  configValid?: boolean;
  verificationState?: 'verified' | 'failed' | 'not_configured' | 'disabled' | 'not_checked';
  errorCode?: string | null;
  connectionCheckedAt?: string | null;
  allocatedBytes: number;
  activeBytes: number;
  usedBytes: number;
  remainingActiveBytes: number;
  remainingAllocatedBytes: number;
  usedPercentOfAllocated: number;
  fileCount: number;
  nearLimit: boolean;
  status: 'verified' | 'unverified' | 'disabled_unlinked';
  statusMessage: string;
}

export interface MultiProviderStorageSummary {
  r2: ProviderStorageSummary;
  b2: ProviderStorageSummary;
  targetTotalBytes: number;
  verifiedActiveTotalBytes: number;
  totalUsedBytes: number;
  remainingActiveBytes: number;
  remainingTargetBytes: number;
  usedPercentOfTarget: number;
  usedPercentOfActive: number;
}

export type AnnouncementPushStatus = 'NONE' | 'PENDING' | 'SENT' | 'PARTIAL' | 'FAILED' | 'NOT_CONFIGURED';

export interface Announcement {
  id: string;
  title: string;
  body: string;
  category: AnnouncementCategory;
  subjectId?: string;
  pinned: boolean;
  published: boolean;
  status?: PublishStatus;
  deletedAt?: unknown;
  pushStatus?: AnnouncementPushStatus;
  pushSentCount?: number;
  pushFailedCount?: number;
  pushError?: string;
  pushDispatchedAt?: unknown;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type UserAccountStatus = 'ACTIVE' | 'SUSPENDED' | 'BANNED';

export interface UserProfile {
  id: string;
  userId: string;
  displayName: string;
  email: string;
  photoUrl?: string;
  role: string;
  accountStatus: UserAccountStatus;
  banReason?: string;
  bannedAt?: unknown;
  bannedBy?: string;
  lastActiveAt?: unknown;
  createdAt?: unknown;
}

export interface AuthUserRecord {
  uid: string;
  email: string;
  displayName: string;
  photoUrl?: string | null;
  disabled: boolean;
  emailVerified: boolean;
  creationTime?: string | null;
  lastSignInTime?: string | null;
  providerIds: string[];
  role: string;
  accountStatus: UserAccountStatus;
  banReason?: string | null;
  bannedAt?: string | null;
  bannedBy?: string | null;
  hasFirestoreProfile: boolean;
  authPresent: boolean;
}

export interface AdminEntry {
  id: string;
  uid: string;
  email: string;
  displayName?: string;
  role?: StaffRole;
  permissions?: string[];
  teacherId?: string;
  active?: boolean;
  grantedBy: string;
  createdAt?: unknown;
}

export interface AuditLog {
  id: string;
  actorUid: string;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  entityType: string;
  entityId?: string;
  summary?: string;
  createdAt?: unknown;
}

export interface BackupSnapshot {
  id: string;
  label: string;
  createdByUid: string;
  createdByEmail?: string;
  documentCounts?: Record<string, number>;
  createdAt?: unknown;
}

export const BLOCK_TYPE_LABELS: Record<ContentBlockType, string> = {
  YOUTUBE_VIDEO: 'فيديو يوتيوب',
  EXTERNAL_VIDEO: 'فيديو مباشر (MP4 / رابط)',
  PDF_FILE: 'ملف PDF / نوطة',
  IMAGE: 'صورة تعليمية',
  NOTE_SUMMARY: 'ملخص / ملاحظات',
  QA: 'سؤال وجواب (Q&A)',
  QUIZ_MCQ: 'اختبار اختيار من متعدد',
  QUIZ_TRUE_FALSE: 'اختبار صح وخطأ',
  INTERACTIVE_EXAM: 'اختبار تفاعلي شامل',
  RICH_TEXT: 'نص منسق / مقالة',
  EXTERNAL_LINK: 'رابط خارجي',
  DOWNLOAD_FILE: 'ملف قابل للتنزيل',
  ASSIGNMENT: 'واجب / تكليف',
  CUSTOM: 'قسم مخصص',
};

export const ROLE_LABELS: Record<StaffRole, string> = {
  SUPER_ADMIN: 'مدير عام (Super Admin)',
  ADMIN: 'مدير نظام',
  CONTENT_MANAGER: 'مدير محتوى',
  TEACHER: 'أستاذ',
  VIEWER: 'مشرف عرض فقط',
};

export type PlaylistVideoIssueStatus =
  | 'ok'
  | 'embed_disabled'
  | 'private_video'
  | 'deleted_video'
  | 'invalid_video'
  | 'metadata_fetch_failed'
  | 'incomplete_data';

export type PlaylistDuplicateType = 'NONE' | 'EXISTING_IN_APP' | 'DUPLICATE_IN_PLAYLIST';
export type PlaylistSaveMode = 'NEW_LESSONS' | 'LESSON_CONTENT_BLOCKS';
export type PlaylistDescriptionMode = 'KEEP_ORIGINAL' | 'REMOVE_ALL';
export type PlaylistRowSaveStatus = 'PENDING' | 'SAVED' | 'FAILED' | 'SKIPPED';

export interface YouTubeImporterStatus {
  ok: boolean;
  runtime?: string;
  youtubeConfigured: boolean;
  geminiConfigured: boolean;
  geminiModel: string;
  maxPlaylistPages: number;
  maxVideos: number;
  batchSize?: number;
}

export interface YouTubePlaylistMeta {
  id: string;
  url: string;
  title: string;
  description: string;
  channelTitle: string;
  thumbnailUrl: string;
  itemCount: number;
  pagesFetched: number;
  truncated: boolean;
}

export interface FetchedPlaylistVideo {
  videoId: string;
  watchUrl: string;
  originalOrder: number;
  title: string;
  originalDescription: string;
  channelTitle: string;
  thumbnailUrl: string;
  durationIso: string;
  durationLabel: string;
  embeddable: boolean | null;
  privacyStatus: string;
  issueStatus: PlaylistVideoIssueStatus;
  playableInApp: boolean;
  issueMessageAr: string;
}

export interface YouTubeBatchPageInfo {
  pageToken: string | null;
  nextPageToken: string | null;
  hasMore: boolean;
  fetchedCount: number;
  totalResultsHint: number;
  nextPositionOffset: number;
}

export interface FetchYouTubePlaylistResponse {
  batchMode?: boolean;
  playlist: YouTubePlaylistMeta;
  videos: FetchedPlaylistVideo[];
  pageInfo?: YouTubeBatchPageInfo;
  stats: {
    total: number;
    playable: number;
    embedDisabled: number;
    privateOrDeleted: number;
    metadataFailed: number;
    incompleteData: number;
  };
  warnings: string[];
}

export interface PlaylistFetchSessionState {
  playlistUrl: string;
  playlistMeta: YouTubePlaylistMeta | null;
  videos: FetchedPlaylistVideo[];
  nextPageToken: string | null;
  hasMore: boolean;
  batchesCompleted: number;
  totalResultsHint: number;
  nextPositionOffset: number;
  warnings: string[];
  failedAtBatch: number | null;
  lastError: string | null;
}

export interface AiPlaylistSuggestionItem {
  key: string;
  videoId: string;
  originalOrder: number;
  suggestedOrder: number;
  suggestedTitle: string;
  suggestedUnitId: string | null;
  suggestedUnitTitle: string | null;
  suggestedLessonId: string | null;
  suggestedLessonTitle: string;
  suggestedDescription: string;
  duplicateType: PlaylistDuplicateType;
  duplicateSourceTitle: string | null;
  similarityAlerts: string[];
  missingDataAlerts: string[];
  source: 'GEMINI_AI' | 'HEURISTIC_FALLBACK';
}

export interface AnalyzeYouTubePlaylistResponse {
  analysisSource: 'GEMINI_AI' | 'HEURISTIC_FALLBACK';
  disclaimerAr: string;
  summary: {
    totalAnalyzed: number;
    duplicatesCount: number;
    similarityCount: number;
    missingDataCount: number;
  };
  suggestions: AiPlaylistSuggestionItem[];
  warnings: string[];
}

export interface ImportedPlaylistDraftRow extends FetchedPlaylistVideo {
  rowKey: string;
  selected: boolean;
  editedTitle: string;
  finalDescription: string;
  suggestedDescription: string;
  suggestedUnitId: string | null;
  targetUnitId: string;
  targetUnitTitle: string;
  suggestedLessonId: string | null;
  targetLessonId: string;
  duplicateType: PlaylistDuplicateType;
  duplicateSourceTitle: string | null;
  similarityAlerts: string[];
  missingDataAlerts: string[];
  aiSource: 'NONE' | 'GEMINI_AI' | 'HEURISTIC_FALLBACK';
  saveStatus: PlaylistRowSaveStatus;
  saveError: string | null;
  savedEntityId?: string | null;
}

export interface PlaylistBulkSaveReport {
  totalAttempted: number;
  succeededCount: number;
  failedCount: number;
  skippedCount: number;
  createdExplanationId?: string | null;
  itemResults: Array<{
    rowKey: string;
    title: string;
    status: PlaylistRowSaveStatus;
    entityId?: string;
    error?: string;
  }>;
}

export interface ScienceDiagramLabelDraft {
  partNumber: number;
  labelAr: string;
  acceptedAliases?: string[];
  hint?: string;
}

export interface ScienceDiagramDraft {
  id: string;
  gradeId: string;
  gradeTitle: string;
  subjectId: string;
  subjectTitle: string;
  unitId: string;
  unitTitle: string;
  unitOrder: number;
  lessonId: string;
  lessonTitle: string;
  lessonOrder: number;
  title: string;
  description: string;
  solvedImageUrl: string;
  solvedAssetPath: string;
  numberedImageUrl: string;
  numberedAssetPath: string;
  pairVerified: boolean;
  quizEnabled: boolean;
  published: boolean;
  sourcePageSolved?: number | null;
  sourcePageNumbered?: number | null;
  sortOrder: number;
  labels: ScienceDiagramLabelDraft[];
  updatedAtMillis: number;
}
