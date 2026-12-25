import HomejamCore
import SwiftUI
import UniformTypeIdentifiers

/// Whether songs overlap, and for how long; also in a party.
struct CrossfadeSetting: View {
    let seconds: Int
    var note: LocalizedStringKey?
    let change: (Int) -> Void
    @Environment(\.palette) private var palette
    /// While the finger is on the slider.
    @State private var chosen: Double?

    var body: some View {
        Toggle(isOn: Binding { seconds > 0 } set: { change($0 ? 5 : 0) }) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Crossfade songs").font(note == nil ? nil : TextStyle.title.font)
                if let note { Text(note).style(.second).foregroundStyle(palette(.muted)) }
            }
        }
        .accessibilityIdentifier("crossfade")
        if seconds > 0 {
            HStack(spacing: 12) {
                Slider(value: Binding { chosen ?? Double(seconds) } set: { chosen = $0 }, in: 1...12, step: 1) { editing in
                    guard !editing, let value = chosen else { return }
                    chosen = nil
                    change(Int(value))
                }
                .accessibilityLabel("Length of the crossfade")
                Text(verbatim: "\(Int(chosen ?? Double(seconds))) s").style(.second).monospacedDigit()
            }
        }
    }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var app
    @Environment(Account.self) private var account
    @Environment(Downloads.self) private var downloads
    @Environment(\.palette) private var palette
    @State private var asksLogout = false
    @State private var asksServer = false
    @State private var asksClear = false
    @State private var asksParty = false
    @State private var asksRadio = false
    @State private var picksFolder = false
    @State private var folderFailed = false

    var body: some View {
        @Bindable var account = account
        Form {
            Section("Appearance") {
                Picker("Brightness", selection: Binding { account.me.theme } set: { account.change(theme: $0) }) {
                    Text("Like the system").tag("system")
                    Text("Dark").tag("dark")
                    Text("Light").tag("light")
                }
                Picker("Color", selection: Binding { account.me.color } set: { account.change(color: $0) }) {
                    Text("From the cover").tag("cover")
                    Text("Ocean").tag("ocean")
                    Text("Honey").tag("honey")
                    Text("Coral").tag("coral")
                    Text("Fir").tag("fir")
                    Text("Lilac").tag("lilac")
                    Text("Graphite").tag("graphite")
                }
            }
            .listRowBackground(palette(.raised))
            Section {
                Toggle(
                    "Same volume for all tracks",
                    isOn: Binding { account.me.normalizeVolume } set: { account.change(normalizeVolume: $0) })
            } header: {
                Text("Playback")
            } footer: {
                Text("Loud tracks are turned down.").foregroundStyle(palette(.muted))
            }
            .listRowBackground(palette(.raised))
            // Older servers do not know it.
            if let every = account.me.smartShuffleEvery {
                Section {
                    Stepper(value: Binding { every } set: { account.change(smartShuffleEvery: $0) }, in: 1...10) {
                        if every == 1 { Text("A suggestion after every song") } else { Text("A suggestion after \(every) songs") }
                    }
                    .disabled(!account.connectivity.online)
                    .accessibilityIdentifier("smart-shuffle-every")
                } header: {
                    Text("Smart Shuffle")
                } footer: {
                    Text("Press shuffle twice in a playlist or in your liked songs: songs of your library that go with it are mixed in. That needs songs whose sound has been analyzed.")
                        .foregroundStyle(palette(.muted))
                }
                .listRowBackground(palette(.raised))
            }
            Section {
                CrossfadeSetting(seconds: account.me.crossfadeS ?? 0) { account.change(crossfadeS: $0) }
                    .disabled(!account.connectivity.online)
            } footer: {
                Text("The end of a song and the beginning of the next one sound together.").foregroundStyle(palette(.muted))
            }
            .listRowBackground(palette(.raised))
            Section {
                Toggle(
                    "Show radios among the playlists",
                    isOn: Binding { account.showsRadios } set: { account.change(showRadios: $0) }
                )
                .disabled(!account.connectivity.online)
                .accessibilityIdentifier("show-radios")
            } header: {
                Text("Radio")
            } footer: {
                Text("Every radio you start stays there until you hide it, up to ten.").foregroundStyle(palette(.muted))
            }
            .listRowBackground(palette(.raised))
            Section {
                Button("Delete the memory of the radio", role: .destructive) { asksRadio = true }
                    .disabled(!account.connectivity.online)
                    .accessibilityIdentifier("forget-radio")
                    .confirmationDialog("Delete the memory of the radio?", isPresented: $asksRadio, titleVisibility: .visible) {
                        Button("Delete", role: .destructive) {
                            account.attempt(success: "The radio has forgotten everything.") {
                                try await account.api.run("DELETE", "/api/radio/feedback")
                                account.live.bump(["radio"])
                            }
                        }
                    } message: {
                        Text("Songs you heard or skipped lately can then come again. Songs you kept stay in the library.")
                    }
            } footer: {
                Text("The server remembers which songs of the radio you heard, skipped or kept, so that they do not come again for two weeks. Nobody else can see that, not even admins.")
                    .foregroundStyle(palette(.muted))
            }
            .listRowBackground(palette(.raised))
            Section {
                TextField("Name", text: $account.deviceName).onSubmit { account.deviceNameChanged() }
            } header: {
                Text("Name of this device")
            } footer: {
                Text("Your other devices show this name.").foregroundStyle(palette(.muted))
            }
            .listRowBackground(palette(.raised))
            offlineMode.listRowBackground(palette(.raised))
            wifiOnly.listRowBackground(palette(.raised))
            storage.listRowBackground(palette(.raised))
            offline.listRowBackground(palette(.raised))
            Section("Account") {
                LabeledContent("Username", value: account.me.username)
                LabeledContent("Server", value: account.server.host() ?? "")
                Button("Change server") { asksServer = true }
                    .disabled(account.connectivity.offlineMode)
                    .accessibilityIdentifier("change-server")
                Link("Open the web app", destination: account.server)
                Button("Log out", role: .destructive) { asksLogout = true }
                    .disabled(account.connectivity.offlineMode)
                    .accessibilityIdentifier("logout")
            }
            .listRowBackground(palette(.raised))
            Section {
                Text(verbatim: "Homejam \(version)").style(.second).foregroundStyle(palette(.muted))
                    .listRowBackground(Color.clear)
            }
        }
        .page()
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .fileImporter(isPresented: $picksFolder, allowedContentTypes: [.folder]) { result in
            if case .success(let url) = result { folderFailed = !downloads.use(folder: url) }
        }
        .confirmationDialog("Log out?", isPresented: $asksLogout, titleVisibility: .visible) {
            Button("Log out", role: .destructive) { Task { await app.logout() } }
        } message: {
            Text("Downloads stay on this device.")
        }
        .confirmationDialog("Change server?", isPresented: $asksServer, titleVisibility: .visible) {
            Button("Change server") { app.changeServer() }
        } message: {
            Text("You are logged out and can enter another address. The downloads on this device are deleted once you log in to another server.")
        }
        .confirmationDialog("Leave the party?", isPresented: $asksParty, titleVisibility: .visible) {
            Button("Leave and go offline", role: .destructive) { account.setOfflineMode(true) }
        } message: {
            Text("In offline mode this device cannot be part of a party.")
        }
        .confirmationDialog("Delete all downloads?", isPresented: $asksClear, titleVisibility: .visible) {
            Button("Delete all downloads", role: .destructive) { downloads.clear() }
        } message: {
            Text("The tracks are deleted from this device. They stay on the server.")
        }
    }

    private var offlineMode: some View {
        Section {
            Toggle(
                "Offline mode",
                isOn: Binding { account.connectivity.offlineMode || account.goesOffline } set: { on in
                    if on && account.party.party != nil { asksParty = true } else { account.setOfflineMode(on) }
                }
            )
            .disabled(account.goesOffline)
            .accessibilityIdentifier("offline-mode")
        } footer: {
            Text("This device uses no internet and only plays what is downloaded on it. Other devices cannot control it meanwhile.")
                .foregroundStyle(palette(.muted))
        }
    }

    private var storage: some View {
        Section {
            if let folder = downloads.folder { Text(verbatim: folder) } else { Text("In the app") }
            if !downloads.reachable {
                Text("The folder cannot be reached. Connect the drive or choose another place.").style(.second).foregroundStyle(palette(.danger))
            }
            if folderFailed { Text("This folder cannot be used. Choose another one.").style(.second).foregroundStyle(palette(.danger)) }
            if downloads.moving {
                Text("Moving to the new storage location").style(.second).foregroundStyle(palette(.muted))
            }
            if downloads.full {
                Text("Not all songs fit into the new storage location. The others stay where they were.")
                    .style(.second).foregroundStyle(palette(.danger))
            }
            Button("Choose a folder") { picksFolder = true }
                .accessibilityIdentifier("choose-folder")
                .onAppear { downloads.lookAgain() }
            if downloads.folder != nil {
                Button("Use the storage of the app") { downloads.useApp() }
            }
        } header: {
            Text("Storage location")
        } footer: {
            Text("Your downloads move along when you change it. In iCloud Drive, iOS may remove songs from this device to save space.")
                .foregroundStyle(palette(.muted))
        }
    }

    private var wifiOnly: some View {
        Section {
            Toggle("Download only over Wi-Fi", isOn: Binding { downloads.wifiOnly } set: { downloads.setWifiOnly($0) })
                .accessibilityIdentifier("wifi-only")
        } footer: {
            Text("Saves your mobile data. Playing tracks that are not downloaded still uses it.").foregroundStyle(palette(.muted))
        }
    }

    private var lists: [OfflineSource] { downloads.plan.sources.filter { !$0.isSingle } }
    private var singles: [OfflineSource] { downloads.plan.sources.filter(\.isSingle) }

    private func remove(_ sources: [OfflineSource], _ offsets: IndexSet) {
        for source in offsets.map({ sources[$0] }) { downloads.set(source, on: false) }
    }

    private var offline: some View {
        Section("Downloads on this device") {
            if downloads.plan.sources.isEmpty {
                Text("Nothing downloaded. Use the arrow on a playlist, an album or your liked songs, or the menu of a track.")
                    .style(.second).foregroundStyle(palette(.muted))
            }
            ForEach(lists) { source in
                let progress = downloads.progress(source.id)
                LabeledContent {
                    Text(verbatim: "\(progress?.done ?? 0) / \(progress?.total ?? 0)").monospacedDigit()
                } label: {
                    source.id == OfflineSource.liked ? Text("Liked songs") : Text(verbatim: source.name)
                }
            }
            .onDelete { remove(lists, $0) }
            if !singles.isEmpty {
                DisclosureGroup {
                    ForEach(singles) { source in Text(verbatim: source.name) }
                        .onDelete { remove(singles, $0) }
                } label: {
                    LabeledContent("Single tracks", value: "\(singles.count)")
                }
            }
            if downloads.waitsForWifi && downloads.missing > 0 {
                Text("Waiting for Wi-Fi").style(.second).foregroundStyle(palette(.muted))
            }
            if !downloads.stored.isEmpty {
                LabeledContent("Used space", value: Int64(downloads.usedBytes).formatted(.byteCount(style: .file)))
            }
            if !downloads.plan.sources.isEmpty {
                Button("Delete all downloads", role: .destructive) { asksClear = true }
            }
        }
    }

    private var version: String {
        let info = Bundle.main.infoDictionary
        return "\(info?["CFBundleShortVersionString"] ?? "") (\(info?["CFBundleVersion"] ?? ""))"
    }
}
