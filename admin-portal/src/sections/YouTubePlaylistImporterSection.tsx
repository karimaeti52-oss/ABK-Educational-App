import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Youtube,
} from 'lucide-react';
import {
  analyzeYouTubePlaylistViaBackend,
  fetchYouTubeImporterStatusViaBackend,
  fetchYouTubePlaylistViaBackend,
} from '../api';
import { EmptyBox, SectionHeader, StatusSelector } from '../components/CommonUi';
import { recordAudit, upsertEntity, type CmsStore } from '../services/firestoreCms';
import type {
  AnalyzeYouTubePlaylistResponse,
  FetchYouTubePlaylistResponse,
  ImportedPlaylistDraftRow,
  PlaylistBulkSaveReport,
  PlaylistDescriptionMode,
  PlaylistFetchSessionState,
  PlaylistSaveMode,
  PublishStatus,
  StaffSession,
  YouTubeImporterStatus,
} from '../types';
import {
  applyAiAnalysisToDraftRows,
  applyDescriptionModeToDraftRows,
  chunkArray,
  collectExistingVideoIndex,
  createEmptyFetchSessionState,
  executeBulkPlaylistImport,
  mergeChunkedAiResponses,
  mergeFetchedPlaylistBatch,
  moveDraftRow,
  parseYouTubePlaylistUrl,
  syncDraftRowsWithFetchedVideos,
  validateRowForBulkSave,
} from '../utils/youtubePlaylistImporter';
import { PlaylistReviewRowCard } from './PlaylistReviewRowCard';

type ReviewFilterTab = 'ALL' | 'VALID' | 'DUPLICATE' | 'ISSUES';

export function YouTubePlaylistImporterSection({
  store,
  staff,
  onToast,
}: {
  store: CmsStore;
  staff: StaffSession;
  onToast: (msg: string, isError?: boolean) => void;
}) {
  const canEditLessons = ['SUPER_ADMIN', 'ADMIN', 'CONTENT_MANAGER'].includes(staff.role);
  const canEditBlocks = ['SUPER_ADMIN', 'ADMIN', 'CONTENT_MANAGER', 'TEACHER'].includes(staff.role);
  const isTeacherOnly = staff.role === 'TEACHER';

  const activeNodes = useMemo(
    () => store.nodes.filter((n) => !n.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder),
    [store.nodes]
  );
  const activeSubjects = useMemo(
    () => store.subjects.filter((s) => !s.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder),
    [store.subjects]
  );
  const activeTeachers = useMemo(
    () => store.teachers.filter((t) => !t.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder),
    [store.teachers]
  );

  const lockedTeacher = useMemo(() => {
    if (!isTeacherOnly) return null;
    return (
      activeTeachers.find(
        (t) => (staff.teacherId && t.id === staff.teacherId) || t.linkedUid === staff.uid
      ) || null
    );
  }, [activeTeachers, isTeacherOnly, staff.teacherId, staff.uid]);

  const [backendStatus, setBackendStatus] = useState<YouTubeImporterStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [playlistUrl, setPlaylistUrl] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [selectedSubjectId, setSelectedSubjectId] = useState('');
  const [saveMode, setSaveMode] = useState<PlaylistSaveMode>(
    isTeacherOnly ? 'LESSON_CONTENT_BLOCKS' : 'NEW_LESSONS'
  );
  const [selectedUnitId, setSelectedUnitId] = useState('');
  const [manualUnitTitle, setManualUnitTitle] = useState('الوحدة الأولى');
  const [selectedLessonId, setSelectedLessonId] = useState('');
  const [selectedTeacherId, setSelectedTeacherId] = useState('');
  const [publishStatus, setPublishStatus] = useState<PublishStatus>(
    isTeacherOnly ? 'DRAFT' : 'PUBLISHED'
  );

  const [fetching, setFetching] = useState(false);
  const [fetchProgress, setFetchProgress] = useState<{
    batchesCompleted: number;
    fetchedVideos: number;
    expectedTotal: number;
  } | null>(null);
  const [fetchSession, setFetchSession] = useState<PlaylistFetchSessionState | null>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeProgress, setAnalyzeProgress] = useState<{ done: number; total: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingProgress, setSavingProgress] = useState<{ done: number; total: number } | null>(null);

  const [fetchMeta, setFetchMeta] = useState<FetchYouTubePlaylistResponse | null>(null);
  const [draftRows, setDraftRows] = useState<ImportedPlaylistDraftRow[]>([]);
  const [aiDisclaimer, setAiDisclaimer] = useState<string | null>(null);
  const [aiWarnings, setAiWarnings] = useState<string[]>([]);
  const [analysisSummary, setAnalysisSummary] = useState<{
    analysisSource: 'GEMINI_AI' | 'HEURISTIC_FALLBACK';
    totalAnalyzed: number;
    duplicatesCount: number;
    similarityCount: number;
    missingDataCount: number;
  } | null>(null);
  const [saveReport, setSaveReport] = useState<PlaylistBulkSaveReport | null>(null);

  const [filterTab, setFilterTab] = useState<ReviewFilterTab>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [descriptionMode, setDescriptionMode] = useState<PlaylistDescriptionMode>('KEEP_ORIGINAL');

  const filteredSubjects = useMemo(() => {
    if (!selectedNodeId) return activeSubjects;
    return activeSubjects.filter((s) => (s.nodeIds || []).includes(selectedNodeId));
  }, [activeSubjects, selectedNodeId]);

  useEffect(() => {
    if (!selectedSubjectId && filteredSubjects.length > 0) {
      setSelectedSubjectId(filteredSubjects[0].id);
    } else if (
      selectedSubjectId &&
      filteredSubjects.length > 0 &&
      !filteredSubjects.some((s) => s.id === selectedSubjectId)
    ) {
      setSelectedSubjectId(filteredSubjects[0].id);
    }
  }, [filteredSubjects, selectedSubjectId]);

  useEffect(() => {
    if (isTeacherOnly) {
      setSaveMode('LESSON_CONTENT_BLOCKS');
      setPublishStatus('DRAFT');
      if (lockedTeacher) {
        setSelectedTeacherId(lockedTeacher.id);
      }
    }
  }, [isTeacherOnly, lockedTeacher]);

  const subjectUnits = useMemo(
    () =>
      store.units
        .filter((u) => !u.deletedAt && u.subjectId === selectedSubjectId)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [store.units, selectedSubjectId]
  );

  const subjectLessons = useMemo(
    () =>
      store.lessons
        .filter((l) => !l.deletedAt && l.subjectId === selectedSubjectId)
        .sort((a, b) => a.unitOrder - b.unitOrder || a.lessonOrder - b.lessonOrder),
    [store.lessons, selectedSubjectId]
  );

  const filteredLessonsForUnit = useMemo(() => {
    if (!selectedUnitId) return subjectLessons;
    const byUnit = subjectLessons.filter((l) => l.unitId === selectedUnitId);
    return byUnit.length > 0 ? byUnit : subjectLessons;
  }, [subjectLessons, selectedUnitId]);

  const selectedSubject = useMemo(
    () => activeSubjects.find((s) => s.id === selectedSubjectId) || null,
    [activeSubjects, selectedSubjectId]
  );
  const selectedUnit = useMemo(
    () => subjectUnits.find((u) => u.id === selectedUnitId) || null,
    [subjectUnits, selectedUnitId]
  );
  const selectedTeacher = useMemo(
    () => activeTeachers.find((t) => t.id === selectedTeacherId) || lockedTeacher || null,
    [activeTeachers, selectedTeacherId, lockedTeacher]
  );

  const existingVideoIndex = useMemo(
    () => collectExistingVideoIndex(store.lessons, store.blocks),
    [store.lessons, store.blocks]
  );

  async function refreshStatus() {
    setStatusLoading(true);
    setStatusError(null);
    try {
      const status = await fetchYouTubeImporterStatusViaBackend();
      setBackendStatus(status);
    } catch (err) {
      setBackendStatus(null);
      setStatusError(
        err instanceof Error
          ? err.message
          : 'تعذر الوصول إلى خدمة استيراد YouTube على النطاق الحالي.'
      );
    } finally {
      setStatusLoading(false);
    }
  }

  useEffect(() => {
    void refreshStatus();
  }, [staff.uid]);

  if (!canEditBlocks) {
    return (
      <EmptyBox
        title="لا تملك صلاحية استيراد الفيديوهات"
        subtitle="هذه الميزة مخصصة لمديري النظام، مديري المحتوى، والأساتذة المخوّلين فقط."
      />
    );
  }

  async function runResumableBatchFetch(initialSession: PlaylistFetchSessionState) {
    const MAX_BATCHES_PER_RUN = 10;
    const batchSize = backendStatus?.batchSize || 50;
    let currentSession: PlaylistFetchSessionState = initialSession;
    let batchesInRun = 0;

    setFetching(true);
    setFetchProgress({
      batchesCompleted: currentSession.batchesCompleted,
      fetchedVideos: currentSession.videos.length,
      expectedTotal: currentSession.totalResultsHint,
    });

    try {
      while (batchesInRun < MAX_BATCHES_PER_RUN) {
        const pageToken = currentSession.nextPageToken || '';
        const batchResponse = await fetchYouTubePlaylistViaBackend({
          playlistUrl: currentSession.playlistUrl,
          pageToken,
          batchSize,
          includePlaylistMeta: currentSession.batchesCompleted === 0 || !currentSession.playlistMeta,
          positionOffset: currentSession.nextPositionOffset,
          batchMode: true,
        });

        const { session: mergedSession, aggregatedResponse } = mergeFetchedPlaylistBatch(
          currentSession,
          batchResponse
        );
        currentSession = mergedSession;
        batchesInRun += 1;

        setFetchSession(currentSession);
        setFetchMeta(aggregatedResponse);
        setFetchProgress({
          batchesCompleted: currentSession.batchesCompleted,
          fetchedVideos: currentSession.videos.length,
          expectedTotal: currentSession.totalResultsHint || currentSession.videos.length,
        });

        const defaults = {
          unitId: selectedUnitId,
          unitTitle: selectedUnit?.title || manualUnitTitle || 'الوحدة الأولى',
          lessonId: selectedLessonId,
          descriptionMode,
        };
        setDraftRows((prevRows) =>
          syncDraftRowsWithFetchedVideos(
            prevRows,
            currentSession.videos,
            existingVideoIndex.byVideoId,
            defaults
          )
        );

        if (!currentSession.hasMore || !currentSession.nextPageToken) {
          onToast(
            `تم جلب ${currentSession.videos.length} فيديو من قائمة "${currentSession.playlistMeta?.title || 'YouTube'}".`
          );
          return;
        }
      }

      // Safety cap reached with more batches available
      const warningMsg = `تم جلب ${currentSession.videos.length} فيديو حتى الآن على ${currentSession.batchesCompleted} دفعات. اضغط «استكمال الجلب» لجلب الدفعات المتبقية.`;
      const pausedSession: PlaylistFetchSessionState = {
        ...currentSession,
        failedAtBatch: null,
        lastError: warningMsg,
      };
      setFetchSession(pausedSession);
      onToast(warningMsg);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'تعذر جلب دفعة الفيديوهات من YouTube.';
      const failedBatch = currentSession.batchesCompleted + 1;
      const failedSession: PlaylistFetchSessionState = {
        ...currentSession,
        failedAtBatch: failedBatch,
        lastError: errMsg,
      };
      setFetchSession(failedSession);
      if (currentSession.videos.length > 0) {
        onToast(
          `توقف الجلب عند الدفعة ${failedBatch} بعد جلب ${currentSession.videos.length} فيديو. يمكنك استكمال الجلب من نقطة التوقف.`,
          true
        );
      } else {
        onToast(errMsg, true);
      }
    } finally {
      setFetching(false);
    }
  }

  async function handleFetchPlaylist(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseYouTubePlaylistUrl(playlistUrl);
    if (!parsed.valid) {
      onToast(parsed.reasonAr || 'رابط قائمة التشغيل غير صالح.', true);
      return;
    }

    setSaveReport(null);
    setAiDisclaimer(null);
    setAiWarnings([]);
    setAnalysisSummary(null);
    setFilterTab('ALL');
    setFetchMeta(null);
    setDraftRows([]);

    const freshSession = createEmptyFetchSessionState(playlistUrl.trim());
    setFetchSession(freshSession);
    await runResumableBatchFetch(freshSession);
  }

  async function handleResumeFetch() {
    if (!fetchSession || !fetchSession.hasMore || !fetchSession.nextPageToken) {
      return;
    }
    await runResumableBatchFetch({ ...fetchSession, failedAtBatch: null, lastError: null });
  }

  async function handleAnalyzeWithAi() {
    if (draftRows.length === 0) return;
    setAnalyzing(true);
    const chunks = chunkArray(draftRows, 35);
    setAnalyzeProgress({ done: 0, total: chunks.length });
    const chunkResponses: AnalyzeYouTubePlaylistResponse[] = [];

    try {
      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i];
        const chunkRes = await analyzeYouTubePlaylistViaBackend({
          playlistTitle: fetchMeta?.playlist.title || '',
          subjectName: selectedSubject?.title || '',
          units: subjectUnits.map((u) => ({ id: u.id, title: u.title, sortOrder: u.sortOrder })),
          existingLessons: subjectLessons.map((l) => ({
            id: l.id,
            title: l.title,
            unitTitle: l.unitTitle,
          })),
          existingCatalogVideos: existingVideoIndex.catalogPayload,
          videos: chunk.map((r) => ({
            videoId: r.videoId,
            watchUrl: r.watchUrl,
            originalOrder: r.originalOrder,
            title: r.editedTitle || r.title,
            originalDescription: r.originalDescription,
            channelTitle: r.channelTitle,
            thumbnailUrl: r.thumbnailUrl,
            durationLabel: r.durationLabel,
            playableInApp: r.playableInApp,
            issueStatus: r.issueStatus,
            issueMessageAr: r.issueMessageAr,
          })),
        });
        chunkResponses.push(chunkRes);
        setAnalyzeProgress({ done: i + 1, total: chunks.length });
      }

      const analysis = mergeChunkedAiResponses(chunkResponses);
      const merged = applyAiAnalysisToDraftRows(draftRows, analysis, subjectUnits, {
        unitId: selectedUnitId,
        unitTitle: selectedUnit?.title || manualUnitTitle || 'الوحدة الأولى',
        lessonId: selectedLessonId,
        descriptionMode,
      });
      setDraftRows(merged);
      setAiDisclaimer(analysis.disclaimerAr);
      setAiWarnings(analysis.warnings || []);
      setAnalysisSummary({
        analysisSource: analysis.analysisSource,
        ...analysis.summary,
      });
      onToast('اكتمل تحليل وتنظيم قائمة التشغيل. راجع النتائج قبل الاعتماد والحفظ.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر إتمام التحليل.', true);
    } finally {
      setAnalyzing(false);
      setAnalyzeProgress(null);
    }
  }

  function handleDescriptionModeChange(nextMode: PlaylistDescriptionMode) {
    setDescriptionMode(nextMode);
    setDraftRows((prev) => applyDescriptionModeToDraftRows(prev, nextMode));
  }

  function updateRowAt(rowKey: string, patch: Partial<ImportedPlaylistDraftRow>) {
    setDraftRows((prev) =>
      prev.map((r) => {
        if (r.rowKey !== rowKey) return r;
        const merged = { ...r, ...patch };
        if (descriptionMode === 'REMOVE_ALL' && merged.selected && merged.saveStatus !== 'SAVED') {
          merged.finalDescription = '';
        }
        return merged;
      })
    );
  }

  function applyUnitDefaultToUnmodifiedRows(unitId: string, unitTitle: string) {
    setDraftRows((prev) =>
      prev.map((r) =>
        r.saveStatus === 'SAVED' || r.suggestedUnitId
          ? r
          : { ...r, targetUnitId: unitId, targetUnitTitle: unitTitle }
      )
    );
  }

  function applyLessonDefaultToUnmodifiedRows(lessonId: string) {
    setDraftRows((prev) =>
      prev.map((r) =>
        r.saveStatus === 'SAVED' || r.suggestedLessonId ? r : { ...r, targetLessonId: lessonId }
      )
    );
  }

  const readyToSaveRows = useMemo(
    () =>
      draftRows.filter((row) => {
        if (!row.selected || row.saveStatus === 'SAVED') return false;
        return validateRowForBulkSave(row, {
          saveMode,
          subjectId: selectedSubjectId,
          teacherId: selectedTeacher?.id || '',
          defaultLessonId: selectedLessonId,
        }).valid;
      }),
    [draftRows, saveMode, selectedSubjectId, selectedTeacher, selectedLessonId]
  );

  const visibleRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return draftRows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row }) => {
        if (filterTab === 'VALID') {
          return row.playableInApp && row.duplicateType === 'NONE';
        }
        if (filterTab === 'DUPLICATE') {
          return row.duplicateType !== 'NONE';
        }
        if (filterTab === 'ISSUES') {
          return !row.playableInApp || row.missingDataAlerts.length > 0 || row.similarityAlerts.length > 0;
        }
        return true;
      })
      .filter(({ row }) => {
        if (!q) return true;
        return (
          row.editedTitle.toLowerCase().includes(q) ||
          row.channelTitle.toLowerCase().includes(q) ||
          row.videoId.toLowerCase().includes(q)
        );
      });
  }, [draftRows, filterTab, searchQuery]);

  async function handleBulkSave(onlyFailed = false) {
    if (!selectedSubject) {
      onToast('يرجى تحديد المادة الدراسية أولاً.', true);
      return;
    }
    if (saveMode === 'LESSON_CONTENT_BLOCKS') {
      if (!selectedTeacher) {
        onToast('يرجى تحديد الأستاذ المرتبط بشرح الدرس.', true);
        return;
      }
      if (!selectedLessonId && draftRows.some((r) => r.selected && !r.targetLessonId)) {
        onToast('يرجى اختيار الدرس المستهدف لإضافة الفيديوهات إليه.', true);
        return;
      }
    }

    if (!onlyFailed && readyToSaveRows.length === 0) {
      onToast('لا توجد فيديوهات صالحة محددة للحفظ.', true);
      return;
    }

    setSaving(true);
    setSavingProgress({ done: 0, total: onlyFailed ? saveReport?.failedCount || 1 : readyToSaveRows.length });
    try {
      const { rows: updatedRows, report } = await executeBulkPlaylistImport({
        rows: draftRows,
        saveMode,
        descriptionMode,
        subject: selectedSubject,
        units: subjectUnits,
        lessons: store.lessons,
        explanations: store.explanations,
        blocks: store.blocks,
        teacher: selectedTeacher,
        defaultUnitId: selectedUnitId,
        defaultUnitTitle: selectedUnit?.title || manualUnitTitle || 'الوحدة الأولى',
        defaultLessonId: selectedLessonId,
        status: isTeacherOnly ? 'DRAFT' : publishStatus,
        staff,
        playlistTitle: fetchMeta?.playlist.title || 'قائمة تشغيل YouTube',
        onlyFailed,
        upsertFn: upsertEntity,
        auditFn: recordAudit,
        onProgress: (done, total) => setSavingProgress({ done, total }),
      });

      setDraftRows(updatedRows);
      setSaveReport(report);
      if (report.failedCount === 0 && report.succeededCount > 0) {
        onToast(`تم اعتماد وحفظ ${report.succeededCount} فيديو بنجاح داخل تطبيق مداد.`);
      } else if (report.succeededCount > 0 && report.failedCount > 0) {
        onToast(
          `تم حفظ ${report.succeededCount} فيديو، وفشل ${report.failedCount}. يمكنك إعادة محاولة الفاشلة فقط.`,
          true
        );
      } else if (report.failedCount > 0) {
        onToast(`فشل حفظ ${report.failedCount} فيديو. راجع التفاصيل وأعد المحاولة.`, true);
      } else {
        onToast('تم تخطي العناصر غير المؤهلة ولم يُحفظ أي عنصر جديد.', true);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'حدث خطأ أثناء الحفظ الجماعي.', true);
    } finally {
      setSaving(false);
      setSavingProgress(null);
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="الاستيراد الذكي لقوائم تشغيل YouTube"
        subtitle="اجلب قائمة تشغيل YouTube كاملة مع فحص التضمين داخل التطبيق (YT_150) والمدة والتكرار، ثم راجع التنظيم المقترح بالذكاء الاصطناعي واعتمد الحفظ في Firestore."
        action={
          <button
            type="button"
            onClick={() => void refreshStatus()}
            disabled={statusLoading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${statusLoading ? 'animate-spin' : ''}`} />
            فحص جاهزية الخادم والمفاتيح
          </button>
        }
      />

      {/* Server & Key Status Banner */}
      {statusError ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900">
          <div className="mb-1 flex items-center gap-2 font-bold">
            <AlertCircle className="h-4 w-4 text-rose-600" />
            تعذر الاتصال بنقطة استيراد YouTube على النطاق الحالي
          </div>
          <p className="leading-relaxed">{statusError}</p>
          <p className="mt-1.5 text-[11px] opacity-90">
            في الإنتاج تعمل الواجهة عبر Cloudflare Pages Functions على المسار
            <code dir="ltr" className="mx-1 rounded bg-white px-1.5 py-0.5 font-mono">/api/youtube/*</code>
            بنفس النطاق دون كشف أي مفاتيح في المتصفح.
          </p>
        </div>
      ) : (
        backendStatus && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div
              className={`rounded-2xl border p-3.5 text-xs ${
                backendStatus.youtubeConfigured
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              <div className="flex items-center gap-2 font-bold">
                <Youtube className="h-4 w-4" />
                YouTube Data API v3:{' '}
                {backendStatus.youtubeConfigured
                  ? `جاهز (${backendStatus.runtime === 'cloudflare-pages-functions' ? 'Cloudflare Pages Functions' : 'الخادم الموثوق'})`
                  : 'مفتاح YOUTUBE_API_KEY غير مهيأ'}
              </div>
              {!backendStatus.youtubeConfigured && (
                <p className="mt-1 leading-relaxed">
                  أضف <code dir="ltr">YOUTUBE_API_KEY</code> في إعدادات Secrets / Environment variables الخاصة بـ Cloudflare Pages
                  (أو في <code dir="ltr">.dev.vars</code> محلياً) بعد تفعيل YouTube Data API v3، ولا تضعه أبداً في
                  <code dir="ltr" className="mx-1">VITE_*</code>.
                </p>
              )}
            </div>

            <div
              className={`rounded-2xl border p-3.5 text-xs ${
                backendStatus.geminiConfigured
                  ? 'border-sky-200 bg-sky-50 text-sky-900'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              <div className="flex items-center gap-2 font-bold">
                <Sparkles className="h-4 w-4" />
                منظّم الذكاء الاصطناعي:{' '}
                {backendStatus.geminiConfigured
                  ? `Gemini مفعّل (${backendStatus.geminiModel})`
                  : 'يعمل بالتحليل القواعدي المحايد (GEMINI_API_KEY غير مضاف)'}
              </div>
              <p className="mt-1 text-[11px] opacity-90">
                المفاتيح محمية في بيئة Cloudflare Pages Functions فقط ولا تُكشف أبداً في الواجهة أو Git.
              </p>
            </div>
          </div>
        )
      )}

      {isTeacherOnly && (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-3.5 text-xs text-sky-900">
          <div className="flex items-center gap-2 font-bold">
            <ShieldCheck className="h-4 w-4 text-sky-700" />
            وضع الأستاذ (مسودة آمنة)
          </div>
          <p className="mt-1">
            وفق صلاحيات حسابك، تُحفظ الفيديوهات المستوردة كمسودة (Draft) داخل شرحك الخاص لدرس موجود، ويراجعها المدير قبل النشر للطلاب.
          </p>
        </div>
      )}

      {/* Step 1: Playlist URL & Target Curriculum Config */}
      <form onSubmit={handleFetchPlaylist} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#0F294A] text-xs font-bold text-white">
            1
          </span>
          <h3 className="text-sm font-extrabold text-[#0F294A]">رابط قائمة التشغيل وتحديد الوجهة الأكاديمية</h3>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className="mb-1 block text-xs font-bold text-slate-700">
              رابط قائمة تشغيل YouTube كاملة *
            </label>
            <input
              type="text"
              dir="ltr"
              required
              value={playlistUrl}
              onChange={(e) => setPlaylistUrl(e.target.value)}
              placeholder="https://www.youtube.com/playlist?list=PLxxxxxxxxxxxxxxxx"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-left font-mono text-xs text-slate-800 focus:border-sky-400 focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={fetching || !playlistUrl.trim()}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-[#0F294A] px-5 py-2.5 text-xs font-bold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {fetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {fetching ? 'جاري الجلب...' : 'جلب الفيديوهات'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              تصفية حسب المرحلة / الصف / الفرع
            </label>
            <select
              value={selectedNodeId}
              onChange={(e) => setSelectedNodeId(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="">كل المراحل والصفوف والفروع</option>
              {activeNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.typeLabel}: {n.title}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">المادة الدراسية *</label>
            <select
              required
              value={selectedSubjectId}
              onChange={(e) => {
                setSelectedSubjectId(e.target.value);
                setSelectedUnitId('');
                setSelectedLessonId('');
              }}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              {filteredSubjects.length === 0 && <option value="">لا توجد مواد مطابقة</option>}
              {filteredSubjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">طريقة الحفظ في Firestore</label>
            <select
              value={saveMode}
              disabled={isTeacherOnly}
              onChange={(e) => setSaveMode(e.target.value as PlaylistSaveMode)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 disabled:bg-slate-100"
            >
              {canEditLessons && (
                <option value="NEW_LESSONS">إنشاء دروس مستقلة متسلسلة داخل الوحدة</option>
              )}
              <option value="LESSON_CONTENT_BLOCKS">إضافة ككتل فيديو داخل شرح أستاذ لدرس قائم</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">الوحدة الافتراضية</label>
            <select
              value={selectedUnitId}
              onChange={(e) => {
                const chosen = subjectUnits.find((u) => u.id === e.target.value);
                setSelectedUnitId(e.target.value);
                const nextTitle = chosen?.title || manualUnitTitle;
                if (chosen) setManualUnitTitle(chosen.title);
                applyUnitDefaultToUnmodifiedRows(e.target.value, nextTitle);
              }}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="">كتابة اسم وحدة يدوياً</option>
              {subjectUnits.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.sortOrder}. {u.title}
                </option>
              ))}
            </select>
          </div>

          {saveMode === 'NEW_LESSONS' && !selectedUnitId ? (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">اسم الوحدة الافتراضي</label>
              <input
                type="text"
                value={manualUnitTitle}
                onChange={(e) => {
                  setManualUnitTitle(e.target.value);
                  applyUnitDefaultToUnmodifiedRows('', e.target.value);
                }}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              />
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">
                الدرس المستهدف {saveMode === 'LESSON_CONTENT_BLOCKS' ? '*' : '(اختياري)'}
              </label>
              <select
                value={selectedLessonId}
                onChange={(e) => {
                  setSelectedLessonId(e.target.value);
                  applyLessonDefaultToUnmodifiedRows(e.target.value);
                }}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="">
                  {saveMode === 'NEW_LESSONS' ? 'سيُنشأ درس لكل فيديو تلقائياً' : 'اختر الدرس المستهدف...'}
                </option>
                {filteredLessonsForUnit.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.unitTitle} — {l.title}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              الأستاذ {saveMode === 'LESSON_CONTENT_BLOCKS' ? '*' : '(اختياري)'}
            </label>
            <select
              value={selectedTeacher?.id || ''}
              disabled={isTeacherOnly}
              onChange={(e) => setSelectedTeacherId(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 disabled:bg-slate-100"
            >
              {!isTeacherOnly && <option value="">بدون تحديد أستاذ</option>}
              {activeTeachers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          {!isTeacherOnly && (
            <StatusSelector value={publishStatus} onChange={setPublishStatus} />
          )}
        </div>
        {fetching && fetchProgress && (
          <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
            <div className="flex items-center justify-between gap-2 font-bold">
              <span>
                جاري الجلب على دفعات متتالية (الدفعة {fetchProgress.batchesCompleted + 1}): تم جلب{' '}
                {fetchProgress.fetchedVideos}
                {fetchProgress.expectedTotal > 0 ? ` من أصل ~${fetchProgress.expectedTotal}` : ''} فيديو...
              </span>
              <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
            </div>
          </div>
        )}

        {!fetching && fetchSession && fetchSession.hasMore && (
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 sm:flex-row sm:items-center">
            <div>
              <p className="font-bold">
                {fetchSession.failedAtBatch
                  ? `توقف الجلب مؤقتاً عند الدفعة ${fetchSession.failedAtBatch} (تم حفظ ${fetchSession.videos.length} فيديو مجلوب بنجاح)`
                  : `تم جلب ${fetchSession.videos.length} فيديو وتوجد دفعات إضافية في قائمة التشغيل`}
              </p>
              {fetchSession.lastError && <p className="mt-1 text-[11px] text-rose-800">{fetchSession.lastError}</p>}
            </div>
            <button
              type="button"
              onClick={() => void handleResumeFetch()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-bold text-white hover:bg-amber-700"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              استكمال الجلب من نقطة التوقف
            </button>
          </div>
        )}
      </form>

      {/* Step 2 & 3: Fetched Playlist Overview, AI Organization & Pre-Save Review */}
      {fetchMeta && (
        <div className="space-y-4">
          {/* Playlist Summary Header */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
              <div className="flex items-start gap-3">
                {fetchMeta.playlist.thumbnailUrl && (
                  <img
                    src={fetchMeta.playlist.thumbnailUrl}
                    alt={fetchMeta.playlist.title}
                    className="h-16 w-28 shrink-0 rounded-xl border border-slate-200 object-cover"
                  />
                )}
                <div>
                  <h3 className="text-base font-extrabold text-[#0F294A]">{fetchMeta.playlist.title}</h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {fetchMeta.playlist.channelTitle || 'قناة YouTube'} • {fetchMeta.stats.total} فيديو مجلوب ({fetchMeta.playlist.pagesFetched} دفعة)
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 font-bold text-emerald-800">
                      صالح للتطبيق: {fetchMeta.stats.playable}
                    </span>
                    {fetchMeta.stats.embedDisabled > 0 && (
                      <span className="rounded-full bg-rose-100 px-2.5 py-0.5 font-bold text-rose-800">
                        ممنوع التضمين YT_150: {fetchMeta.stats.embedDisabled}
                      </span>
                    )}
                    {fetchMeta.stats.privateOrDeleted > 0 && (
                      <span className="rounded-full bg-rose-100 px-2.5 py-0.5 font-bold text-rose-800">
                        خاص/محذوف: {fetchMeta.stats.privateOrDeleted}
                      </span>
                    )}
                    {fetchMeta.stats.incompleteData > 0 && (
                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-bold text-amber-800">
                        بيانات ناقصة: {fetchMeta.stats.incompleteData}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={analyzing || draftRows.length === 0}
                  onClick={() => void handleAnalyzeWithAi()}
                  className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-sky-700 disabled:opacity-50"
                >
                  {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {analyzing && analyzeProgress
                    ? `جاري التحليل (${analyzeProgress.done}/${analyzeProgress.total})...`
                    : analyzing
                      ? 'جاري التحليل...'
                      : 'تحليل القائمة بالذكاء الاصطناعي'}
                </button>
              </div>
            </div>

            {fetchMeta.warnings.length > 0 && (
              <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                {fetchMeta.warnings.map((w, i) => (
                  <p key={i}>• {w}</p>
                ))}
              </div>
            )}

            {aiDisclaimer && (
              <div className="mt-3 space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3.5 text-xs text-sky-950">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-extrabold">
                    نتائج التنظيم الذكي ({analysisSummary?.analysisSource === 'GEMINI_AI' ? 'Gemini AI' : 'تحليل محايد بدون API'}):
                  </span>
                  <button
                    type="button"
                    disabled={descriptionMode === 'REMOVE_ALL'}
                    onClick={() =>
                      setDraftRows((prev) =>
                        prev.map((r) =>
                          r.suggestedDescription && r.saveStatus !== 'SAVED'
                            ? { ...r, finalDescription: r.suggestedDescription }
                            : r
                        )
                      )
                    }
                    className="rounded-lg border border-sky-300 bg-white px-2.5 py-1 text-[11px] font-bold text-sky-800 hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {descriptionMode === 'REMOVE_ALL'
                      ? 'تم تعطيل تطبيق الوصف المقترح (سياسة إزالة الوصف مفعّلة)'
                      : 'تطبيق الوصف المقترح على الكل'}
                  </button>
                </div>
                <p className="leading-relaxed">{aiDisclaimer}</p>
                {aiWarnings.map((w, i) => (
                  <p key={i} className="text-amber-800">• {w}</p>
                ))}
              </div>
            )}
          </div>

          {/* Description Policy Control Before Final Approval */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h4 className="text-xs font-extrabold text-[#0F294A]">
                  خيارات الوصف قبل اعتماد وحفظ الفيديوهات في تطبيق مداد
                </h4>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  يؤثر هذا الخيار على البيانات المحفوظة في مداد فقط ولا يعدّل أي فيديو أو وصف على YouTube.
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <label
                  className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                    descriptionMode === 'KEEP_ORIGINAL'
                      ? 'border-[#0F294A] bg-sky-50 text-[#0F294A]'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <input
                    type="radio"
                    name="playlistDescriptionMode"
                    value="KEEP_ORIGINAL"
                    checked={descriptionMode === 'KEEP_ORIGINAL'}
                    disabled={saving}
                    onChange={() => handleDescriptionModeChange('KEEP_ORIGINAL')}
                    className="h-3.5 w-3.5 text-[#0F294A]"
                  />
                  <span>الاحتفاظ بالوصف الأصلي</span>
                </label>

                <label
                  className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                    descriptionMode === 'REMOVE_ALL'
                      ? 'border-amber-500 bg-amber-50 text-amber-950'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <input
                    type="radio"
                    name="playlistDescriptionMode"
                    value="REMOVE_ALL"
                    checked={descriptionMode === 'REMOVE_ALL'}
                    disabled={saving}
                    onChange={() => handleDescriptionModeChange('REMOVE_ALL')}
                    className="h-3.5 w-3.5 text-amber-600"
                  />
                  <span>إزالة الوصف الأصلي من جميع الفيديوهات المحددة</span>
                </label>
              </div>
            </div>
            {descriptionMode === 'REMOVE_ALL' && (
              <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] font-semibold text-amber-900">
                سيتم حفظ جميع الفيديوهات المحددة بدون وصف داخل مداد (مع الاحتفاظ بالعنوان، الرابط، الصورة المصغرة، المدة، والترتيب)، ولن يُطبَّق الوصف المقترح تلقائياً.
              </p>
            )}
          </div>

          {/* Review Controls Toolbar */}
          <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['ALL', `الكل (${draftRows.length})`],
                  [
                    'VALID',
                    `صالحة للاستيراد (${draftRows.filter((r) => r.playableInApp && r.duplicateType === 'NONE').length})`,
                  ],
                  [
                    'DUPLICATE',
                    `مكررة (${draftRows.filter((r) => r.duplicateType !== 'NONE').length})`,
                  ],
                  [
                    'ISSUES',
                    `تحذيرات (${draftRows.filter((r) => !r.playableInApp || r.missingDataAlerts.length > 0 || r.similarityAlerts.length > 0).length})`,
                  ],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setFilterTab(tabKey)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                    filterTab === tabKey
                      ? 'bg-[#0F294A] text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-2.5 right-3 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="بحث في العناوين..."
                  className="rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-8 pl-3 text-xs focus:border-sky-400 focus:bg-white focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  setDraftRows((prev) => {
                    const updated = prev.map((r) =>
                      r.saveStatus === 'SAVED'
                        ? r
                        : { ...r, selected: r.playableInApp && r.duplicateType === 'NONE' }
                    );
                    return applyDescriptionModeToDraftRows(updated, descriptionMode);
                  })
                }
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
              >
                تحديد الصالحة فقط
              </button>
              <button
                type="button"
                onClick={() =>
                  setDraftRows((prev) =>
                    prev.map((r) => (r.saveStatus === 'SAVED' ? r : { ...r, selected: false }))
                  )
                }
                className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                إلغاء تحديد الكل
              </button>
            </div>
          </div>

          {/* Review Cards List */}
          <div className="space-y-3">
            {visibleRows.length === 0 ? (
              <EmptyBox
                title="لا توجد فيديوهات مطابقة للتصفية الحالية"
                subtitle="بدّل تبويب التصفية أو عدّل نص البحث لعرض باقي عناصر القائمة."
              />
            ) : (
              visibleRows.map(({ row, idx }) => (
                <PlaylistReviewRowCard
                  key={row.rowKey}
                  row={row}
                  index={idx}
                  totalCount={draftRows.length}
                  saveMode={saveMode}
                  descriptionMode={descriptionMode}
                  units={subjectUnits}
                  subjectLessons={subjectLessons}
                  disabled={saving}
                  onToggleSelect={(selected) => updateRowAt(row.rowKey, { selected })}
                  onMove={(delta) => setDraftRows((prev) => moveDraftRow(prev, idx, delta))}
                  onUpdateRow={(patch) => updateRowAt(row.rowKey, patch)}
                />
              ))
            )}
          </div>

          {/* Step 4: Explicit Bulk Save Footer */}
          <div className="sticky bottom-4 z-20 rounded-2xl border border-sky-200 bg-white/95 p-4 shadow-lg backdrop-blur-xs">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <p className="text-sm font-extrabold text-[#0F294A]">
                  عدد الفيديوهات الجاهزة للاعتماد والحفظ: {readyToSaveRows.length} فيديو
                </p>
                <p className="text-xs text-slate-500">
                  لن يتم حفظ أي فيديو في Firestore قبل الضغط على زر «اعتماد وحفظ جميع الفيديوهات المحددة».
                </p>
                <p className="text-[11px] font-bold text-slate-700">
                  سياسة الوصف الحالية:{' '}
                  <span className={descriptionMode === 'REMOVE_ALL' ? 'text-amber-700' : 'text-sky-700'}>
                    {descriptionMode === 'REMOVE_ALL'
                      ? 'إزالة الوصف الأصلي من جميع الفيديوهات المحددة (حفظ بدون وصف في مداد)'
                      : 'الاحتفاظ بالوصف الأصلي'}
                  </span>
                </p>
                {savingProgress && (
                  <p className="text-xs font-bold text-sky-700">
                    جاري الحفظ: {savingProgress.done} من {savingProgress.total}...
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {saveReport && saveReport.failedCount > 0 && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleBulkSave(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                  >
                    <RefreshCw className="h-4 w-4" />
                    إعادة محاولة الفيديوهات الفاشلة فقط ({saveReport.failedCount})
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving || readyToSaveRows.length === 0}
                  onClick={() => void handleBulkSave(false)}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  اعتماد وحفظ جميع الفيديوهات المحددة ({readyToSaveRows.length})
                </button>
              </div>
            </div>

            {saveReport && (
              <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3 text-xs">
                <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  تم حفظ: {saveReport.succeededCount}
                </span>
                {saveReport.failedCount > 0 && (
                  <span className="inline-flex items-center gap-1 font-bold text-rose-700">
                    <AlertTriangle className="h-4 w-4" />
                    فشل: {saveReport.failedCount}
                  </span>
                )}
                {saveReport.skippedCount > 0 && (
                  <span className="font-semibold text-slate-600">
                    تم تخطي (غير صالح/مكرر): {saveReport.skippedCount}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {!fetchMeta && (
        <EmptyBox
          title="ابدأ بلصق رابط قائمة تشغيل YouTube"
          subtitle="الصق رابط القائمة في الخطوة (1) واختر المادة ثم اضغط «جلب الفيديوهات» لمعاينة القائمة وتنظيمها قبل الحفظ."
        />
      )}
    </div>
  );
}
