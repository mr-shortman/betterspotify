package app.homejam

import android.content.Context
import app.homejam.net.ApiException
import app.homejam.net.OfflineModeException

/** What the user reads about an error. */
fun Context.errorText(error: Throwable): String = getString(
    when (error) {
        is OfflineModeException -> R.string.error_offline_mode
        is ApiException -> errorId(error.code)
        else -> R.string.error_offline
    },
)

fun Context.errorText(code: String): String = getString(errorId(code))

/** The codes of `frontend/src/i18n/errors.ts` that the app can run into. */
private fun errorId(code: String): Int = when (code) {
    "invalid_server" -> R.string.setup_invalid
    "no_server" -> R.string.setup_unreachable
    "bad_request" -> R.string.error_bad_request
    "validation_error" -> R.string.error_validation_error
    "not_authenticated" -> R.string.error_not_authenticated
    "invalid_credentials" -> R.string.error_invalid_credentials
    "forbidden" -> R.string.error_forbidden
    "not_found" -> R.string.error_not_found
    "rate_limited" -> R.string.error_rate_limited
    "track_not_found" -> R.string.error_track_not_found
    "artist_not_found" -> R.string.error_artist_not_found
    "album_not_found" -> R.string.error_album_not_found
    "playlist_not_found" -> R.string.error_playlist_not_found
    "job_not_found" -> R.string.error_job_not_found
    "invalid_url" -> R.string.error_invalid_url
    "unsupported_url" -> R.string.error_unsupported_url
    "nothing_to_retry" -> R.string.error_nothing_to_retry
    "nothing_to_cancel" -> R.string.error_nothing_to_cancel
    "job_active" -> R.string.error_job_active
    "track_not_ready" -> R.string.error_track_not_ready
    "track_busy" -> R.string.error_track_busy
    "track_used_by_others" -> R.string.error_track_used_by_others
    "order_mismatch" -> R.string.error_order_mismatch
    "cannot_follow" -> R.string.error_cannot_follow
    "video_private" -> R.string.error_video_private
    "age_restricted" -> R.string.error_age_restricted
    "geo_blocked" -> R.string.error_geo_blocked
    "video_unavailable" -> R.string.error_video_unavailable
    "members_only" -> R.string.error_members_only
    "drm_protected" -> R.string.error_drm_protected
    "live_stream" -> R.string.error_live_stream
    "bot_detected" -> R.string.error_bot_detected
    "youtube_rate_limited" -> R.string.error_youtube_rate_limited
    "network_error" -> R.string.error_network_error
    "processing_failed" -> R.string.error_processing_failed
    "cancelled" -> R.string.error_cancelled
    "spotify_playlist_not_found" -> R.string.error_spotify_playlist_not_found
    "spotify_unavailable" -> R.string.error_spotify_unavailable
    "empty_playlist" -> R.string.error_empty_playlist
    "player_conflict" -> R.string.error_player_conflict
    "no_active_device" -> R.string.error_no_active_device
    "volume_not_supported" -> R.string.error_volume_not_supported
    "device_not_found" -> R.string.error_device_not_found
    "output_not_found" -> R.string.error_output_not_found
    "device_offline" -> R.string.error_device_offline
    "device_asleep" -> R.string.error_device_asleep
    "transfer_not_found" -> R.string.error_transfer_not_found
    "sound_search_failed" -> R.string.error_sound_search_failed
    "ytmusic_unavailable" -> R.string.error_ytmusic_unavailable
    "ytmusic_rate_limited" -> R.string.error_ytmusic_rate_limited
    "ytmusic_not_found" -> R.string.error_ytmusic_not_found
    "soundcloud_unavailable" -> R.string.error_soundcloud_unavailable
    "party_not_found" -> R.string.error_party_not_found
    "not_in_party" -> R.string.error_not_in_party
    "already_in_party" -> R.string.error_already_in_party
    "party_full" -> R.string.error_party_full
    "no_party_speaker" -> R.string.error_no_party_speaker
    "device_not_supported" -> R.string.error_device_not_supported
    "invalid_image" -> R.string.error_invalid_image
    "cover_not_found" -> R.string.error_cover_not_found
    "cover_download_failed" -> R.string.error_cover_download_failed
    "radio_in_party" -> R.string.error_radio_in_party
    "radio_not_found" -> R.string.error_radio_not_found
    "radio_full" -> R.string.error_radio_full
    "radio_private_file" -> R.string.error_radio_private_file
    "too_large" -> R.string.error_too_large
    "storage_full" -> R.string.error_storage_full
    else -> R.string.error_unknown
}
