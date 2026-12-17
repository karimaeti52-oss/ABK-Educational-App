import { useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  RotateCcw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  ImportedPlaylistDraftRow,
  Lesson,
  PlaylistDescriptionMode,
  PlaylistSaveMode,
  UnitItem,
} from '../types';

export function PlaylistReviewRowCard({
  row,
  index,
  totalCount,
  saveMode,
  descriptionMode = 'KEEP_ORIGINAL',
  units,
  subjectLessons,
  disabled,
  onToggleSelect,
  onMove,
  onUpdateRow,
}: {
  row: ImportedPlaylistDraftRow;
  index: number;
  totalCount: number;
  saveMode: PlaylistSaveMode;
  descriptionMode?: PlaylistDescriptionMode;
  units: UnitItem[];
  subjectLessons: Lesson[];
  disabled: boolean;
  onToggleSelect: (selected: boolean) => void;
  onMove: (delta: -1 | 1) => void;
  onUpdateRow: (patch: Partial<ImportedPlaylistDraftRow>) => void;
}) {
  const [showOriginalDesc, setShowOriginalDesc] = useState(false);
  const removeDescriptionForThisRow = descriptionMode === 'REMOVE_ALL' && row.selected;

  const isPlayable = row.playableInApp;
  const isDuplicate = row.duplicateType !== 'NONE';
  const hasWarnings =
    row.missingDataAlerts.length > 0 || row.similarityAlerts.length > 0 || !isPlayable;

  return (
    <div
      className={`rounded-2xl border p-4 transition ${
        row.saveStatus === 'SAVED'
          ? 'border-emerald-300 bg-emerald-50/40'
          : row.saveStatus === 'FAILED'
            ? 'border-rose-300 bg-rose-50/50'
            : !isPlayable
              ? 'border-rose-200 bg-rose-50/30'
              : isDuplicate
                ? 'border-amber-200 bg-amber-50/30'
                : row.selected
                  ? 'border-sky-300 bg-white shadow-2xs'
                  : 'border-slate-200 bg-slate-50/60'
      }`}
    >
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        {/* Selection + Reorder + Thumbnail */}
        <div className="flex items-start gap-3">
          <div className="flex flex-col items-center gap-1.5 pt-1">
            <input
              type="checkbox"
              checked={row.selected}
              disabled={disabled || !isPlayable || row.saveStatus === 'SAVED'}
              onChange={(e) => onToggleSelect(e.target.checked)}
              aria-label={`تحديد الفيديو ${row.editedTitle}`}
              className="h-4 w-4 rounded border-slate-300 text-[#0F294A] focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
            />
            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-bold text-slate-700">
              #{index + 1}
            </span>
            <div className="flex flex-col gap-1">
              <button
                type="button"
                disabled={disabled || index === 0 || row.saveStatus === 'SAVED'}
                onClick={() => onMove(-1)}
                title="تحريك للأعلى"
                className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30"
              >
                <ArrowUp className="h-3 w-3" />
              </button>
              <button
                type="button"
                disabled={disabled || index === totalCount - 1 || row.saveStatus === 'SAVED'}
                onClick={() => onMove(1)}
                title="تحريك للأسفل"
                className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30"
              >
                <ArrowDown className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="relative h-20 w-32 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-900">
            {row.thumbnailUrl ? (
              <img
                src={row.thumbnailUrl}
                alt={row.editedTitle}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[11px] text-slate-300">
                لا توجد صورة
              </div>
            )}
            {row.durationLabel && (
              <span
                dir="ltr"
                className="absolute bottom-1 left-1 inline-flex items-center gap-1 rounded-md bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white"
              >
                <Clock className="h-2.5 w-2.5" />
                {row.durationLabel}
              </span>
            )}
          </div>
        </div>

        {/* Main Editable Content */}
        <div className="min-w-0 flex-1 space-y-2.5">
          {/* Status Pills */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-semibold text-slate-700">
              الترتيب الأصلي: {row.originalOrder}
            </span>
            {row.channelTitle && (
              <span className="rounded-full bg-sky-50 px-2.5 py-0.5 font-semibold text-sky-800">
                القناة: {row.channelTitle}
              </span>
            )}
            {isPlayable ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 font-bold text-emerald-800">
                <CheckCircle2 className="h-3 w-3" />
                صالح للتشغيل داخل التطبيق
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 font-bold text-rose-800">
                <XCircle className="h-3 w-3" />
                {row.issueStatus === 'embed_disabled'
                  ? 'ممنوع التضمين (YT_150)'
                  : row.issueStatus === 'private_video'
                    ? 'فيديو خاص (Private)'
                    : row.issueStatus === 'deleted_video'
                      ? 'فيديو محذوف'
                      : 'غير متاح للتشغيل'}
              </span>
            )}
            {row.duplicateType === 'EXISTING_IN_APP' && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 font-bold text-amber-900">
                <AlertTriangle className="h-3 w-3" />
                مكرر: موجود مسبقاً في التطبيق
              </span>
            )}
            {row.duplicateType === 'DUPLICATE_IN_PLAYLIST' && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 font-bold text-amber-900">
                <AlertTriangle className="h-3 w-3" />
                مكرر داخل نفس القائمة
              </span>
            )}
            {row.saveStatus === 'SAVED' && (
              <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 font-bold text-white">
                تم الحفظ ✓
              </span>
            )}
            {row.saveStatus === 'FAILED' && (
              <span className="rounded-full bg-rose-600 px-2.5 py-0.5 font-bold text-white">
                فشل الحفظ
              </span>
            )}
            {row.saveStatus === 'SKIPPED' && (
              <span className="rounded-full bg-slate-500 px-2.5 py-0.5 font-bold text-white">
                تم التخطي
              </span>
            )}
          </div>

          {/* Title + Target Selector */}
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12">
            <div className="md:col-span-7">
              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                عنوان الفيديو / الدرس
              </label>
              <input
                type="text"
                maxLength={140}
                disabled={disabled || row.saveStatus === 'SAVED'}
                value={row.editedTitle}
                onChange={(e) => onUpdateRow({ editedTitle: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-[#0F294A] focus:border-sky-400 focus:outline-none disabled:bg-slate-100"
              />
            </div>

            <div className="md:col-span-5">
              {saveMode === 'NEW_LESSONS' ? (
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    الوحدة المستهدفة لهذا الفيديو
                  </label>
                  <select
                    disabled={disabled || row.saveStatus === 'SAVED'}
                    value={row.targetUnitId}
                    onChange={(e) => {
                      const chosen = units.find((u) => u.id === e.target.value);
                      onUpdateRow({
                        targetUnitId: e.target.value,
                        targetUnitTitle: chosen?.title || row.targetUnitTitle,
                      });
                    }}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 disabled:bg-slate-100"
                  >
                    <option value="">استخدام اسم الوحدة الافتراضي ({row.targetUnitTitle || 'الوحدة الأولى'})</option>
                    {units.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.sortOrder}. {u.title}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    الدرس المستهدف (ككتلة YOUTUBE_VIDEO)
                  </label>
                  <select
                    disabled={disabled || row.saveStatus === 'SAVED'}
                    value={row.targetLessonId}
                    onChange={(e) => onUpdateRow({ targetLessonId: e.target.value })}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 disabled:bg-slate-100"
                  >
                    <option value="">اختر الدرس المستهدف...</option>
                    {subjectLessons.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.unitTitle} — {l.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>

          {/* URL & Alerts */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            {row.watchUrl ? (
              <a
                href={row.watchUrl}
                target="_blank"
                rel="noopener noreferrer"
                dir="ltr"
                className="inline-flex items-center gap-1 font-mono text-[11px] text-sky-700 hover:underline"
              >
                <ExternalLink className="h-3 w-3" />
                {row.watchUrl}
              </a>
            ) : (
              <span className="text-rose-600">لا يوجد رابط فيديو صالح</span>
            )}
          </div>

          {hasWarnings && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 text-[11px] text-amber-950">
              {!isPlayable && row.issueMessageAr && (
                <p className="font-bold text-rose-700">{row.issueMessageAr}</p>
              )}
              {row.similarityAlerts.map((msg, i) => (
                <p key={`sim_${i}`}>• {msg}</p>
              ))}
              {row.missingDataAlerts
                .filter((msg) => msg !== row.issueMessageAr)
                .map((msg, i) => (
                  <p key={`miss_${i}`}>• {msg}</p>
                ))}
            </div>
          )}

          {row.saveError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
              {row.saveError}
            </div>
          )}

          {/* Description Editing & Clear Distinction: Original vs AI Suggested vs Removal Policy */}
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-[11px] font-bold text-slate-700">
                  الوصف النهائي الذي سيُحفظ في التطبيق
                </label>
                {removeDescriptionForThisRow && (
                  <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                    سيُحفظ بدون وصف (خيار إزالة الوصف مفعّل)
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowOriginalDesc((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  {showOriginalDesc ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  الوصف الأصلي ({row.originalDescription ? 'متوفر' : 'فارغ'})
                </button>
                {row.suggestedDescription && (
                  <button
                    type="button"
                    disabled={disabled || row.saveStatus === 'SAVED' || removeDescriptionForThisRow}
                    onClick={() => onUpdateRow({ finalDescription: row.suggestedDescription })}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-bold text-sky-800 hover:bg-sky-100 disabled:opacity-40"
                  >
                    <Sparkles className="h-3 w-3" />
                    تطبيق الوصف المقترح
                  </button>
                )}
                {row.finalDescription !== row.originalDescription && (
                  <button
                    type="button"
                    disabled={disabled || row.saveStatus === 'SAVED' || removeDescriptionForThisRow}
                    onClick={() => onUpdateRow({ finalDescription: row.originalDescription })}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" />
                    استعادة الأصلي
                  </button>
                )}
              </div>
            </div>

            {removeDescriptionForThisRow ? (
              <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                سيتم حفظ هذا الفيديو في مداد بدون أي وصف، مع الاحتفاظ بالعنوان والرابط والصورة المصغرة والمدة والترتيب، ودون أي تعديل على YouTube.
              </div>
            ) : (
              <textarea
                rows={2}
                maxLength={1000}
                disabled={disabled || row.saveStatus === 'SAVED'}
                value={row.finalDescription}
                onChange={(e) => onUpdateRow({ finalDescription: e.target.value })}
                placeholder="اكتب أو عدّل وصف الفيديو (اختياري)..."
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 focus:border-sky-400 focus:outline-none disabled:bg-slate-100"
              />
            )}

            {showOriginalDesc && (
              <div className="rounded-lg border border-slate-200 bg-white p-2 text-[11px] text-slate-600">
                <p className="mb-1 font-bold text-slate-800">الوصف الأصلي من YouTube:</p>
                <p className="whitespace-pre-wrap">
                  {row.originalDescription || 'لا يوجد وصف أصلي مكتوب في صفحة الفيديو على YouTube.'}
                </p>
              </div>
            )}

            {row.suggestedDescription && (
              <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2 text-[11px] text-sky-950">
                <p className="mb-0.5 font-bold text-sky-800">
                  الوصف المقترح بالذكاء الاصطناعي (اختياري — {row.aiSource === 'GEMINI_AI' ? 'Gemini' : 'تحليل محايد'}):
                </p>
                <p>{row.suggestedDescription}</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
