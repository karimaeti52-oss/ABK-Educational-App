import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  Microscope,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ScienceDiagramDraft, ScienceDiagramLabelDraft } from '../types';

function makeEmptyDiagram(): ScienceDiagramDraft {
  const ts = Date.now();
  return {
    id: `sci_${ts}`,
    gradeId: 'grade_9',
    gradeTitle: 'الصف التاسع',
    subjectId: 'science',
    subjectTitle: 'العلوم',
    unitId: 'unit_1',
    unitTitle: '',
    unitOrder: 1,
    lessonId: 'lesson_1',
    lessonTitle: '',
    lessonOrder: 1,
    title: '',
    description: '',
    solvedImageUrl: '',
    solvedAssetPath: '',
    numberedImageUrl: '',
    numberedAssetPath: '',
    pairVerified: false,
    quizEnabled: false,
    published: true,
    sourcePageSolved: null,
    sourcePageNumbered: null,
    sortOrder: 1,
    labels: [{ partNumber: 1, labelAr: '', acceptedAliases: [], hint: '' }],
    updatedAtMillis: ts,
  };
}

export function ScienceDiagramsSection({
  onToast,
}: {
  onToast: (msg: string, isError?: boolean) => void;
}) {
  const [diagrams, setDiagrams] = useState<ScienceDiagramDraft[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ScienceDiagramDraft>(makeEmptyDiagram());
  const [filterText, setFilterText] = useState('');

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return diagrams;
    return diagrams.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.unitTitle.toLowerCase().includes(q) ||
        d.lessonTitle.toLowerCase().includes(q) ||
        d.gradeTitle.toLowerCase().includes(q)
    );
  }, [diagrams, filterText]);

  const hasDuplicatePartNumbers = useMemo(() => {
    const nums = draft.labels.map((l) => l.partNumber).filter((n) => n > 0);
    return nums.length !== new Set(nums).size;
  }, [draft.labels]);

  function handleSaveLocal() {
    if (!draft.id.trim() || !draft.title.trim()) {
      onToast('أدخل معرف الرسمة وعنوانها قبل الحفظ.', true);
      return;
    }
    if (draft.quizEnabled && !draft.pairVerified) {
      onToast('لا يمكن تفعيل الاختبار قبل تأكيد تطابق زوج الصورتين (المحلولة والمرقّمة).', true);
      return;
    }
    if (draft.quizEnabled && hasDuplicatePartNumbers) {
      onToast('توجد أرقام أجزاء مكررة؛ عالج التكرار قبل تفعيل الاختبار.', true);
      return;
    }
    const cleanLabels: ScienceDiagramLabelDraft[] = draft.labels
      .filter((l) => l.partNumber > 0 && l.labelAr.trim())
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((l) => ({
        partNumber: l.partNumber,
        labelAr: l.labelAr.trim(),
        acceptedAliases: (l.acceptedAliases || []).map((a) => a.trim()).filter(Boolean),
        ...(l.hint?.trim() ? { hint: l.hint.trim() } : {}),
      }));

    const normalized: ScienceDiagramDraft = {
      ...draft,
      id: draft.id.trim(),
      title: draft.title.trim(),
      labels: cleanLabels,
      updatedAtMillis: Date.now(),
    };

    setDiagrams((prev) => {
      const idx = prev.findIndex((item) => item.id === normalized.id || item.id === editingId);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = normalized;
        return next;
      }
      return [...prev, normalized];
    });
    setEditingId(normalized.id);
    onToast(`تم حفظ مسودة «${normalized.title}» محلياً بنجاح (دون تعديل قاعدة الإنتاج).`);
  }

  function handleExportJson() {
    const bundle = {
      schemaVersion: 1,
      title: 'رسومات العلوم — منصة مداد التعليمية',
      sourceLabel: 'تم التصدير من لوحة إدارة مداد التعليمية',
      updatedAtMillis: Date.now(),
      diagrams,
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'catalog.json';
    a.click();
    URL.revokeObjectURL(url);
    onToast(`تم تصدير ${diagrams.length} رسمة إلى ملف catalog.json بنجاح.`);
  }

  function handleImportJson(file: File | undefined) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        const list = Array.isArray(parsed.diagrams) ? (parsed.diagrams as ScienceDiagramDraft[]) : [];
        if (list.length === 0) {
          onToast('الملف لا يحتوي على قائمة diagrams صالحة.', true);
          return;
        }
        setDiagrams(list);
        setDraft(list[0]);
        setEditingId(list[0].id);
        onToast(`تم استيراد ${list.length} رسمة للمراجعة والتعديل محلياً.`);
      } catch {
        onToast('تعذر قراءة ملف JSON؛ تأكد من صحة التنسيق.', true);
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function updateLabel(idx: number, patch: Partial<ScienceDiagramLabelDraft>) {
    setDraft((prev) => ({
      ...prev,
      labels: prev.labels.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  }

  return (
    <div className="space-y-5">
      <div className="rounded-3xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-900">
        <div className="mb-1 flex items-center gap-2 font-bold">
          <AlertTriangle className="h-4 w-4 text-amber-600" />
          وضع المسودة الآمنة (دون تعديل قاعدة بيانات الإنتاج)
        </div>
        يتيح هذا القسم تجهيز ومراجعة رسومات العلوم (ربط المحلولة بالمرقّمة، ترتيب المسمّيات، المعاينة، والتحقق من التطابق) وتصدير ملف
        <code className="mx-1 rounded bg-white px-1.5 py-0.5 font-mono text-[11px]">catalog.json</code>
        المطابق تماماً لتطبيق Android. لتمكين المزامنة المباشرة إلى مجموعة
        <code className="mx-1 rounded bg-white px-1.5 py-0.5 font-mono text-[11px]">scienceDiagrams</code>
        في Firestore، يلزم اعتماد تحديث قواعد الأمان في
        <code className="mx-1 rounded bg-white px-1.5 py-0.5 font-mono text-[11px]">firestore.rules</code>
        أولاً.
      </div>

      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#167D83]/10 text-[#167D83]">
            <Microscope className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-[#0F294A]">إدارة قسم رسومات العلوم</h2>
            <p className="text-xs text-slate-500">
              {diagrams.length} مسودة محلية • {diagrams.filter((d) => d.pairVerified && d.quizEnabled).length} جاهزة للاختبار
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setEditingId(null);
              setDraft(makeEmptyDiagram());
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0F294A] px-3.5 py-2 text-xs font-bold text-white hover:bg-sky-700"
          >
            <Plus className="h-4 w-4" />
            رسمة جديدة
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">
            <Upload className="h-4 w-4 text-sky-600" />
            استيراد catalog.json
            <input
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => handleImportJson(e.target.files?.[0])}
            />
          </label>
          <button
            type="button"
            onClick={handleExportJson}
            disabled={diagrams.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            تصدير JSON
          </button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Diagrams List */}
        <div className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-4">
          <input
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="بحث بالعنوان أو الوحدة أو الصف…"
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-sky-500 focus:outline-none"
          />
          {filtered.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              لا توجد رسومات محمّلة بعد. استورد <span className="font-mono">catalog.json</span> أو أضف رسمة جديدة.
            </p>
          ) : (
            <div className="max-h-[540px] space-y-2 overflow-y-auto pl-1">
              {filtered.map((item) => {
                const active = item.id === editingId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setEditingId(item.id);
                      setDraft(item);
                    }}
                    className={`w-full rounded-2xl border p-3 text-right transition ${
                      active
                        ? 'border-sky-500 bg-sky-50'
                        : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-bold text-[#0F294A]">{item.title}</p>
                      {item.pairVerified && item.quizEnabled ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {item.gradeTitle} • {item.unitTitle || 'بدون وحدة'} • {item.labels.length} تسميات
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Diagram Editor & Side-by-side Preview */}
        <div className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-8">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">معرف الرسمة (ID)</label>
              <input
                value={draft.id}
                onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs"
                dir="ltr"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">عنوان الرسمة</label>
              <input
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                placeholder="مثال: مقطع سهمي في الدماغ"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">الصف الدراسي</label>
              <input
                value={draft.gradeTitle}
                onChange={(e) => setDraft({ ...draft, gradeTitle: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">المادة</label>
              <input
                value={draft.subjectTitle}
                onChange={(e) => setDraft({ ...draft, subjectTitle: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">الوحدة</label>
              <input
                value={draft.unitTitle}
                onChange={(e) => setDraft({ ...draft, unitTitle: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">الدرس</label>
              <input
                value={draft.lessonTitle}
                onChange={(e) => setDraft({ ...draft, lessonTitle: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">رابط الصورة المحلولة (HTTPS)</label>
              <input
                value={draft.solvedImageUrl}
                onChange={(e) => setDraft({ ...draft, solvedImageUrl: e.target.value })}
                placeholder="https://..."
                dir="ltr"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">رابط الصورة المرقّمة (HTTPS)</label>
              <input
                value={draft.numberedImageUrl}
                onChange={(e) => setDraft({ ...draft, numberedImageUrl: e.target.value })}
                placeholder="https://..."
                dir="ltr"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs"
              />
            </div>
          </div>

          {/* Toggles */}
          <div className="flex flex-wrap gap-4 rounded-2xl bg-slate-50 p-3 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-2 font-bold text-slate-700">
              <input
                type="checkbox"
                checked={draft.pairVerified}
                onChange={(e) => setDraft({ ...draft, pairVerified: e.target.checked })}
              />
              تم التحقق البصري من تطابق الزوج (المحلولة ↔ المرقّمة)
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 font-bold text-slate-700">
              <input
                type="checkbox"
                checked={draft.quizEnabled}
                onChange={(e) => setDraft({ ...draft, quizEnabled: e.target.checked })}
              />
              تفعيل الاختبار لهذه الرسمة
            </label>
          </div>

          {/* Side-by-Side Preview */}
          {(draft.solvedImageUrl || draft.numberedImageUrl) && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 p-2 text-center">
                <p className="mb-1 flex items-center justify-center gap-1 text-[11px] font-bold text-slate-600">
                  <Eye className="h-3.5 w-3.5" /> المحلولة
                </p>
                {draft.solvedImageUrl ? (
                  <img src={draft.solvedImageUrl} alt="المحلولة" className="mx-auto max-h-48 rounded-lg object-contain" />
                ) : (
                  <p className="py-10 text-xs text-slate-400">لا يوجد رابط صورة</p>
                )}
              </div>
              <div className="rounded-2xl border border-slate-200 p-2 text-center">
                <p className="mb-1 flex items-center justify-center gap-1 text-[11px] font-bold text-slate-600">
                  <Eye className="h-3.5 w-3.5" /> المرقّمة
                </p>
                {draft.numberedImageUrl ? (
                  <img src={draft.numberedImageUrl} alt="المرقّمة" className="mx-auto max-h-48 rounded-lg object-contain" />
                ) : (
                  <p className="py-10 text-xs text-slate-400">لا يوجد رابط صورة</p>
                )}
              </div>
            </div>
          )}

          {/* Labels Editor */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-extrabold text-[#0F294A]">
                المسمّيات العلمية المرتّبة ({draft.labels.length})
              </h3>
              <button
                type="button"
                onClick={() => {
                  const nextNum =
                    draft.labels.length === 0 ? 1 : Math.max(...draft.labels.map((l) => l.partNumber)) + 1;
                  setDraft({
                    ...draft,
                    labels: [...draft.labels, { partNumber: nextNum, labelAr: '', acceptedAliases: [], hint: '' }],
                  });
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-50 px-2.5 py-1 text-[11px] font-bold text-sky-700 hover:bg-sky-100"
              >
                <Plus className="h-3.5 w-3.5" /> إضافة جزء
              </button>
            </div>
            {hasDuplicatePartNumbers && (
              <p className="rounded-xl bg-rose-50 px-3 py-2 text-[11px] font-bold text-rose-700">
                تحذير: يوجد تكرار في أرقام الأجزاء. لا يُنصح بتفعيل الاختبار قبل إزالة التكرار.
              </p>
            )}
            <div className="max-h-64 space-y-2 overflow-y-auto pl-1">
              {draft.labels.map((label, idx) => (
                <div key={idx} className="grid grid-cols-12 items-center gap-2 rounded-xl bg-slate-50 p-2">
                  <input
                    type="number"
                    min={1}
                    value={label.partNumber}
                    onChange={(e) => updateLabel(idx, { partNumber: Number(e.target.value) || 0 })}
                    className="col-span-2 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-center text-xs font-bold"
                  />
                  <input
                    value={label.labelAr}
                    onChange={(e) => updateLabel(idx, { labelAr: e.target.value })}
                    placeholder="المسمّى العلمي المعتمد"
                    className="col-span-5 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
                  />
                  <input
                    value={(label.acceptedAliases || []).join('، ')}
                    onChange={(e) =>
                      updateLabel(idx, {
                        acceptedAliases: e.target.value
                          .split(/[,،]/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="بدائل مقبولة (اختياري)"
                    className="col-span-4 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        labels: prev.labels.filter((_, i) => i !== idx),
                      }))
                    }
                    className="col-span-1 flex justify-center rounded-lg p-1.5 text-rose-600 hover:bg-rose-50"
                    title="حذف"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            {editingId && (
              <button
                type="button"
                onClick={() => {
                  setDiagrams((prev) => prev.filter((item) => item.id !== editingId));
                  setEditingId(null);
                  setDraft(makeEmptyDiagram());
                  onToast('تم حذف المسودة من القائمة المحلية.');
                }}
                className="rounded-xl border border-rose-200 px-4 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50"
              >
                حذف المسودة
              </button>
            )}
            <button
              type="button"
              onClick={handleSaveLocal}
              className="rounded-xl bg-[#167D83] px-5 py-2 text-xs font-bold text-white hover:bg-[#116469]"
            >
              حفظ في المسودة المحلية
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
