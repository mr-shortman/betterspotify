import HomejamCore
import SwiftUI

/// Shows the answer of a GET request: at once what was there last time, then the current one. Loads again when one of
/// its topics changes on the server.
struct Loaded<Value: Decodable & Sendable, Content: View>: View {
    let path: String
    let topics: [String]
    var also = ""
    @ViewBuilder let content: (Value) -> Content

    @Environment(Account.self) private var account
    @State private var value: (path: String, value: Value)?
    @State private var error: Error?
    @State private var attempt = 0
    /// SwiftUI starts the task again when the content takes the place of the spinner.
    @State private var loaded: Key?

    private struct Key: Hashable {
        var path: String, changes: Int, attempt: Int, also: String, online: Bool
    }

    var body: some View {
        Group {
            if let value, value.path == path {
                content(value.value)
            } else if let error {
                ContentUnavailableView {
                    Label(errorText(error), systemImage: "wifi.exclamationmark")
                } actions: {
                    Button("Try again") { attempt += 1 }.buttonStyle(QuietButtonStyle())
                }
            } else {
                // As large as the page, because the ground of the page is only as large as what stands on it.
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: key) {
            if loaded != key { await load() }
        }
        .refreshable { await load(retries: false) }
    }

    private var key: Key {
        Key(path: path, changes: account.live.count(topics), attempt: attempt, also: also, online: account.connectivity.online)
    }

    /// After trouble with the connection it tries again by itself, except when the user pulled the page down.
    private func load(retries: Bool = true) async {
        let key = key
        // A playlist made on this device has another id meanwhile, or the server does not know it yet.
        let real = account.changes.realPath(path)
        if account.changes.isLocal(real) {
            show(nil, as: real, key)
            return
        }
        if value?.path != path {
            error = nil
            if let old = account.answers[real], let decoded: Value = try? account.shown(real, old) { value = (path, decoded) }
        }
        for pause in Account.pauses {
            if !account.connectivity.online, let answer = account.offlineAnswer(real) {
                show(answer, as: real, key)
                return
            }
            do {
                let data = try await account.api.send("GET", real)
                let decoded: Value = try account.shown(real, data)
                account.answers[real] = data
                guard !Task.isCancelled else { return }
                value = (path, decoded)
                error = nil
                loaded = key
                return
            } catch is CancellationError {
                return
            } catch {
                // What is gone on the server must not stay on the screen.
                if (error as? APIError)?.status == 404 { value = nil }
                if value?.path != path { self.error = error }
                guard retries, (error as? APIError)?.isTemporary == true, !account.connectivity.offlineMode else { return }
                await account.connectivity.check()
                guard (try? await Task.sleep(for: pause)) != nil else { return }
            }
        }
    }
}

extension Loaded {
    /// Something this device answers itself; nil when only the waiting changes know it.
    private func show(_ answer: Data?, as path: String, _ key: Key) {
        do {
            let decoded: Value = try account.shown(path, answer)
            value = (self.path, decoded)
            error = nil
        } catch {
            // Deleted on this device.
            value = nil
            self.error = error
        }
        loaded = key
    }
}

func errorText(_ error: Error) -> String {
    switch (error as? APIError)?.code {
    case "offline": String(localized: "No connection to the server.")
    case "offline_mode": String(localized: "Not possible in offline mode.")
    case "invalid_server": String(localized: "That is not the address of a server.")
    case "no_server": String(localized: "No Homejam server answers at this address.")
    case "not_authenticated": String(localized: "Please log in.")
    case "invalid_credentials": String(localized: "Wrong username or password.")
    case "rate_limited": String(localized: "Too many attempts. Please wait a minute.")
    case "forbidden": String(localized: "You are not allowed to do that.")
    case "not_found": String(localized: "This server does not know the app. Is it up to date?")
    case "method_not_allowed": String(localized: "This server is too old for that.")
    case "playlist_not_found": String(localized: "Playlist not found.")
    case "album_not_found": String(localized: "Album not found.")
    case "artist_not_found": String(localized: "Artist not found.")
    case "track_not_found": String(localized: "Track not found.")
    case "invalid_url": String(localized: "That is not a link.")
    case "unsupported_url": String(localized: "This link is not supported.")
    case "empty_playlist": String(localized: "The playlist has no tracks that can be imported.")
    case "video_private": String(localized: "The video is private.")
    case "age_restricted": String(localized: "The video is age-restricted.")
    case "geo_blocked": String(localized: "The video is not available in the server's region.")
    case "video_unavailable": String(localized: "The video is unavailable or was removed.")
    case "members_only": String(localized: "The video is for channel members only.")
    case "drm_protected": String(localized: "The song is copy-protected and cannot be downloaded.")
    case "live_stream": String(localized: "Live streams are not supported.")
    case "bot_detected": String(localized: "YouTube blocked the download (bot check).")
    case "youtube_rate_limited": String(localized: "YouTube is limiting the downloads of the server right now.")
    case "network_error": String(localized: "Network problem while downloading.")
    case "processing_failed": String(localized: "The audio could not be processed.")
    case "ytmusic_unavailable": String(localized: "YouTube Music could not be reached. Try again later.")
    case "ytmusic_not_found": String(localized: "YouTube Music does not know this album or artist.")
    case "soundcloud_unavailable": String(localized: "SoundCloud could not be reached. Try again later.")
    case "spotify_unavailable": String(localized: "Spotify could not be read. Try again later.")
    case "spotify_playlist_not_found": String(localized: "Spotify does not know this playlist or it is private.")
    case "device_offline", "device_not_found": String(localized: "The device is not reachable.")
    case "device_asleep": String(localized: "Open Homejam on this device first.")
    case "order_mismatch": String(localized: "The playlist changed meanwhile. Please try again.")
    case "cannot_follow": String(localized: "This playlist cannot be followed.")
    case "party_not_found": String(localized: "This party does not exist any more.")
    case "not_in_party": String(localized: "You are not in a party.")
    case "already_in_party": String(localized: "You are already in a party.")
    case "party_full": String(localized: "The party has too many guests.")
    case "no_party_speaker": String(localized: "Switch on a speaker first.")
    case "device_not_supported": String(localized: "This device cannot play along in a party.")
    case "radio_in_party": String(localized: "There is no radio in a party.")
    case "radio_not_found":
        String(localized: "This radio does not exist any more. Choose “Go to radio” in the menu of its track to start it again.")
    case "radio_full":
        String(localized: "Many songs of this radio are still waiting. Hear some of them before you add more.")
    case "sound_search_failed": String(localized: "The search by sound does not work right now. Try again later.")
    case "radio_private_file": String(localized: "There is no radio for private files, because their titles are not sent to YouTube.")
    case "track_not_ready": String(localized: "This track is not ready yet.")
    case "nothing_to_retry": String(localized: "Nothing to retry.")
    default: String(localized: "Something went wrong.")
    }
}
