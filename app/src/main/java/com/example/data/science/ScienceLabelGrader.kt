package com.example.data.science

/**
 * Pure Kotlin Arabic normalization and strict grading engine for Science Diagrams labeling quizzes.
 * Grades exclusively against approved source labels and their explicitly approved aliases.
 */
object ScienceLabelGrader {

    private val TASHKEEL_AND_TATWEEL = Regex("[\\u0610-\\u061A\\u064B-\\u065F\\u0670\\u0640\\u06D6-\\u06ED]")
    private val PUNCTUATION = Regex("[\\p{Punct}،؛؟«»ـ]")
    private val MULTI_SPACE = Regex("\\s+")

    /**
     * Normalizes Arabic text for forgiving yet scientifically accurate comparison:
     * - Trims & collapses repeated whitespace
     * - Removes diacritics (tashkeel) and tatweel
     * - Unifies alef forms (أ إ آ ٱ → ا), yaa/alef maqsura (ى → ي), taa marbuta (ة → ه), hamza carriers
     * - Removes punctuation marks
     */
    fun normalizeArabic(raw: String): String {
        if (raw.isBlank()) return ""
        return raw
            .replace(TASHKEEL_AND_TATWEEL, "")
            .replace(PUNCTUATION, " ")
            .replace('أ', 'ا')
            .replace('إ', 'ا')
            .replace('آ', 'ا')
            .replace('ٱ', 'ا')
            .replace('ى', 'ي')
            .replace('ة', 'ه')
            .replace('ؤ', 'و')
            .replace('ئ', 'ي')
            .replace(MULTI_SPACE, " ")
            .trim()
            .lowercase()
    }

    /**
     * Strips leading Arabic definite article «ال» from words of length >= 4
     * when comparing flexible phrasing (e.g. «النواة» ↔ «نواة»).
     */
    fun stripLeadingDefiniteArticle(normalized: String): String {
        if (normalized.isBlank()) return ""
        return normalized
            .split(' ')
            .filter { it.isNotBlank() }
            .joinToString(" ") { word ->
                if (word.startsWith("ال") && word.length >= 4) word.removePrefix("ال") else word
            }
    }

    /**
     * Checks whether [studentInput] matches [label]'s approved Arabic text or any explicit alias.
     */
    fun isCorrect(studentInput: String, label: ScienceDiagramLabel): Boolean {
        val normInput = normalizeArabic(studentInput)
        if (normInput.isBlank()) return false
        val strippedInput = stripLeadingDefiniteArticle(normInput)

        val candidates = buildList {
            add(label.labelAr)
            addAll(label.acceptedAliases)
        }
        return candidates.any { candidate ->
            val normCandidate = normalizeArabic(candidate)
            if (normCandidate.isBlank()) {
                false
            } else {
                normInput == normCandidate ||
                    (strippedInput.isNotBlank() && strippedInput == stripLeadingDefiniteArticle(normCandidate))
            }
        }
    }

    /**
     * Evaluates a student answer against an approved label and returns structured feedback.
     */
    fun evaluate(studentInput: String, label: ScienceDiagramLabel): ScienceLabelFeedback {
        val normalized = normalizeArabic(studentInput)
        if (normalized.isBlank()) return ScienceLabelFeedback.EmptyInput
        return if (isCorrect(studentInput, label)) {
            ScienceLabelFeedback.Correct
        } else {
            ScienceLabelFeedback.Wrong(
                approvedLabel = label.labelAr,
                normalizedInput = normalized
            )
        }
    }

    /**
     * Builds a safe hint strictly from the approved label (never inventing scientific content).
     * Prefers the admin-provided hint if present; otherwise gives first letter + word count clue.
     */
    fun buildHint(label: ScienceDiagramLabel): String {
        val customHint = label.hint.trim()
        if (customHint.isNotBlank()) return customHint

        val clean = label.labelAr.trim()
        if (clean.isEmpty()) return "لا يوجد تلميح متاح لهذا الجزء."
        val words = clean.split(MULTI_SPACE).filter { it.isNotBlank() }
        val firstWord = words.first()
        val firstChar = firstWord.first()
        return if (words.size == 1) {
            "تتكون الإجابة من كلمة واحدة تبدأ بحرف «$firstChar» (${clean.length} حروف)."
        } else {
            "تتكون الإجابة من ${words.size} كلمات وتبدأ بحرف «$firstChar»."
        }
    }
}
