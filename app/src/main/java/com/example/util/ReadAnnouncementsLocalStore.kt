package com.example.util

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.notificationsPrefsDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "midad_notifications_prefs"
)

/**
 * Local DataStore cache for read announcement IDs and shown system notification IDs,
 * scoped per Firebase userId. Prevents unread badge/count flicker across cold restarts
 * and suppresses duplicate system notifications between FCM background delivery and
 * Firestore foreground listeners.
 */
class ReadAnnouncementsLocalStore(context: Context) {
    private val appContext = context.applicationContext

    private fun readIdsKey(userId: String) = stringSetPreferencesKey("read_ids_$userId")
    private fun shownNotifIdsKey(userId: String) = stringSetPreferencesKey("shown_notif_ids_$userId")
    private fun notifPromptedKey() = booleanPreferencesKey("notif_permission_prompted")

    fun observeReadIds(userId: String): Flow<Set<String>> {
        if (userId.isBlank()) {
            return kotlinx.coroutines.flow.flowOf(emptySet())
        }
        return appContext.notificationsPrefsDataStore.data
            .catch { emit(emptyPreferences()) }
            .map { prefs -> prefs[readIdsKey(userId)].orEmpty() }
    }

    suspend fun getReadIdsSnapshot(userId: String): Set<String> {
        if (userId.isBlank()) return emptySet()
        return runCatching {
            appContext.notificationsPrefsDataStore.data.first()[readIdsKey(userId)].orEmpty()
        }.getOrDefault(emptySet())
    }

    suspend fun markRead(userId: String, announcementIds: Collection<String>) {
        val clean = announcementIds.filter { it.isNotBlank() }
        if (userId.isBlank() || clean.isEmpty()) return
        appContext.notificationsPrefsDataStore.edit { prefs ->
            val key = readIdsKey(userId)
            val current = prefs[key].orEmpty()
            prefs[key] = (current + clean).take(500).toSet()
        }
    }

    suspend fun syncRemoteReadIds(userId: String, remoteIds: Set<String>) {
        if (userId.isBlank() || remoteIds.isEmpty()) return
        appContext.notificationsPrefsDataStore.edit { prefs ->
            val key = readIdsKey(userId)
            val current = prefs[key].orEmpty()
            if (!current.containsAll(remoteIds)) {
                prefs[key] = (current + remoteIds).take(500).toSet()
            }
        }
    }

    suspend fun wasNotificationShown(userId: String, announcementId: String): Boolean {
        if (announcementId.isBlank()) return false
        val scopedKey = if (userId.isBlank()) "anon" else userId
        val shown = runCatching {
            appContext.notificationsPrefsDataStore.data.first()[shownNotifIdsKey(scopedKey)].orEmpty()
        }.getOrDefault(emptySet())
        return announcementId in shown
    }

    suspend fun markNotificationShown(userId: String, announcementId: String) {
        if (announcementId.isBlank()) return
        val scopedKey = if (userId.isBlank()) "anon" else userId
        appContext.notificationsPrefsDataStore.edit { prefs ->
            val key = shownNotifIdsKey(scopedKey)
            val current = prefs[key].orEmpty().toList()
            val updated = (current.filter { it != announcementId } + announcementId).takeLast(300).toSet()
            prefs[key] = updated
        }
    }

    suspend fun wasPermissionPrompted(): Boolean {
        return runCatching {
            appContext.notificationsPrefsDataStore.data.first()[notifPromptedKey()] == true
        }.getOrDefault(false)
    }

    suspend fun setPermissionPrompted() {
        appContext.notificationsPrefsDataStore.edit { prefs ->
            prefs[notifPromptedKey()] = true
        }
    }
}
