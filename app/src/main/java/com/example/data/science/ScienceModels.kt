package com.example.data.science

/**
 * Extensible academic hierarchy & data models for the «رسومات العلوم» (Science Diagrams) section.
 * Designed to start with Grade 9 Science (الصف التاسع ← العلوم) and scale effortlessly
 * to Baccalaureate Science and additional grades/subjects without schema rewrites.
 */
data class ScienceGrade(
    val id: String,
    val title: String,
    val sortOrder: Int = 0
)

data class ScienceSubject(
    val id: String,
    val gradeId: String,
    val title: String,
    val sortOrder: Int = 0
)

data class ScienceUnit(
    val id: String,
    val gradeId: String,
    val subjectId: String,
    val title: String,
    val sortOrder: Int = 0
)

data class ScienceLesson(
    val id: String,
    val gradeId: String,
    val subjectId: String,
    val unitId: String,
    val title: String,
    val sortOrder: Int = 0
)

data class ScienceDiagramLabel(
    val partNumber: Int,
    val labelAr: String,
    val acceptedAliases: List<String> = emptyList(),
    val hint: String = "",
    /** Optional normalized pin coordinates (0f..1f) relative to diagram width/height. */
    val x: Float? = null,
    val y: Float? = null
)

data class ScienceDiagram(
    val id: String,
    val gradeId: String = DEFAULT_GRADE_ID,
    val gradeTitle: String = DEFAULT_GRADE_TITLE,
    val subjectId: String = DEFAULT_SUBJECT_ID,
    val subjectTitle: String = DEFAULT_SUBJECT_TITLE,
    val unitId: String = "",
    val unitTitle: String = "",
    val unitOrder: Int = 0,
    val lessonId: String = "",
    val lessonTitle: String = "",
    val lessonOrder: Int = 0,
    val title: String = "",
    val description: String = "",
    val solvedImageUrl: String = "",
    val solvedAssetPath: String = "",
    val numberedImageUrl: String = "",
    val numberedAssetPath: String = "",
    val pairVerified: Boolean = false,
    val quizEnabled: Boolean = false,
    val published: Boolean = true,
    val sourcePageSolved: Int? = null,
    val sourcePageNumbered: Int? = null,
    val sortOrder: Int = 0,
    val labels: List<ScienceDiagramLabel> = emptyList(),
    val updatedAtMillis: Long = 0L
) {
    val hasSolvedImage: Boolean
        get() = solvedAssetPath.isNotBlank() || solvedImageUrl.isNotBlank()

    val hasNumberedImage: Boolean
        get() = numberedAssetPath.isNotBlank() || numberedImageUrl.isNotBlank()

    val orderedLabels: List<ScienceDiagramLabel>
        get() = labels.sortedBy { it.partNumber }

    /**
     * Strict quiz eligibility gate:
     * Only published, visually verified solved↔numbered pairs with quizEnabled=true,
     * a real numbered unlabeled image, and approved source labels may enter quizzes.
     */
    val isQuizEligible: Boolean
        get() = published &&
            pairVerified &&
            quizEnabled &&
            hasNumberedImage &&
            labels.isNotEmpty() &&
            labels.all { it.partNumber > 0 && it.labelAr.isNotBlank() }

    companion object {
        const val DEFAULT_GRADE_ID = "grade_9"
        const val DEFAULT_GRADE_TITLE = "الصف التاسع"
        const val DEFAULT_SUBJECT_ID = "science"
        const val DEFAULT_SUBJECT_TITLE = "العلوم"
    }
}

data class ScienceDiagramProgress(
    val diagramId: String,
    val studied: Boolean = false,
    val studiedCount: Int = 0,
    val bestScorePercent: Int = 0,
    val lastScorePercent: Int = 0,
    val quizAttemptsCount: Int = 0,
    val mastered: Boolean = false,
    val needsReview: Boolean = false,
    val isFavorite: Boolean = false,
    val lastStudiedAtMillis: Long = 0L,
    val lastQuizzedAtMillis: Long = 0L
)

enum class ScienceQuizMode(val labelAr: String) {
    SINGLE("اختبار رسمة"),
    RANDOM("اختبار عشوائي سريع")
}

enum class ScienceAnswerState {
    UNANSWERED,
    CORRECT,
    WRONG,
    REVEALED
}

data class ScienceQuizAnswer(
    val diagramId: String,
    val diagramTitle: String,
    val partNumber: Int,
    val approvedLabel: String,
    val studentInput: String = "",
    val state: ScienceAnswerState = ScienceAnswerState.UNANSWERED,
    val hintUsed: Boolean = false,
    val attempts: Int = 0
)

data class ScienceQuizSession(
    val mode: ScienceQuizMode,
    val requestedDiagramCount: Int,
    val diagrams: List<ScienceDiagram>,
    val currentDiagramIndex: Int = 0,
    val selectedPartNumber: Int = 0,
    val answers: Map<String, ScienceQuizAnswer> = emptyMap(),
    val startedAtMillis: Long = System.currentTimeMillis(),
    val finished: Boolean = false
) {
    val currentDiagram: ScienceDiagram?
        get() = diagrams.getOrNull(currentDiagramIndex)

    fun answerKey(diagramId: String, partNumber: Int): String = "${diagramId}__${partNumber}"

    fun answerFor(diagramId: String, partNumber: Int): ScienceQuizAnswer? =
        answers[answerKey(diagramId, partNumber)]
}

data class ScienceQuizSummary(
    val mode: ScienceQuizMode,
    val diagramCount: Int,
    val totalQuestions: Int,
    val correctCount: Int,
    val wrongCount: Int,
    val revealedCount: Int,
    val skippedCount: Int,
    val scorePercent: Int,
    val perDiagramScores: Map<String, Int> = emptyMap(),
    val timestampMillis: Long = System.currentTimeMillis()
)

data class ScienceQuizAttemptRecord(
    val id: Long = 0L,
    val mode: ScienceQuizMode,
    val diagramCount: Int,
    val totalQuestions: Int,
    val correctCount: Int,
    val wrongCount: Int,
    val skippedCount: Int,
    val scorePercent: Int,
    val timestampMillis: Long,
    val diagramTitlesSummary: String = "",
    val detailsJson: String = ""
)

data class ScienceCatalogBundle(
    val schemaVersion: Int = 1,
    val title: String = "رسومات العلوم",
    val sourceLabel: String = "",
    val updatedAtMillis: Long = 0L,
    val diagrams: List<ScienceDiagram> = emptyList()
)

enum class ScienceDiagramFilter(val labelAr: String) {
    ALL("الكل"),
    QUIZ_READY("جاهز للاختبار"),
    FAVORITES("المفضلة"),
    STUDIED("مدروسة"),
    MASTERED("متقنة"),
    NEEDS_REVIEW("تحتاج مراجعة"),
    OFFLINE("دون إنترنت")
}

data class ScienceDiagramsStats(
    val totalDiagrams: Int = 0,
    val quizReadyCount: Int = 0,
    val studiedCount: Int = 0,
    val masteredCount: Int = 0,
    val needsReviewCount: Int = 0,
    val favoritesCount: Int = 0,
    val offlineCount: Int = 0,
    val attemptsCount: Int = 0,
    val averageScorePercent: Int = 0
)

sealed interface ScienceLabelFeedback {
    data object Correct : ScienceLabelFeedback
    data class Wrong(val approvedLabel: String, val normalizedInput: String) : ScienceLabelFeedback
    data class Hint(val hintText: String) : ScienceLabelFeedback
    data class Revealed(val approvedLabel: String) : ScienceLabelFeedback
    data object EmptyInput : ScienceLabelFeedback
}
