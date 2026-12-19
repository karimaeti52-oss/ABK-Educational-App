package com.example.ui.screens.science

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.Lightbulb
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.data.science.ScienceAnswerState
import com.example.data.science.ScienceLabelFeedback
import com.example.data.science.ScienceQuizSummary
import com.example.data.science.ScienceQuizUiState
import com.example.ui.theme.MidadGold
import com.example.ui.theme.MidadSuccess
import com.example.ui.theme.MidadWarning

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScienceDiagramQuizScreen(
    uiState: ScienceQuizUiState,
    onSelectPart: (Int) -> Unit,
    onInputChange: (String) -> Unit,
    onCheckAnswer: () -> Unit,
    onRequestHint: () -> Unit,
    onRevealAnswer: () -> Unit,
    onPrev: () -> Unit,
    onNext: () -> Unit,
    onFinishQuiz: () -> Unit,
    onRetryQuiz: () -> Unit,
    onBack: () -> Unit
) {
    var fullscreenOpen by remember { mutableStateOf(false) }
    val session = uiState.session
    val summary = uiState.summary

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            text = session?.mode?.labelAr ?: "اختبار التسميات",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        if (session != null && summary == null) {
                            Text(
                                text = "رسمة ${session.currentDiagramIndex + 1} من ${session.diagrams.size}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("quiz_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "رجوع")
                    }
                }
            )
        }
    ) { padding ->
        if (summary != null) {
            ScienceQuizSummaryView(
                summary = summary,
                onRetry = onRetryQuiz,
                onDone = onBack,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
            )
            return@Scaffold
        }

        val diagram = session?.currentDiagram
        if (session == null || diagram == null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .padding(24.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = "لا توجد جلسة اختبار نشطة حالياً.",
                    style = MaterialTheme.typography.bodyLarge,
                    textAlign = TextAlign.Center
                )
            }
            return@Scaffold
        }

        val orderedLabels = diagram.orderedLabels
        val selectedPart = session.selectedPartNumber
        val answeredCount = session.answers.values.count { it.state != ScienceAnswerState.UNANSWERED }
        val totalAllParts = session.diagrams.sumOf { it.labels.size }
        val liveCorrect = session.answers.values.count { it.state == ScienceAnswerState.CORRECT }
        val pinStates = remember(session.answers, diagram.id) {
            orderedLabels.mapNotNull { label ->
                when (session.answerFor(diagram.id, label.partNumber)?.state) {
                    ScienceAnswerState.CORRECT -> label.partNumber to true
                    ScienceAnswerState.WRONG, ScienceAnswerState.REVEALED -> label.partNumber to false
                    else -> null
                }
            }.toMap()
        }

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .testTag("science_quiz_screen"),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            if (!uiState.noticeAr.isNullOrBlank()) {
                item {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MidadWarning.copy(alpha = 0.14f),
                        border = BorderStroke(1.dp, MidadWarning.copy(alpha = 0.45f)),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = uiState.noticeAr,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.padding(12.dp)
                        )
                    }
                }
            }

            // Progress & Score Header
            item {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = diagram.title,
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Text(
                            text = "الصحيح: $liveCorrect / $totalAllParts",
                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                            color = MidadSuccess
                        )
                    }
                    LinearProgressIndicator(
                        progress = {
                            if (totalAllParts == 0) 0f else answeredCount.toFloat() / totalAllParts
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(7.dp)
                            .clip(RoundedCornerShape(4.dp)),
                        color = MaterialTheme.colorScheme.secondary
                    )
                }
            }

            // Numbered Unlabeled Diagram Canvas
            item {
                ZoomableDiagramCanvas(
                    diagramId = diagram.id,
                    kind = "numbered",
                    assetPath = diagram.numberedAssetPath,
                    remoteUrl = diagram.numberedImageUrl,
                    contentDescription = "الرسمة المرقّمة: ${diagram.title}",
                    overlayLabels = orderedLabels,
                    selectedPartNumber = selectedPart,
                    answeredStateByPart = pinStates,
                    onPartPinClick = onSelectPart,
                    onFullscreenClick = { fullscreenOpen = true },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(300.dp)
                )
            }

            // Status Legend + Selectable Part Number Pills (matching reference screenshot #1)
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    LegendDot("صحيح", MidadSuccess)
                    LegendDot("خطأ", MaterialTheme.colorScheme.error)
                    LegendDot("حل", MaterialTheme.colorScheme.tertiary)
                    LegendDot("فائت", MidadWarning)
                }
                Spacer(Modifier.height(8.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(orderedLabels, key = { it.partNumber }) { label ->
                        val ans = session.answerFor(diagram.id, label.partNumber)
                        val isSelected = selectedPart == label.partNumber
                        val bgColor = when {
                            ans?.state == ScienceAnswerState.CORRECT -> MidadSuccess
                            ans?.state == ScienceAnswerState.WRONG -> MaterialTheme.colorScheme.error
                            ans?.state == ScienceAnswerState.REVEALED -> MaterialTheme.colorScheme.tertiary
                            isSelected -> MaterialTheme.colorScheme.secondary
                            else -> MaterialTheme.colorScheme.surface
                        }
                        val fgColor = if (isSelected || (ans != null && ans.state != ScienceAnswerState.UNANSWERED)) {
                            Color.White
                        } else {
                            MaterialTheme.colorScheme.onSurface
                        }
                        Surface(
                            onClick = { onSelectPart(label.partNumber) },
                            shape = CircleShape,
                            color = bgColor,
                            border = BorderStroke(
                                if (isSelected) 2.5.dp else 1.dp,
                                if (isSelected) MidadGold else MaterialTheme.colorScheme.outline
                            ),
                            modifier = Modifier
                                .size(48.dp)
                                .testTag("quiz_part_chip_${label.partNumber}")
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text(
                                    text = label.partNumber.toString(),
                                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                                    color = fgColor
                                )
                            }
                        }
                    }
                }
            }

            // Question Prompt Header Card
            item {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.secondary.copy(alpha = 0.08f),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.secondary.copy(alpha = 0.25f)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.secondary,
                            modifier = Modifier.size(44.dp)
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text(
                                    text = selectedPart.toString(),
                                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                                    color = Color.White
                                )
                            }
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "ما اسم هذا الجزء؟",
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                                color = MaterialTheme.colorScheme.onSurface
                            )
                            Text(
                                text = "اكتب المسمّى العلمي المطابق للرقم $selectedPart كما ورد في الكتاب",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }

            // Answer Input + Inline Check Button
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedTextField(
                        value = uiState.currentInput,
                        onValueChange = onInputChange,
                        placeholder = { Text("اكتب التسمية العلمية…") },
                        singleLine = true,
                        shape = RoundedCornerShape(14.dp),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = { onCheckAnswer() }),
                        modifier = Modifier
                            .weight(1f)
                            .testTag("quiz_label_input")
                    )
                    Button(
                        onClick = onCheckAnswer,
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.secondary),
                        modifier = Modifier
                            .height(54.dp)
                            .testTag("quiz_check_button")
                    ) {
                        Text("تحقق", fontWeight = FontWeight.Bold)
                    }
                }
            }

            // Score pill + Hint + Reveal row
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MidadSuccess.copy(alpha = 0.14f),
                        border = BorderStroke(1.dp, MidadSuccess.copy(alpha = 0.4f)),
                        modifier = Modifier.height(48.dp)
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = MidadSuccess, modifier = Modifier.size(18.dp))
                            Text(
                                text = "$liveCorrect / $totalAllParts",
                                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
                                color = MidadSuccess
                            )
                        }
                    }
                    OutlinedButton(
                        onClick = onRequestHint,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("quiz_hint_button")
                    ) {
                        Icon(Icons.Filled.Lightbulb, contentDescription = null, tint = MidadGold, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("تلميح")
                    }
                    OutlinedButton(
                        onClick = onRevealAnswer,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .weight(1.1f)
                            .height(48.dp)
                            .testTag("quiz_reveal_button")
                    ) {
                        Icon(Icons.Filled.Visibility, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("كشف الحل")
                    }
                }
            }

            // Feedback Banner
            if (uiState.lastFeedback != null) {
                item {
                    QuizFeedbackCard(uiState.lastFeedback)
                }
            }

            // Navigation & Finish Controls
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedButton(
                        onClick = onPrev,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("quiz_prev_button")
                    ) {
                        Text("السؤال السابق")
                    }
                    Button(
                        onClick = onNext,
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.secondary),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .testTag("quiz_next_button")
                    ) {
                        Text("السؤال التالي")
                    }
                }
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = onFinishQuiz,
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("quiz_finish_button")
                ) {
                    Text("إنهاء الاختبار وحساب النتيجة", fontWeight = FontWeight.Bold)
                }
            }

            item { Spacer(Modifier.height(16.dp)) }
        }

        if (fullscreenOpen) {
            Dialog(
                onDismissRequest = { fullscreenOpen = false },
                properties = DialogProperties(usePlatformDefaultWidth = false)
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Color.Black.copy(alpha = 0.94f))
                ) {
                    ZoomableDiagramCanvas(
                        diagramId = diagram.id,
                        kind = "numbered",
                        assetPath = diagram.numberedAssetPath,
                        remoteUrl = diagram.numberedImageUrl,
                        contentDescription = diagram.title,
                        overlayLabels = orderedLabels,
                        selectedPartNumber = selectedPart,
                        answeredStateByPart = pinStates,
                        onPartPinClick = onSelectPart,
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(12.dp)
                    )
                    IconButton(
                        onClick = { fullscreenOpen = false },
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(12.dp)
                    ) {
                        Surface(shape = CircleShape, color = Color.Black.copy(alpha = 0.65f)) {
                            Icon(
                                Icons.Filled.Close,
                                contentDescription = "إغلاق ملء الشاشة",
                                tint = Color.White,
                                modifier = Modifier.padding(8.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun QuizFeedbackCard(feedback: ScienceLabelFeedback) {
    val (bg, fg, icon, title, body) = when (feedback) {
        ScienceLabelFeedback.Correct -> FeedbackStyle(
            MidadSuccess.copy(alpha = 0.14f),
            MidadSuccess,
            Icons.Filled.CheckCircle,
            "إجابة صحيحة!",
            "أحسنت، المسمّى يطابق الإجابة العلمية المعتمدة."
        )
        is ScienceLabelFeedback.Wrong -> FeedbackStyle(
            MaterialTheme.colorScheme.error.copy(alpha = 0.12f),
            MaterialTheme.colorScheme.error,
            Icons.Filled.Cancel,
            "إجابة غير مطابقة",
            "الإجابة المعتمدة: «${feedback.approvedLabel}»"
        )
        is ScienceLabelFeedback.Hint -> FeedbackStyle(
            MidadGold.copy(alpha = 0.18f),
            MaterialTheme.colorScheme.onSurface,
            Icons.Filled.Lightbulb,
            "تلميح",
            feedback.hintText
        )
        is ScienceLabelFeedback.Revealed -> FeedbackStyle(
            MidadWarning.copy(alpha = 0.16f),
            MidadWarning,
            Icons.Filled.Visibility,
            "تم كشف الحل",
            "المسمّى المعتمد: «${feedback.approvedLabel}»"
        )
        ScienceLabelFeedback.EmptyInput -> FeedbackStyle(
            MidadWarning.copy(alpha = 0.14f),
            MidadWarning,
            Icons.Filled.Lightbulb,
            "أدخل إجابتك أولاً",
            "اكتب الاسم العلمي في الحقل ثم اضغط «تحقق»."
        )
    }

    Surface(
        shape = RoundedCornerShape(14.dp),
        color = bg,
        border = BorderStroke(1.dp, fg.copy(alpha = 0.45f)),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("quiz_feedback_card")
    ) {
        Row(
            modifier = Modifier.padding(14.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(icon, contentDescription = null, tint = fg, modifier = Modifier.size(22.dp))
            Column {
                Text(title, style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold), color = fg)
                Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurface)
            }
        }
    }
}

private data class FeedbackStyle(
    val bg: Color,
    val fg: Color,
    val icon: androidx.compose.ui.graphics.vector.ImageVector,
    val title: String,
    val body: String
)

@Composable
private fun ScienceQuizSummaryView(
    summary: ScienceQuizSummary,
    onRetry: () -> Unit,
    onDone: () -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier
            .padding(20.dp)
            .testTag("science_quiz_summary"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically)
    ) {
        Surface(
            shape = CircleShape,
            color = MidadGold.copy(alpha = 0.2f),
            modifier = Modifier.size(78.dp)
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.EmojiEvents, contentDescription = null, tint = MidadGold, modifier = Modifier.size(44.dp))
            }
        }

        Text(
            text = "ملخص نتيجة الاختبار",
            style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold)
        )
        Text(
            text = "${summary.scorePercent}%",
            style = MaterialTheme.typography.displayMedium.copy(fontWeight = FontWeight.Bold),
            color = if (summary.scorePercent >= 85) MidadSuccess else if (summary.scorePercent >= 65) MidadWarning else MaterialTheme.colorScheme.error
        )
        Text(
            text = "تم حفظ النتيجة وتحديث تقدمك محلياً بنجاح.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center
        )

        Card(
            shape = RoundedCornerShape(18.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                SummaryRow("عدد الرسومات", summary.diagramCount.toString(), MaterialTheme.colorScheme.onSurface)
                SummaryRow("إجمالي الأجزاء", summary.totalQuestions.toString(), MaterialTheme.colorScheme.onSurface)
                SummaryRow("إجابات صحيحة", summary.correctCount.toString(), MidadSuccess)
                SummaryRow("إجابات خاطئة", summary.wrongCount.toString(), MaterialTheme.colorScheme.error)
                SummaryRow("كشف الحل", summary.revealedCount.toString(), MidadWarning)
                SummaryRow("تم تخطيها", summary.skippedCount.toString(), MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            OutlinedButton(
                onClick = onRetry,
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .weight(1f)
                    .height(50.dp)
                    .testTag("quiz_retry_button")
            ) {
                Icon(Icons.Filled.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("إعادة المحاولة")
            }
            Button(
                onClick = onDone,
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .weight(1f)
                    .height(50.dp)
                    .testTag("quiz_done_button")
            ) {
                Text("العودة للرسومات")
            }
        }
    }
}

@Composable
private fun LegendDot(label: String, color: Color) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)
    ) {
        Box(
            modifier = Modifier
                .size(10.dp)
                .clip(CircleShape)
                .background(color)
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun SummaryRow(label: String, value: String, valueColor: Color) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold), color = valueColor)
    }
}
