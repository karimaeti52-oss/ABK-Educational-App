package com.example.data.science

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import kotlinx.coroutines.flow.Flow

@Entity(tableName = "science_diagram_progress")
data class ScienceDiagramProgressEntity(
    @PrimaryKey val diagramId: String,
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

@Entity(tableName = "science_quiz_attempts")
data class ScienceQuizAttemptEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val mode: String,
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

@Entity(tableName = "science_diagram_cache")
data class ScienceDiagramCacheEntity(
    @PrimaryKey val diagramId: String,
    val payloadJson: String,
    val solvedLocalPath: String = "",
    val numberedLocalPath: String = "",
    val updatedAtMillis: Long = 0L
)

@Dao
interface ScienceDiagramsDao {
    @Query("SELECT * FROM science_diagram_progress")
    fun observeAllProgress(): Flow<List<ScienceDiagramProgressEntity>>

    @Query("SELECT * FROM science_diagram_progress WHERE diagramId = :diagramId LIMIT 1")
    suspend fun getProgress(diagramId: String): ScienceDiagramProgressEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertProgress(entity: ScienceDiagramProgressEntity)

    @Query("SELECT * FROM science_quiz_attempts ORDER BY timestampMillis DESC LIMIT 100")
    fun observeQuizAttempts(): Flow<List<ScienceQuizAttemptEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertQuizAttempt(attempt: ScienceQuizAttemptEntity): Long

    @Query("DELETE FROM science_quiz_attempts")
    suspend fun clearQuizHistory()

    @Query("SELECT * FROM science_diagram_cache ORDER BY updatedAtMillis DESC")
    fun observeCachedDiagrams(): Flow<List<ScienceDiagramCacheEntity>>

    @Query("SELECT * FROM science_diagram_cache WHERE diagramId = :diagramId LIMIT 1")
    suspend fun getCachedDiagram(diagramId: String): ScienceDiagramCacheEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertCachedDiagrams(entities: List<ScienceDiagramCacheEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertCachedDiagram(entity: ScienceDiagramCacheEntity)

    @Query("DELETE FROM science_diagram_cache WHERE diagramId = :diagramId")
    suspend fun deleteCachedDiagram(diagramId: String)
}

@Database(
    entities = [
        ScienceDiagramProgressEntity::class,
        ScienceQuizAttemptEntity::class,
        ScienceDiagramCacheEntity::class
    ],
    version = 1,
    exportSchema = false
)
abstract class ScienceDiagramsDatabase : RoomDatabase() {
    abstract fun scienceDiagramsDao(): ScienceDiagramsDao

    companion object {
        @Volatile
        private var INSTANCE: ScienceDiagramsDatabase? = null

        fun getInstance(context: Context): ScienceDiagramsDatabase {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: Room.databaseBuilder(
                    context.applicationContext,
                    ScienceDiagramsDatabase::class.java,
                    "midad_science_diagrams.db"
                ).build().also { INSTANCE = it }
            }
        }
    }
}

fun ScienceDiagramProgressEntity.toDomain(): ScienceDiagramProgress = ScienceDiagramProgress(
    diagramId = diagramId,
    studied = studied,
    studiedCount = studiedCount,
    bestScorePercent = bestScorePercent,
    lastScorePercent = lastScorePercent,
    quizAttemptsCount = quizAttemptsCount,
    mastered = mastered,
    needsReview = needsReview,
    isFavorite = isFavorite,
    lastStudiedAtMillis = lastStudiedAtMillis,
    lastQuizzedAtMillis = lastQuizzedAtMillis
)

fun ScienceDiagramProgress.toEntity(): ScienceDiagramProgressEntity = ScienceDiagramProgressEntity(
    diagramId = diagramId,
    studied = studied,
    studiedCount = studiedCount,
    bestScorePercent = bestScorePercent,
    lastScorePercent = lastScorePercent,
    quizAttemptsCount = quizAttemptsCount,
    mastered = mastered,
    needsReview = needsReview,
    isFavorite = isFavorite,
    lastStudiedAtMillis = lastStudiedAtMillis,
    lastQuizzedAtMillis = lastQuizzedAtMillis
)

fun ScienceQuizAttemptEntity.toDomain(): ScienceQuizAttemptRecord = ScienceQuizAttemptRecord(
    id = id,
    mode = runCatching { ScienceQuizMode.valueOf(mode) }.getOrDefault(ScienceQuizMode.SINGLE),
    diagramCount = diagramCount,
    totalQuestions = totalQuestions,
    correctCount = correctCount,
    wrongCount = wrongCount,
    skippedCount = skippedCount,
    scorePercent = scorePercent,
    timestampMillis = timestampMillis,
    diagramTitlesSummary = diagramTitlesSummary,
    detailsJson = detailsJson
)
