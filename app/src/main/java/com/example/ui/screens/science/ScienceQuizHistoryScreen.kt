package com.example.ui.screens.science

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.data.science.ScienceDiagram
import com.example.data.science.ScienceDiagramProgress
import com.example.data.science.ScienceDiagramsStats
import com.example.data.science.ScienceQuizAttemptRecord
import com.example.ui.theme.MidadSuccess
import com.example.ui.theme.MidadWarning
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScienceQuizHistoryScreen(
    stats: ScienceDiagramsStats,
    history: List<ScienceQuizAttemptRecord>,
    diagrams: List<ScienceDiagram>,
    progressMap: Map<String, ScienceDiagramProgress>,
    onOpenStudy: (ScienceDiagram) -> Unit,
    onClearHistory: () -> Unit,
    onBack: () -> Unit
) {
    val dateFormat = remember { SimpleDateFormat("yyyy/MM/dd – HH:mm", Locale.getDefault()) }
    val needsReviewDiagrams = remember(diagrams, progressMap) {
        diagrams.filter { progressMap[it.id]?.needsReview == true }
    }
    val masteredDiagrams = remember(diagrams, progressMap) {
        diagrams.filter { progressMap[it.id]?.mastered == true }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("سجل الاختبارات والتقدم", fontWeight = FontWeight.Bold) },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("history_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "رجوع")
                    }
                },
                actions = {
                    if (history.isNotEmpty()) {
                        IconButton(
                            onClick = onClearHistory,
                            modifier = Modifier.testTag("history_clear_button")
                        ) {
                            Icon(Icons.Filled.DeleteSweep, contentDescription = "مسح السجل")
                        }
                    }
                }
            )
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .testTag("science_history_screen"),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        horizontalArrangement = Arrangement.SpaceAround
                    ) {
                        HistoryStat("الاختبارات", stats.attemptsCount.toString())
                        HistoryStat("المعدل", "${stats.averageScorePercent}%")
                        HistoryStat("متقنة", stats.masteredCount.toString())
                        HistoryStat("مراجعة", stats.needsReviewCount.toString())
                    }
                }
            }

            if (needsReviewDiagrams.isNotEmpty()) {
                item {
                    Text(
                        text = "رسومات تحتاج مراجعة (${needsReviewDiagrams.size})",
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                        color = MidadWarning
                    )
                }
                items(needsReviewDiagrams, key = { "rev_${it.id}" }) { d ->
                    Surface(
                        onClick = { onOpenStudy(d) },
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MidadWarning.copy(alpha = 0.4f)),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier.padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(d.title, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(
                                text = "آخر نتيجة: ${progressMap[d.id]?.lastScorePercent ?: 0}%",
                                style = MaterialTheme.typography.labelMedium,
                                color = MidadWarning
                            )
                        }
                    }
                }
            }

            if (masteredDiagrams.isNotEmpty()) {
                item {
                    Text(
                        text = "رسومات متقنة (${masteredDiagrams.size})",
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                        color = MidadSuccess
                    )
                }
                items(masteredDiagrams, key = { "mast_${it.id}" }) { d ->
                    Surface(
                        onClick = { onOpenStudy(d) },
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MidadSuccess.copy(alpha = 0.4f)),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier.padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(d.title, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(
                                text = "أفضل نتيجة: ${progressMap[d.id]?.bestScorePercent ?: 0}%",
                                style = MaterialTheme.typography.labelMedium,
                                color = MidadSuccess
                            )
                        }
                    }
                }
            }

            item {
                Text(
                    text = "سجل المحاولات السابقة (${history.size})",
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold)
                )
            }

            if (history.isEmpty()) {
                item {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = "لا توجد محاولات اختبار مسجّلة بعد.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(18.dp)
                        )
                    }
                }
            } else {
                items(history, key = { it.id }) { item ->
                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = item.mode.labelAr,
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold)
                                )
                                Text(
                                    text = "${item.scorePercent}%",
                                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                                    color = if (item.scorePercent >= 85) MidadSuccess else if (item.scorePercent >= 65) MidadWarning else MaterialTheme.colorScheme.error
                                )
                            }
                            if (item.diagramTitlesSummary.isNotBlank()) {
                                Text(
                                    text = item.diagramTitlesSummary,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            Text(
                                text = "صحيح: ${item.correctCount} • خطأ: ${item.wrongCount} • متخطى: ${item.skippedCount} • ${dateFormat.format(Date(item.timestampMillis))}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }

            item { Spacer(Modifier.height(16.dp)) }
        }
    }
}

@Composable
private fun HistoryStat(label: String, value: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            text = value,
            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
            color = MaterialTheme.colorScheme.primary
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
