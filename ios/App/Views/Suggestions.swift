/// The smart shuffle: its button, and the songs it added to the list that plays.
import HomejamCore
import SwiftUI

/// The symbol of the shuffle button; the third mode has a mark at its corner.
struct ShuffleSymbol: View {
    let mode: ShuffleMode

    var body: some View {
        Image(systemName: "shuffle").overlay(alignment: .topTrailing) {
            if mode == .smart {
                Image(systemName: "sparkle").font(.system(size: 11, weight: .bold)).offset(x: 9, y: -7)
            }
        }
    }
}

extension ShuffleMode {
    var label: LocalizedStringKey { self == .smart ? "Smart Shuffle" : "Shuffle" }
}

/// Takes a song of the smart shuffle into the list that plays: one tap. Nothing when the playlist belongs to somebody else.
struct KeepSuggestionButton: View {
    let track: Track
    /// The playlist that plays, when the user may add songs to it.
    let list: Playlist?
    /// The large player has a heart of its own.
    var hasHeart = false
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player

    var body: some View {
        if let list {
            Button { account.addSuggestion(track, to: list) } label: { symbol("text.badge.plus") }
                .disabled(!account.connectivity.online)
                .accessibilityLabel("Add to “\(list.name)”")
                .accessibilityIdentifier("keep-suggestion")
        } else if player.context.type == "liked", !hasHeart {
            Button { account.toggleLike(track) } label: { symbol("heart") }
                .disabled(!account.connectivity.online)
                .accessibilityLabel("Like")
                .accessibilityIdentifier("keep-suggestion")
        }
    }

    private func symbol(_ name: String) -> some View {
        Image(systemName: name).frame(width: 44, height: 44).contentShape(.rect)
    }
}

/// Knows the playlist that plays, as long as it has suggestions.
struct PlayingList: ViewModifier {
    @Binding var list: Playlist?
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player

    private struct Key: Hashable { var id: Int?, changes: Int, online: Bool }

    func body(content: Content) -> some View {
        let isPlaylist = player.context.type == "playlist" && !player.suggested.isEmpty
        let key = Key(
            id: isPlaylist ? player.context.id : nil, changes: account.live.count(["playlists"]), online: account.connectivity.online)
        content.task(id: key) {
            guard let id = key.id else {
                list = nil
                return
            }
            if list?.id != id { list = nil }
            guard let lists: [Playlist] = await account.fetch("/api/playlists?scope=library") else { return }
            list = lists.first { $0.id == id && $0.canAdd }
        }
    }
}
