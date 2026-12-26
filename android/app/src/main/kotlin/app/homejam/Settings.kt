package app.homejam

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.provider.Settings.Global
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import app.homejam.net.ApiJson
import app.homejam.net.Me
import java.security.SecureRandom
import kotlinx.serialization.encodeToString

/** What this app remembers besides music. It is private to the app and in no backup (`data_extraction_rules.xml`). */
class Settings(context: Context) {
    private val store: SharedPreferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val systemName = Global.getString(context.contentResolver, Global.DEVICE_NAME) ?: Build.MODEL

    /** `https://host`, the only place this app talks to. */
    @Volatile
    var server: String? = store.getString("server", null)
        set(value) {
            field = value
            store.edit { putString("server", value) }
        }

    @Volatile
    var token: String? = store.getString("token", null)
        private set

    /** Who is logged in, as the server said last. */
    var me: Me? = store.getString("me", null)?.let(::readMe)
        private set

    fun logIn(token: String, me: Me) {
        this.token = token
        this.me = me
        store.edit {
            putString("token", token)
            putString("me", ApiJson.encodeToString(me))
        }
    }

    fun update(me: Me) {
        this.me = me
        store.edit { putString("me", ApiJson.encodeToString(me)) }
    }

    fun logOut() {
        token = null
        me = null
        store.edit {
            remove("token")
            remove("me")
        }
    }

    private fun readMe(text: String): Me? = try {
        ApiJson.decodeFromString<Me>(text)
    } catch (_: IllegalArgumentException) {
        null
    }

    /** The switch of the user: this device uses no network and plays its downloads. Asked on many threads. */
    @Volatile
    var offlineMode: Boolean = store.getBoolean("offline_mode", false)
        set(value) {
            field = value
            store.edit { putBoolean("offline_mode", value) }
        }

    /** Downloads wait for a network without a data limit. */
    var wifiOnly: Boolean by mutableStateOf(store.getBoolean("wifi_only", true))
        private set

    fun changeWifiOnly(on: Boolean) {
        wifiOnly = on
        store.edit { putBoolean("wifi_only", on) }
    }

    /** Whom the downloads and the saved session belong to; other than [server] it stays until the next login. */
    var filesServer: String?
        get() = store.getString("files_server", null)
        set(value) = store.edit { putString("files_server", value) }

    /** Where the downloaded songs lie, the current place first (`offline/SongPlace.kt`); empty is the storage of the app. */
    var songPlaces: List<String>
        get() = store.getString("song_places", null)?.split('\n').orEmpty()
        set(value) = store.edit { putString("song_places", value.joinToString("\n").ifEmpty { null }) }

    /** Of the last process, which the server may still wait for. */
    var lastClientId: String?
        get() = store.getString("client_id", null)
        set(value) = store.edit { putString("client_id", value) }

    /** One per installation. */
    val deviceId: String = store.getString("device_id", null) ?: randomId().also { store.edit { putString("device_id", it) } }

    /** "Anna's Pixel", as set in the system settings, unless the user calls it something else here. */
    var deviceName by mutableStateOf(store.getString("device_name", null) ?: systemName)
        private set

    /** An empty name restores the one of the system. */
    fun rename(name: String) {
        val trimmed = name.trim().take(MAX_NAME)
        store.edit { putString("device_name", trimmed.ifEmpty { null }) }
        deviceName = trimmed.ifEmpty { systemName }
    }

    var volume: Float
        get() = store.getFloat("volume", 1f)
        set(value) = store.edit { putFloat("volume", value) }

    /** Of this device in a party, for example because of Bluetooth. */
    var partyOffsetMs: Long
        get() = store.getLong("party_offset_ms", 0)
        set(value) = store.edit { putLong("party_offset_ms", value) }

    /** The version the user is updating to; the new one says afterwards that it is there. */
    var updatingTo: Int
        get() = store.getInt("updating_to", 0)
        set(value) = store.edit { putInt("updating_to", value) }

    /** When the user was sent to the permission for updates. Some versions of Android end the app when it is given. */
    var updateAskedAt: Long
        get() = store.getLong("update_asked_at", 0)
        set(value) = store.edit { putLong("update_asked_at", value) }

    /** The version whose hint on the home page the user closed. */
    var updateHidden: Int by mutableIntStateOf(store.getInt("update_hidden", 0))
        private set

    fun hideUpdate(version: Int) {
        updateHidden = version
        store.edit { putInt("update_hidden", version) }
    }

    var recentSearches: List<String>
        get() = store.getString("searches", null)?.split('\n').orEmpty()
        set(value) = store.edit { putString("searches", value.joinToString("\n").ifEmpty { null }) }

    /** What the search asks besides the library: `ytmusic`, `youtube` or `soundcloud`. */
    var searchSource: String
        get() = store.getString("search_source", null) ?: "ytmusic"
        set(value) = store.edit { putString("search_source", value) }

    /** How a list is sorted here, for example of `playlist:7`. */
    fun sort(list: String): String? = store.getString("sort:$list", null)

    fun setSort(list: String, sort: String) = store.edit { putString("sort:$list", sort) }

    fun forgetLists() = store.edit {
        for (key in store.all.keys) if (key.startsWith("sort:")) remove(key)
        remove("searches")
    }

    companion object {
        const val MAX_NAME = 50

        fun randomId(): String = ByteArray(16).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }
    }
}
