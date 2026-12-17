package com.example.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.firebase.extractReadableFirestoreMessage
import com.example.data.model.Announcement
import com.example.data.model.CatalogNode
import com.example.data.model.ContentBlock
import com.example.data.model.CustomSectionType
import com.example.data.model.FavoriteItem
import com.example.data.model.FavoriteType
import com.example.data.model.Lesson
import com.example.data.model.LessonExplanation
import com.example.data.model.LessonProgress
import com.example.data.model.PlatformConfig
import com.example.data.model.StudyMaterial
import com.example.data.model.Subject
import com.example.data.model.Teacher
import com.example.data.model.UiState
import com.example.data.model.UnitItem
import com.example.data.model.UserProfile
import com.example.data.repository.AbkContentRepository
import com.example.data.repository.StudentRepository
import com.example.util.NotificationHelper
import com.example.util.ReadAnnouncementsLocalStore
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class SearchResults(
    val subjects: List<Subject> = emptyList(),
    val lessons: List<Lesson> = emptyList(),
    val materials: List<StudyMaterial> = emptyList(),
    val teachers: List<Teacher> = emptyList(),
    val catalogNodes: List<CatalogNode> = emptyList()
) {
    val isEmpty: Boolean
        get() = subjects.isEmpty() &&
            lessons.isEmpty() &&
            materials.isEmpty() &&
            teachers.isEmpty() &&
            catalogNodes.isEmpty()
}

class MainViewModel(
    private val contentRepository: AbkContentRepository,
    private val studentRepository: StudentRepository,
    private val currentUserId: String,
    private val currentUserEmail: String?,
    private val isEmailVerified: Boolean,
    firebaseUser: FirebaseUser,
    private val readLocalStore: ReadAnnouncementsLocalStore? = null
) : ViewModel() {

    private companion object {
        const val TAG = "MainViewModel"
        const val STOP_TIMEOUT_MS = 5000L
    }

    private val _snackbarEvents = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val snackbarEvents = _snackbarEvents.asSharedFlow()

    private val _searchQuery = MutableStateFlow("")
    val searchQuery = _searchQuery.asStateFlow()

    private val _localCachedReadIds = MutableStateFlow<Set<String>>(emptySet())
    private val _optimisticReadIds = MutableStateFlow<Set<String>>(emptySet())

    init {
        viewModelScope.launch {
            studentRepository.ensureUserProfile(firebaseUser)
        }
        if (readLocalStore != null) {
            viewModelScope.launch {
                readLocalStore.observeReadIds(currentUserId).collect { cached ->
                    _localCachedReadIds.value = cached
                }
            }
        }
    }

    val userProfile: StateFlow<UserProfile?> = studentRepository.observeUserProfile(currentUserId)
        .catch { error ->
            unwrapFirestoreError(error, "فشل تحميل ملف الطالب")
            emit(null)
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), null)

    val isAdmin: StateFlow<Boolean> = studentRepository.observeIsAdmin(
        currentUserId,
        currentUserEmail,
        isEmailVerified
    )
        .catch { error ->
            if (error is CancellationException) throw error
            emit(false)
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), false)

    val platformConfig: StateFlow<PlatformConfig> = contentRepository.observePlatformConfig()
        .catch { error ->
            if (error is CancellationException) throw error
            emit(PlatformConfig())
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), PlatformConfig())

    val catalogNodesState: StateFlow<UiState<List<CatalogNode>>> =
        contentRepository.observePublishedCatalogNodes().asUiState("تعذر تحميل الأقسام الدراسية")

    val subjectsState: StateFlow<UiState<List<Subject>>> =
        contentRepository.observePublishedSubjects().asUiState("تعذر تحميل المواد الدراسية")

    val unitsState: StateFlow<UiState<List<UnitItem>>> =
        contentRepository.observePublishedUnits().asUiState("تعذر تحميل الوحدات")

    val teachersState: StateFlow<UiState<List<Teacher>>> =
        contentRepository.observePublishedTeachers().asUiState("تعذر تحميل الأساتذة")

    val lessonsState: StateFlow<UiState<List<Lesson>>> =
        contentRepository.observePublishedLessons().asUiState("تعذر تحميل الدروس")

    val explanationsState: StateFlow<UiState<List<LessonExplanation>>> =
        contentRepository.observePublishedLessonExplanations().asUiState("تعذر تحميل شروحات الأساتذة")

    val contentBlocksState: StateFlow<UiState<List<ContentBlock>>> =
        contentRepository.observePublishedContentBlocks().asUiState("تعذر تحميل محتوى الدرس")

    val customSectionTypesState: StateFlow<UiState<List<CustomSectionType>>> =
        contentRepository.observePublishedCustomSectionTypes().asUiState("تعذر تحميل الأقسام المخصصة")

    val materialsState: StateFlow<UiState<List<StudyMaterial>>> =
        contentRepository.observePublishedMaterials().asUiState("تعذر تحميل المكتبة")

    val announcementsState: StateFlow<UiState<List<Announcement>>> =
        contentRepository.observePublishedAnnouncements().asUiState("تعذر تحميل الإعلانات")

    val favoritesState: StateFlow<UiState<List<FavoriteItem>>> =
        studentRepository.observeFavorites(currentUserId).asUiState("تعذر تحميل المفضلة")

    val progressState: StateFlow<UiState<List<LessonProgress>>> =
        studentRepository.observeProgress(currentUserId).asUiState("تعذر تحميل تقدم المشاهدة")

    private val remoteReadIdsFlow = studentRepository.observeReadAnnouncementIds(currentUserId)
        .onEach { remote ->
            if (remote.isNotEmpty()) {
                readLocalStore?.syncRemoteReadIds(currentUserId, remote)
            }
        }
        .catch { error ->
            if (error is CancellationException) throw error
            emit(_localCachedReadIds.value)
        }

    val readAnnouncementIds: StateFlow<Set<String>> = combine(
        remoteReadIdsFlow,
        _localCachedReadIds,
        _optimisticReadIds
    ) { remote, local, optimistic ->
        remote + local + optimistic
    }.stateIn(viewModelScope, SharingStarted.Eagerly, emptySet())

    val unreadAnnouncementsCount: StateFlow<Int> = combine(
        announcementsState,
        readAnnouncementIds
    ) { state, readIds ->
        val items = (state as? UiState.Success)?.data ?: emptyList()
        items.count { it.id !in readIds }
    }.stateIn(viewModelScope, SharingStarted.Eagerly, 0)

    private val coreSearchInputs = combine(
        _searchQuery,
        subjectsState,
        lessonsState,
        materialsState
    ) { q, subj, lesson, mat ->
        listOf(q, subj, lesson, mat)
    }

    val searchResults: StateFlow<SearchResults> = combine(
        coreSearchInputs,
        teachersState,
        catalogNodesState
    ) { core, teacherState, nodesState ->
        val q = (core[0] as String).trim()
        if (q.isEmpty()) {
            SearchResults()
        } else {
            @Suppress("UNCHECKED_CAST")
            val subjState = core[1] as UiState<List<Subject>>
            @Suppress("UNCHECKED_CAST")
            val lessonState = core[2] as UiState<List<Lesson>>
            @Suppress("UNCHECKED_CAST")
            val matState = core[3] as UiState<List<StudyMaterial>>

            val subjects = (subjState as? UiState.Success)?.data.orEmpty()
                .filter {
                    it.title.contains(q, ignoreCase = true) ||
                        it.description.contains(q, ignoreCase = true) ||
                        (it.nodePathLabel?.contains(q, ignoreCase = true) == true)
                }
            val lessons = (lessonState as? UiState.Success)?.data.orEmpty()
                .filter {
                    it.title.contains(q, ignoreCase = true) ||
                        it.description.contains(q, ignoreCase = true) ||
                        it.subjectName.contains(q, ignoreCase = true) ||
                        it.unitTitle.contains(q, ignoreCase = true) ||
                        (it.teacherName?.contains(q, ignoreCase = true) == true)
                }
            val materials = (matState as? UiState.Success)?.data.orEmpty()
                .filter {
                    it.title.contains(q, ignoreCase = true) ||
                        it.description.contains(q, ignoreCase = true) ||
                        it.subjectName.contains(q, ignoreCase = true) ||
                        it.parsedType().labelAr.contains(q, ignoreCase = true)
                }
            val teachers = (teacherState as? UiState.Success)?.data.orEmpty()
                .filter {
                    it.name.contains(q, ignoreCase = true) ||
                        (it.headline?.contains(q, ignoreCase = true) == true)
                }
            val nodes = (nodesState as? UiState.Success)?.data.orEmpty()
                .filter {
                    it.title.contains(q, ignoreCase = true) ||
                        it.typeLabel.contains(q, ignoreCase = true) ||
                        (it.subtitle?.contains(q, ignoreCase = true) == true)
                }
            SearchResults(subjects, lessons, materials, teachers, nodes)
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), SearchResults())

    fun updateSearchQuery(query: String) {
        _searchQuery.value = query
    }

    fun toggleFavorite(
        itemId: String,
        itemType: FavoriteType,
        title: String,
        subtitle: String,
        subjectName: String,
        imageUrl: String?
    ) {
        viewModelScope.launch {
            val result = studentRepository.toggleFavorite(
                userId = currentUserId,
                itemId = itemId,
                itemType = itemType,
                title = title,
                subtitle = subtitle,
                subjectName = subjectName,
                imageUrl = imageUrl
            )
            result.onSuccess { added ->
                _snackbarEvents.tryEmit(if (added) "تمت الإضافة إلى المفضلة" else "تمت الإزالة من المفضلة")
            }.onFailure { err ->
                _snackbarEvents.tryEmit(err.extractReadableFirestoreMessage("تعذر تحديث المفضلة"))
            }
        }
    }

    fun saveLessonProgress(
        lesson: Lesson,
        positionMs: Long,
        durationMs: Long,
        completed: Boolean
    ) {
        viewModelScope.launch {
            studentRepository.saveLessonProgress(
                userId = currentUserId,
                lesson = lesson,
                positionMs = positionMs,
                durationMs = durationMs,
                completed = completed
            )
        }
    }

    fun markAnnouncementRead(announcementId: String) {
        val cleanId = announcementId.trim()
        if (cleanId.isEmpty()) return
        _optimisticReadIds.value = _optimisticReadIds.value + cleanId
        viewModelScope.launch {
            readLocalStore?.markRead(currentUserId, listOf(cleanId))
            val result = studentRepository.markAnnouncementRead(currentUserId, cleanId)
            result.onFailure { err ->
                Log.w(TAG, "Failed to persist markAnnouncementRead($cleanId)", err)
            }
        }
    }

    fun markAllAnnouncementsRead() {
        val announcements = (announcementsState.value as? UiState.Success)?.data.orEmpty()
        val readIds = readAnnouncementIds.value
        val unreadIds = announcements.map { it.id }.filter { it.isNotBlank() && it !in readIds }.distinct()
        if (unreadIds.isEmpty()) {
            _snackbarEvents.tryEmit("جميع الإشعارات مقروءة بالفعل")
            return
        }
        viewModelScope.launch {
            _optimisticReadIds.value = _optimisticReadIds.value + unreadIds
            val result = studentRepository.markAllAnnouncementsRead(currentUserId, unreadIds)
            result.onSuccess {
                readLocalStore?.markRead(currentUserId, unreadIds)
                _snackbarEvents.tryEmit("تم تحديد جميع الإشعارات كمقروءة")
            }.onFailure { err ->
                _optimisticReadIds.value = _optimisticReadIds.value - unreadIds.toSet()
                _snackbarEvents.tryEmit(err.extractReadableFirestoreMessage("تعذر حفظ حالة قراءة الإشعارات"))
            }
        }
    }

    fun registerFcmToken(token: String, appVersion: String) {
        val cleanToken = token.trim()
        if (cleanToken.length < 10) return
        viewModelScope.launch {
            studentRepository.saveFcmToken(
                userId = currentUserId,
                token = cleanToken,
                appVersion = appVersion,
                topics = listOf(NotificationHelper.TOPIC_STUDENTS_ALL)
            )
        }
    }

    fun showMessage(message: String) {
        _snackbarEvents.tryEmit(message)
    }

    private fun <T> Flow<List<T>>.asUiState(errorFallback: String): StateFlow<UiState<List<T>>> {
        return map<List<T>, UiState<List<T>>> { UiState.Success(it) }
            .catch { error ->
                val msg = unwrapFirestoreError(error, errorFallback)
                emit(UiState.Error(msg))
            }
            .stateIn(
                scope = viewModelScope,
                started = SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS),
                initialValue = UiState.Loading
            )
    }

    private fun unwrapFirestoreError(error: Throwable, fallback: String): String {
        val firestoreError = generateSequence(error) { it.cause }
            .filterIsInstance<FirebaseFirestoreException>()
            .firstOrNull()
        if (firestoreError == null && error is CancellationException) throw error
        val rootError = firestoreError ?: error
        Log.w(TAG, "Stream error", rootError)
        return rootError.extractReadableFirestoreMessage(fallback)
    }
}
