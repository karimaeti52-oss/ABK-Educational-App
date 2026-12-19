package com.example.data.science

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

data class ScienceQuizUiState(
    val session: ScienceQuizSession? = null,
    val currentInput: String = "",
    val lastFeedback: ScienceLabelFeedback? = null,
    val activeHint: String? = null,
    val summary: ScienceQuizSummary? = null,
    val noticeAr: String? = null
)

class ScienceDiagramsViewModel(
    private val repository: ScienceDiagramsRepository
) : ViewModel() {

    val diagrams: StateFlow<List<ScienceDiagram>> = repository.observeDiagrams()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val progressMap: StateFlow<Map<String, ScienceDiagramProgress>> = repository.observeProgressMap()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyMap())

    val quizHistory: StateFlow<List<ScienceQuizAttemptRecord>> = repository.observeQuizHistory()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _selectedGradeId = MutableStateFlow(ScienceDiagram.DEFAULT_GRADE_ID)
    val selectedGradeId: StateFlow<String> = _selectedGradeId.asStateFlow()

    private val _selectedSubjectId = MutableStateFlow(ScienceDiagram.DEFAULT_SUBJECT_ID)
    val selectedSubjectId: StateFlow<String> = _selectedSubjectId.asStateFlow()

    private var userSelectedGradeManually = false

    init {
        viewModelScope.launch {
            diagrams.collect { list ->
                if (!userSelectedGradeManually && list.isNotEmpty()) {
                    val currentHasItems = list.any { it.gradeId == _selectedGradeId.value }
                    if (!currentHasItems) {
                        val first = list.first()
                        _selectedGradeId.value = first.gradeId
                        _selectedSubjectId.value = first.subjectId
                    }
                }
            }
        }
    }

    private val _searchQuery = MutableStateFlow("")
    val searchQuery: StateFlow<String> = _searchQuery.asStateFlow()

    private val _activeFilter = MutableStateFlow(ScienceDiagramFilter.ALL)
    val activeFilter: StateFlow<ScienceDiagramFilter> = _activeFilter.asStateFlow()

    private val _downloadingIds = MutableStateFlow<Set<String>>(emptySet())
    val downloadingIds: StateFlow<Set<String>> = _downloadingIds.asStateFlow()

    private val _offlineRefreshTick = MutableStateFlow(0)
    val offlineRefreshTick: StateFlow<Int> = _offlineRefreshTick.asStateFlow()

    private val _statusMessage = MutableStateFlow<String?>(null)
    val statusMessage: StateFlow<String?> = _statusMessage.asStateFlow()

    private val _quizUiState = MutableStateFlow(ScienceQuizUiState())
    val quizUiState: StateFlow<ScienceQuizUiState> = _quizUiState.asStateFlow()

    val stats: StateFlow<ScienceDiagramsStats> = combine(
        diagrams,
        progressMap,
        quizHistory,
        _offlineRefreshTick
    ) { allDiagrams, prog, history, _ ->
        val avg = if (history.isEmpty()) 0 else {
            history.map { it.scorePercent }.average().roundToInt()
        }
        ScienceDiagramsStats(
            totalDiagrams = allDiagrams.size,
            quizReadyCount = allDiagrams.count { it.isQuizEligible },
            studiedCount = prog.values.count { it.studied },
            masteredCount = prog.values.count { it.mastered },
            needsReviewCount = prog.values.count { it.needsReview },
            favoritesCount = prog.values.count { it.isFavorite },
            offlineCount = allDiagrams.count { repository.isDiagramOffline(it) },
            attemptsCount = history.size,
            averageScorePercent = avg
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), ScienceDiagramsStats())

    fun selectGrade(gradeId: String) {
        userSelectedGradeManually = true
        _selectedGradeId.value = gradeId
        val matchingSubject = diagrams.value.firstOrNull { it.gradeId == gradeId }?.subjectId
        if (matchingSubject != null) {
            _selectedSubjectId.value = matchingSubject
        } else if (gradeId == ScienceDiagram.DEFAULT_GRADE_ID) {
            _selectedSubjectId.value = ScienceDiagram.DEFAULT_SUBJECT_ID
        }
    }

    fun selectSubject(subjectId: String) {
        userSelectedGradeManually = true
        _selectedSubjectId.value = subjectId
    }

    fun updateSearchQuery(query: String) {
        _searchQuery.value = query
    }

    fun setFilter(filter: ScienceDiagramFilter) {
        _activeFilter.value = filter
    }

    fun clearStatusMessage() {
        _statusMessage.value = null
    }

    fun isDiagramOffline(diagram: ScienceDiagram): Boolean = repository.isDiagramOffline(diagram)

    fun markStudied(diagramId: String) {
        viewModelScope.launch {
            repository.markDiagramStudied(diagramId)
        }
    }

    fun toggleFavorite(diagramId: String) {
        viewModelScope.launch {
            repository.toggleFavorite(diagramId)
        }
    }

    fun toggleNeedsReview(diagramId: String) {
        viewModelScope.launch {
            val current = progressMap.value[diagramId]?.needsReview ?: false
            repository.setNeedsReview(diagramId, !current)
        }
    }

    fun downloadDiagramOffline(
        diagram: ScienceDiagram,
        r2WorkerBaseUrl: String = "",
        authTokenProvider: (suspend () -> String?)? = null
    ) {
        if (_downloadingIds.value.contains(diagram.id)) return
        viewModelScope.launch {
            _downloadingIds.value = _downloadingIds.value + diagram.id
            val result = repository.downloadDiagramForOffline(diagram, r2WorkerBaseUrl, authTokenProvider)
            _downloadingIds.value = _downloadingIds.value - diagram.id
            _offlineRefreshTick.value += 1
            _statusMessage.value = if (result.isSuccess) {
                "تم حفظ «${diagram.title}» للاستخدام دون إنترنت."
            } else {
                result.exceptionOrNull()?.message ?: "تعذر تنزيل الرسمة حالياً."
            }
        }
    }

    fun removeDiagramOffline(diagram: ScienceDiagram) {
        viewModelScope.launch {
            repository.removeDiagramOfflineCache(diagram.id)
            _offlineRefreshTick.value += 1
            _statusMessage.value = "تم حذف النسخة المحفوظة محلياً من «${diagram.title}»."
        }
    }

    fun clearQuizHistory() {
        viewModelScope.launch {
            repository.clearQuizHistory()
            _statusMessage.value = "تم مسح سجل الاختبارات."
        }
    }

    fun startSingleQuiz(diagram: ScienceDiagram): Boolean {
        val session = ScienceRandomQuizBuilder.buildSingleQuizSession(diagram)
        if (session == null) {
            _statusMessage.value = "هذه الرسمة غير جاهزة للاختبار بعد (يلزم التحقق من زوج الصور وتفعيل الاختبار واعتماد البيانات)."
            return false
        }
        _quizUiState.value = ScienceQuizUiState(
            session = session,
            currentInput = "",
            lastFeedback = null,
            activeHint = null,
            summary = null,
            noticeAr = null
        )
        return true
    }

    fun startRandomQuiz(requestedCount: Int): Boolean {
        val result = ScienceRandomQuizBuilder.buildRandomQuizSession(diagrams.value, requestedCount)
        if (result.session == null) {
            _statusMessage.value = result.shortageNoticeAr
            return false
        }
        _quizUiState.value = ScienceQuizUiState(
            session = result.session,
            currentInput = "",
            lastFeedback = null,
            activeHint = null,
            summary = null,
            noticeAr = result.shortageNoticeAr
        )
        return true
    }

    fun updateQuizInput(text: String) {
        _quizUiState.value = _quizUiState.value.copy(currentInput = text)
    }

    fun selectQuizPart(partNumber: Int) {
        val session = _quizUiState.value.session ?: return
        val diagram = session.currentDiagram ?: return
        val existing = session.answerFor(diagram.id, partNumber)
        _quizUiState.value = _quizUiState.value.copy(
            session = session.copy(selectedPartNumber = partNumber),
            currentInput = existing?.studentInput.orEmpty(),
            lastFeedback = when (existing?.state) {
                ScienceAnswerState.CORRECT -> ScienceLabelFeedback.Correct
                ScienceAnswerState.WRONG -> ScienceLabelFeedback.Wrong(
                    approvedLabel = existing.approvedLabel,
                    normalizedInput = ScienceLabelGrader.normalizeArabic(existing.studentInput)
                )
                ScienceAnswerState.REVEALED -> ScienceLabelFeedback.Revealed(existing.approvedLabel)
                else -> null
            },
            activeHint = null
        )
    }

    fun checkCurrentAnswer() {
        val currentState = _quizUiState.value
        val session = currentState.session ?: return
        val diagram = session.currentDiagram ?: return
        val label = diagram.orderedLabels.firstOrNull { it.partNumber == session.selectedPartNumber } ?: return
        val feedback = ScienceLabelGrader.evaluate(currentState.currentInput, label)

        if (feedback is ScienceLabelFeedback.EmptyInput) {
            _quizUiState.value = currentState.copy(lastFeedback = feedback)
            return
        }

        val key = session.answerKey(diagram.id, label.partNumber)
        val prev = session.answers[key]
        val newAnswerState = if (feedback is ScienceLabelFeedback.Correct) {
            ScienceAnswerState.CORRECT
        } else {
            ScienceAnswerState.WRONG
        }
        val updatedAnswer = ScienceQuizAnswer(
            diagramId = diagram.id,
            diagramTitle = diagram.title,
            partNumber = label.partNumber,
            approvedLabel = label.labelAr,
            studentInput = currentState.currentInput.trim(),
            state = newAnswerState,
            hintUsed = prev?.hintUsed ?: false,
            attempts = (prev?.attempts ?: 0) + 1
        )
        _quizUiState.value = currentState.copy(
            session = session.copy(answers = session.answers + (key to updatedAnswer)),
            lastFeedback = feedback
        )
    }

    fun requestHint() {
        val currentState = _quizUiState.value
        val session = currentState.session ?: return
        val diagram = session.currentDiagram ?: return
        val label = diagram.orderedLabels.firstOrNull { it.partNumber == session.selectedPartNumber } ?: return
        val hintText = ScienceLabelGrader.buildHint(label)

        val key = session.answerKey(diagram.id, label.partNumber)
        val prev = session.answers[key]
        val updatedAnswer = (prev ?: ScienceQuizAnswer(
            diagramId = diagram.id,
            diagramTitle = diagram.title,
            partNumber = label.partNumber,
            approvedLabel = label.labelAr
        )).copy(hintUsed = true)

        _quizUiState.value = currentState.copy(
            session = session.copy(answers = session.answers + (key to updatedAnswer)),
            activeHint = hintText,
            lastFeedback = ScienceLabelFeedback.Hint(hintText)
        )
    }

    fun revealCurrentAnswer() {
        val currentState = _quizUiState.value
        val session = currentState.session ?: return
        val diagram = session.currentDiagram ?: return
        val label = diagram.orderedLabels.firstOrNull { it.partNumber == session.selectedPartNumber } ?: return

        val key = session.answerKey(diagram.id, label.partNumber)
        val prev = session.answers[key]
        val updatedAnswer = ScienceQuizAnswer(
            diagramId = diagram.id,
            diagramTitle = diagram.title,
            partNumber = label.partNumber,
            approvedLabel = label.labelAr,
            studentInput = prev?.studentInput.orEmpty(),
            state = ScienceAnswerState.REVEALED,
            hintUsed = prev?.hintUsed ?: false,
            attempts = prev?.attempts ?: 0
        )
        _quizUiState.value = currentState.copy(
            session = session.copy(answers = session.answers + (key to updatedAnswer)),
            lastFeedback = ScienceLabelFeedback.Revealed(label.labelAr)
        )
    }

    fun goToNextPartOrDiagram() {
        val session = _quizUiState.value.session ?: return
        val diagram = session.currentDiagram ?: return
        val parts = diagram.orderedLabels.map { it.partNumber }
        val idx = parts.indexOf(session.selectedPartNumber)
        if (idx >= 0 && idx < parts.lastIndex) {
            selectQuizPart(parts[idx + 1])
        } else if (session.currentDiagramIndex < session.diagrams.lastIndex) {
            goToQuizDiagram(session.currentDiagramIndex + 1)
        }
    }

    fun goToPreviousPartOrDiagram() {
        val session = _quizUiState.value.session ?: return
        val diagram = session.currentDiagram ?: return
        val parts = diagram.orderedLabels.map { it.partNumber }
        val idx = parts.indexOf(session.selectedPartNumber)
        if (idx > 0) {
            selectQuizPart(parts[idx - 1])
        } else if (session.currentDiagramIndex > 0) {
            val prevDiagram = session.diagrams[session.currentDiagramIndex - 1]
            val lastPart = prevDiagram.orderedLabels.lastOrNull()?.partNumber ?: 0
            val existing = session.answerFor(prevDiagram.id, lastPart)
            _quizUiState.value = _quizUiState.value.copy(
                session = session.copy(
                    currentDiagramIndex = session.currentDiagramIndex - 1,
                    selectedPartNumber = lastPart
                ),
                currentInput = existing?.studentInput.orEmpty(),
                lastFeedback = null,
                activeHint = null
            )
        }
    }

    fun goToQuizDiagram(index: Int) {
        val session = _quizUiState.value.session ?: return
        val target = session.diagrams.getOrNull(index) ?: return
        val firstPart = target.orderedLabels.firstOrNull()?.partNumber ?: 0
        val existing = session.answerFor(target.id, firstPart)
        _quizUiState.value = _quizUiState.value.copy(
            session = session.copy(
                currentDiagramIndex = index,
                selectedPartNumber = firstPart
            ),
            currentInput = existing?.studentInput.orEmpty(),
            lastFeedback = when (existing?.state) {
                ScienceAnswerState.CORRECT -> ScienceLabelFeedback.Correct
                ScienceAnswerState.WRONG -> ScienceLabelFeedback.Wrong(
                    approvedLabel = existing.approvedLabel,
                    normalizedInput = ScienceLabelGrader.normalizeArabic(existing.studentInput)
                )
                ScienceAnswerState.REVEALED -> ScienceLabelFeedback.Revealed(existing.approvedLabel)
                else -> null
            },
            activeHint = null
        )
    }

    fun finishQuiz() {
        val currentState = _quizUiState.value
        val session = currentState.session ?: return
        if (currentState.summary != null) return
        val summary = ScienceRandomQuizBuilder.computeSummary(session)
        val detailsJson = serializeQuizDetails(session)
        _quizUiState.value = currentState.copy(
            session = session.copy(finished = true),
            summary = summary
        )
        viewModelScope.launch {
            repository.recordQuizSummary(summary, session.diagrams, detailsJson)
        }
    }

    fun retryQuiz() {
        val session = _quizUiState.value.session ?: return
        val firstPart = session.diagrams.firstOrNull()?.orderedLabels?.firstOrNull()?.partNumber ?: 0
        _quizUiState.value = ScienceQuizUiState(
            session = session.copy(
                currentDiagramIndex = 0,
                selectedPartNumber = firstPart,
                answers = emptyMap(),
                startedAtMillis = System.currentTimeMillis(),
                finished = false
            ),
            currentInput = "",
            lastFeedback = null,
            activeHint = null,
            summary = null,
            noticeAr = null
        )
    }

    fun clearQuizSession() {
        _quizUiState.value = ScienceQuizUiState()
    }

    private fun serializeQuizDetails(session: ScienceQuizSession): String {
        val arr = JSONArray()
        session.answers.values.forEach { a ->
            arr.put(
                JSONObject().apply {
                    put("diagramId", a.diagramId)
                    put("diagramTitle", a.diagramTitle)
                    put("partNumber", a.partNumber)
                    put("approvedLabel", a.approvedLabel)
                    put("studentInput", a.studentInput)
                    put("state", a.state.name)
                    put("hintUsed", a.hintUsed)
                    put("attempts", a.attempts)
                }
            )
        }
        return arr.toString()
    }
}
