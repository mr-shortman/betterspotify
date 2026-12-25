import HomejamCore
import SwiftUI

enum Route: Hashable {
    case playlist(Int), album(Int), artist(Int), liked, tracks, artists, albums
    /// With the track it began with.
    case radio(Int)
    /// Songs that sound like this one.
    case similar(Int)
    case musicAlbum(String), musicArtist(String)
    case imports, importDetail(Int), settings
}

enum AppTab: Hashable { case home, library, search }

/// Where the app is; the full-screen player uses it to open an artist behind itself.
@MainActor @Observable
final class Navigator {
    var tab = AppTab.home
    var paths: [AppTab: [Route]] = [:]
    var showsPlayer = false

    func open(_ route: Route) {
        showsPlayer = false
        // The radio may begin anew.
        if paths[tab]?.last != route { paths[tab, default: []].append(route) }
    }

    func path(_ tab: AppTab) -> Binding<[Route]> {
        Binding { self.paths[tab] ?? [] } set: { self.paths[tab] = $0 }
    }
}

struct MainView: View {
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var navigator = Navigator()
    /// Invitations that were already shown.
    @State private var seen: Set<String> = []

    private var invitation: PartyInvitation? { account.party.invitations.first { !seen.contains($0.id) } }

    @Namespace private var space

    var body: some View {
        let palette = Palette(
            setting: account.me.color, cover: player.current?.coverColor, dark: scheme == .dark)
        TabView(selection: $navigator.tab) {
            Tab("Home", systemImage: "house", value: AppTab.home) { stack(.home) { HomeView() } }
            Tab("Library", systemImage: "square.stack", value: AppTab.library) { stack(.library) { LibraryView() } }
            Tab(value: AppTab.search, role: .search) { stack(.search) { SearchView() } }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .tabViewBottomAccessory {
            MiniPlayer()
                .matchedTransitionSource(id: "player", in: space)
        }
        .fullScreenCover(isPresented: $navigator.showsPlayer) {
            PlayerView()
                .navigationTransition(.zoom(sourceID: "player", in: space))
                .environment(\.palette, palette)
                .environment(navigator)
                .tint(palette(.accent))
                .toasts()
        }
        .toasts()
        .environment(navigator)
        .environment(\.palette, palette)
        .tint(palette(.accent))
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.7), value: palette)
        .alert(
            "Party", isPresented: Binding { invitation != nil } set: { if !$0, let invitation { seen.insert(invitation.id) } },
            presenting: invitation
        ) { invitation in
            Button("Join") { account.attempt { try await account.party.accept(invitation) } }
            Button("Decline", role: .destructive) { account.attempt { try await account.party.decline(invitation) } }
            // It stays in the list of the devices.
            Button("Later", role: .cancel) {}
        } message: { invitation in
            Text("\(invitation.host.username) invites you to a party")
        }
        .onChange(of: player.notice) { _, notice in
            guard let notice else { return }
            account.toast = Toast(text: noticeText(notice))
            player.dismissNotice()
        }
    }

    private func stack(_ tab: AppTab, @ViewBuilder root: () -> some View) -> some View {
        NavigationStack(path: navigator.path(tab)) {
            root().navigationDestination(for: Route.self) { route in
                switch route {
                case .playlist(let id): PlaylistView(id: id)
                case .album(let id): AlbumView(id: id)
                case .artist(let id): ArtistView(id: id)
                case .liked: LikedView()
                case .tracks: AllTracksView()
                case .artists: ArtistsView()
                case .albums: AlbumsView()
                case .radio(let id): RadioView(id: id)
                case .similar(let id): SimilarView(id: id)
                case .musicAlbum(let id): MusicAlbumView(id: id)
                case .musicArtist(let id): MusicArtistView(id: id)
                case .imports: ImportsView()
                case .importDetail(let id): ImportView(id: id)
                case .settings: SettingsView()
                }
            }
        }
    }
}

func noticeText(_ notice: PlayerNotice) -> String {
    let name = notice.name ?? String(localized: "The device")
    return switch notice.code {
    case "target_lost": String(localized: "\(name) is no longer reachable. The music is paused.")
    case "taken_over": String(localized: "\(name) now plays something else.")
    case "play_blocked": String(localized: "The sound could not start. Tap play again.")
    case "tracks_failed": String(localized: "Several tracks could not be played.")
    case "not_downloaded": String(localized: "Stopped: the rest is not on this device.")
    case "transfer_failed": String(localized: "\(name) did not answer.")
    default: String(localized: "Something went wrong.")
    }
}

extension View {
    func toasts() -> some View { modifier(Toasts()) }
}

private struct Toasts: ViewModifier {
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        content.overlay(alignment: .top) {
            if let toast = account.toast {
                Text(toast.text)
                    .style(.second)
                    .foregroundStyle(palette(.canvas))
                    .padding(.horizontal, 18)
                    .padding(.vertical, 12)
                    .background(palette(.text), in: .rect(cornerRadius: 22))
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .onTapGesture { account.toast = nil }
                    .accessibilityAddTraits(.isStaticText)
                    .task(id: toast.id) {
                        AccessibilityNotification.Announcement(toast.text).post()
                        try? await Task.sleep(for: .seconds(4))
                        if !Task.isCancelled && account.toast == toast { account.toast = nil }
                    }
            }
        }
        .animation(.snappy, value: account.toast)
    }
}

/// Imports that are running and the way to the settings, on the main pages.
struct MainToolbar: ToolbarContent {
    @Environment(Account.self) private var account

    var body: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            if account.connectivity.offlineMode {
                NavigationLink(value: Route.settings) { Image(systemName: "wifi.slash") }
                    .accessibilityLabel("Offline mode is on")
                    .accessibilityIdentifier("offline-mode-on")
            }
            NavigationLink(value: Route.imports) { ImportsBadge() }
                .accessibilityIdentifier("imports")
            NavigationLink(value: Route.settings) { Image(systemName: "person.crop.circle") }
                .accessibilityLabel("Settings")
                .accessibilityIdentifier("settings")
        }
    }
}

private struct ImportsBadge: View {
    @Environment(Account.self) private var account
    @State private var open = 0

    var body: some View {
        Image(systemName: open > 0 ? "arrow.down.circle.fill" : "arrow.down.circle")
            .symbolEffect(.pulse, isActive: open > 0)
            .accessibilityLabel(open > 0 ? Text("Imports, \(open) tracks loading") : Text("Imports"))
            .task(id: account.live.count(["jobs"])) {
                guard let jobs: [Job] = await account.fetch("/api/import/jobs") else { return }
                open = jobs.filter(\.isActive).reduce(0) { $0 + max(0, $1.total - $1.done - $1.failed - $1.skipped) }
            }
    }
}
