package com.example.data.science

import kotlin.math.roundToInt
import kotlin.random.Random

/**
 * Result of building a Random Quick Quiz session from the approved diagram pool.
 */
data class RandomQuizBuildResult(
    val session: ScienceQuizSession?,
    val eligiblePoolCount: Int,
    val selectedCount: Int,
    val shortageNoticeAr: String? = null
)

/**
 * Generates duplicate-free Random Quick Quiz sessions (3, 5, or 10 diagrams)
 * strictly from verified, quiz-enabled diagrams with valid numbered images & labels.
 */
object ScienceRandomQuizBuilder {

    val ALLOWED_COUNTS = listOf(3, 5, 10)

    fun eligibleDiagrams(allDiagrams: List<ScienceDiagram>): List<ScienceDiagram> =
        allDiagrams
            .filter { it.isQuizEligible }
            .distinctBy { it.id }

    fun buildSingleQuizSession(diagram: ScienceDiagram): ScienceQuizSession? {
        if (!diagram.isQuizEligible) return null
        val firstPart = diagram.orderedLabels.firstOrNull()?.partNumber ?: return null
        return ScienceQuizSession(
            mode = ScienceQuizMode.SINGLE,
            requestedDiagramCount = 1,
            diagrams = listOf(diagram),
            currentDiagramIndex = 0,
            selectedPartNumber = firstPart,
            answers = emptyMap()
        )
    }

    fun buildRandomQuizSession(
        allDiagrams: List<ScienceDiagram>,
        requestedCount: Int,
        random: Random = Random.Default
    ): RandomQuizBuildResult {
        val safeRequested = requestedCount.coerceAtLeast(1)
        val pool = eligibleDiagrams(allDiagrams)
        if (pool.isEmpty()) {
            return RandomQuizBuildResult(
                session = null,
                eligiblePoolCount = 0,
                selectedCount = 0,
                shortageNoticeAr = "لا توجد رسومات موثّقة ومفعّلة للاختبار بعد. سيتم تفعيل الاختبار العشوائي فور اعتماد أزواج الرسومات."
            )
        }
        val selected = pool.shuffled(random).take(safeRequested)
        val firstDiagram = selected.first()
        val firstPart = firstDiagram.orderedLabels.firstOrNull()?.partNumber ?: 0
        val shortage = if (selected.size < safeRequested) {
            "المتاح حالياً للاختبار ${selected.size} رسمة موثّقة فقط من أصل $safeRequested مطلوبة."
        } else {
            null
        }
        return RandomQuizBuildResult(
            session = ScienceQuizSession(
                mode = ScienceQuizMode.RANDOM,
                requestedDiagramCount = safeRequested,
                diagrams = selected,
                currentDiagramIndex = 0,
                selectedPartNumber = firstPart,
                answers = emptyMap()
            ),
            eligiblePoolCount = pool.size,
            selectedCount = selected.size,
            shortageNoticeAr = shortage
        )
    }

    /**
     * Computes exact quiz scoring summary including correct, wrong, revealed, and skipped counts.
     * Note: Revealed parts are tracked separately and counted as non-correct (wrongCount excludes revealed
     * unless explicitly answered wrong before revealing — here we keep mutually exclusive buckets summing to totalQuestions).
     */
    fun computeSummary(
        session: ScienceQuizSession,
        nowMillis: Long = System.currentTimeMillis()
    ): ScienceQuizSummary {
        var total = 0
        var correct = 0
        var wrong = 0
        var revealed = 0
        var skipped = 0
        val perDiagramScores = linkedMapOf<String, Int>()

        session.diagrams.forEach { diagram ->
            val labels = diagram.orderedLabels
            var dCorrect = 0
            labels.forEach { label ->
                total += 1
                val answer = session.answerFor(diagram.id, label.partNumber)
                when (answer?.state) {
                    ScienceAnswerState.CORRECT -> {
                        correct += 1
                        dCorrect += 1
                    }
                    ScienceAnswerState.WRONG -> wrong += 1
                    ScienceAnswerState.REVEALED -> revealed += 1
                    ScienceAnswerState.UNANSWERED, null -> skipped += 1
                }
            }
            val dPct = if (labels.isEmpty()) 0 else ((dCorrect.toDouble() / labels.size) * 100.0).roundToInt()
            perDiagramScores[diagram.id] = dPct
        }

        val overallPct = if (total == 0) 0 else ((correct.toDouble() / total) * 100.0).roundToInt()
        return ScienceQuizSummary(
            mode = session.mode,
            diagramCount = session.diagrams.size,
            totalQuestions = total,
            correctCount = correct,
            wrongCount = wrong,
            revealedCount = revealed,
            skippedCount = skipped,
            scorePercent = overallPct,
            perDiagramScores = perDiagramScores,
            timestampMillis = nowMillis
        )
    }
}
