import BetterspotifyCore
import CoreImage.CIFilterBuiltins
import SwiftUI

func partyText(_ message: PartySync.Message) -> String {
    switch message {
    case .added(let title): String(localized: "“\(title)” is in the party queue")
    case .addedMany(let count): String(localized: "\(count) songs are in the party queue")
    case .notAdded: String(localized: "Private songs cannot be played in a party")
    case .ended: String(localized: "The party is over")
    case .failed(let error): errorText(error)
    }
}

/// Who is there, who may come and where the music is heard. Takes the place of the devices during a party.
struct PartyPanel: View {
    let party: Party
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var sheet: Sheet?
    @State private var asksEnd = false
    @State private var asksGuests = false
    @State private var offset = 0.0
    /// While the slider moves.
    @State private var crossfade: Double?

    private enum Sheet: String, Identifiable {
        case invite, share
        var id: String { rawValue }
    }

    private var isHost: Bool { party.host.id == account.me.id }
    private var people: Int { party.members.count + party.guests.count }

    var body: some View {
        List {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(isHost ? "Your party" : "Party of \(party.host.username)").style(.section)
                    Text(people == 1 ? "Only you so far" : "\(people) people").style(.second)
                }
                HStack(spacing: 10) {
                    Button { sheet = .invite } label: { Label("Invite people", systemImage: "person.badge.plus") }
                        .buttonStyle(QuietButtonStyle())
                    if party.link != nil {
                        Button { sheet = .share } label: { Image(systemName: "qrcode") }
                            .buttonStyle(QuietButtonStyle())
                            .accessibilityLabel("Show link and QR code")
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.hero, in: .rect(cornerRadius: 24))
            .plainRow()
            speakers
            if let seconds = party.crossfadeS { music(seconds) }
            peopleRows
            HStack(spacing: 10) {
                if people > 1 {
                    Button("Leave the party") { run { try await account.party.leave() } }.buttonStyle(QuietButtonStyle())
                }
                if isHost {
                    Button("End the party") { asksEnd = true }.buttonStyle(QuietButtonStyle())
                        .foregroundStyle(palette(.danger))
                }
            }
            .padding(.top, 12)
            .plainRow()
        }
        .listStyle(.plain)
        .onAppear { offset = account.speaker.offsetMs }
        .sheet(item: $sheet) { sheet in
            Group {
                switch sheet {
                case .invite: InvitePeople(party: party)
                case .share: ShareParty(party: party, isHost: isHost)
                }
            }
            .environment(\.palette, palette)
            .tint(palette(.accent))
        }
        .confirmationDialog("End the party?", isPresented: $asksEnd, titleVisibility: .visible) {
            Button("End the party", role: .destructive) { run { try await account.party.leave(forAll: true) } }
        } message: {
            Text("The music stops for everybody. Your own queue comes back.")
        }
        .confirmationDialog("Remove the guests?", isPresented: $asksGuests, titleVisibility: .visible) {
            Button("Remove guests", role: .destructive) { setOpen(false) }
        } message: {
            Text("The link stops working and the guests leave the party. Their songs stay in the queue.")
        }
    }

    private func run(_ change: @escaping @MainActor () async throws -> Void) {
        account.attempt(change)
    }

    private func setOpen(_ open: Bool) {
        run {
            try await account.party.change("PUT", "/privacy", ["public": open])
            if open { sheet = .share }
        }
    }

    private func head(_ title: LocalizedStringKey) -> some View {
        Text(title).style(.second).foregroundStyle(palette(.muted)).padding(.top, 12).plainRow()
            .accessibilityAddTraits(.isHeader)
    }

    // MARK: Speakers

    @ViewBuilder private var speakers: some View {
        head("Speakers")
        if party.speakers.isEmpty { Text("Switch on a speaker to hear the music.").style(.second).plainRow() }
        SpeakerRow(
            name: String(localized: "This device"), note: account.deviceName, symbol: "iphone",
            speaker: party.speakers.first { $0.id == account.api.clientId }, enabled: true
        ) { on in run { try await account.party.setSpeaking(on) } }
        .accessibilityIdentifier("party-this-device")
        if account.party.speaking {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text("Sound delay of this device")
                    Spacer()
                    Text(verbatim: "\(Int(offset)) ms").monospacedDigit()
                }
                Slider(value: $offset, in: -500...500, step: 5) { editing in
                    if !editing { account.speaker.offsetMs = offset }
                }
                Text("Move it when this device is not in time with the others, for example with Bluetooth.")
                    .foregroundStyle(palette(.muted))
            }
            .style(.second)
            .plainRow()
        }
        OtherSpeakers(party: party, isHost: isHost)
    }

    // MARK: Music

    @ViewBuilder private func music(_ seconds: Int) -> some View {
        head("Music")
        VStack(alignment: .leading, spacing: 8) {
            Toggle(isOn: Binding { seconds > 0 } set: { account.party.setCrossfade(seconds: $0 ? 5 : 0) }) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Crossfade songs").style(.title)
                    Text("For everybody in the party. Speakers such as Chromecast or Sonos cannot fade.")
                        .style(.second).foregroundStyle(palette(.muted))
                }
            }
            if seconds > 0 {
                HStack(spacing: 12) {
                    Slider(value: Binding { crossfade ?? Double(seconds) } set: { crossfade = $0 }, in: 1...12, step: 1) { editing in
                        guard !editing, let chosen = crossfade else { return }
                        crossfade = nil
                        account.party.setCrossfade(seconds: Int(chosen))
                    }
                    .accessibilityLabel("Length of the crossfade")
                    Text(verbatim: "\(Int(crossfade ?? Double(seconds))) s").style(.second).monospacedDigit()
                }
            }
        }
        .plainRow()
    }

    // MARK: People

    @ViewBuilder private var peopleRows: some View {
        head("People")
        ForEach(party.members, id: \.id) { member in
            person(member.username, note: member.id == party.host.id ? "Host" : nil, path: "/members/\(member.id)",
                removable: isHost && member.id != party.host.id)
        }
        ForEach(party.guests) { guest in
            person(guest.name ?? String(localized: "Anonymous guest"), note: "Guest", path: "/guests/\(guest.id)",
                removable: isHost)
        }
        ForEach(party.invited, id: \.id) { user in
            person(user.username, note: "Invited", path: "/members/\(user.id)", removable: isHost)
        }
        if isHost {
            Toggle(isOn: Binding { party.link != nil } set: { on in
                if on || party.guests.isEmpty { setOpen(on) } else { asksGuests = true }
            }) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Guests with a link").style(.title)
                    Text("Without an account; they can add songs.").style(.second).foregroundStyle(palette(.muted))
                }
            }
            .plainRow()
        }
    }

    private func person(_ name: String, note: LocalizedStringKey?, path: String, removable: Bool) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "person.fill").foregroundStyle(palette(.muted)).frame(width: 32)
            Text(verbatim: name).style(.title).lineLimit(1)
            Spacer(minLength: 0)
            if let note { Text(note).style(.second).foregroundStyle(palette(.muted)) }
            if removable {
                Button { run { try await account.party.change("DELETE", path) } } label: {
                    Image(systemName: "xmark").frame(width: 36, height: 44).contentShape(.rect)
                }
                .foregroundStyle(palette(.muted))
                .accessibilityLabel("Remove")
            }
        }
        .frame(minHeight: 44)
        .plainRow()
    }
}

/// The other devices of the user, and what others in the party switched on.
private struct OtherSpeakers: View {
    let party: Party
    let isHost: Bool
    @Environment(Account.self) private var account
    @State private var devices: [Device] = []

    var body: some View {
        let mine = devices.filter {
            $0.party != nil && $0.id != account.api.clientId && $0.deviceId != Account.deviceId
                && ($0.online || isOn($0.kind, $0.id) != nil)
        }
        let listed = Set(mine.map { "\($0.kind)-\($0.id)" } + ["client-\(account.api.clientId)"])
        let foreign = party.speakers.filter { !listed.contains("\($0.kind)-\($0.id)") }
        Group {
            ForEach(mine) { device in
                let speaker = isOn(device.kind, device.id)
                row(device.name, device.type, device.kind, device.id, speaker, outdated: device.party == false)
            }
            ForEach(foreign) { speaker in row(speaker.name, speaker.type, speaker.kind, speaker.id, speaker) }
            // Always there, so that the devices load.
            Color.clear.frame(height: 1).plainRow().task(id: account.live.count(["devices"])) {
                if let loaded: [Device] = await account.fetch("/api/devices") { devices = loaded }
            }
        }
    }

    private func isOn(_ kind: String, _ id: String) -> PartySpeaker? {
        party.speakers.first { $0.kind == kind && $0.id == id }
    }

    private func row(_ name: String, _ type: String, _ kind: String, _ id: String, _ speaker: PartySpeaker?, outdated: Bool = false) -> some View {
        let owner = speaker.flatMap { speaker in party.members.first { $0.id == speaker.userId } }
        let isMine = owner == nil || owner?.id == account.me.id
        return SpeakerRow(
            name: name, note: outdated ? String(localized: "Update the app first") : isMine ? nil : owner?.username,
            symbol: deviceSymbol(type), speaker: speaker, enabled: !outdated && (isMine || isHost)
        ) { on in account.attempt { try await account.party.setSpeaker(kind: kind, id: id, on: on) } }
    }
}

private struct SpeakerRow: View {
    let name: String
    let note: String?
    let symbol: String
    let speaker: PartySpeaker?
    let enabled: Bool
    let change: (Bool) -> Void
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(spacing: 4) {
            Toggle(isOn: Binding { speaker != nil } set: { change($0) }) {
                HStack(spacing: 12) {
                    Image(systemName: symbol).font(.title3).frame(width: 32)
                        .foregroundStyle(palette(speaker == nil ? .text : .accent))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: name).style(.title)
                        if let note { Text(verbatim: note).style(.second).foregroundStyle(palette(.muted)) }
                    }
                    .lineLimit(1)
                }
            }
            .frame(minHeight: 48)
            if enabled, let speaker, let volume = speaker.volume {
                Slider(value: Binding { volume } set: { account.party.setVolume(speaker, $0) }, in: 0...1)
                    .accessibilityLabel("Volume")
            }
        }
        .disabled(!enabled)
        .plainRow()
    }
}

private struct InvitePeople: View {
    let party: Party
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var chosen: Set<Int> = []

    var body: some View {
        NavigationStack {
            Loaded(path: "/api/party/users", topics: []) { (users: [UserRef]) in
                let there = Set(party.members.map(\.id) + party.invited.map(\.id))
                List {
                    if users.isEmpty { Text("There is nobody else on this server yet.").style(.second).plainRow() }
                    ForEach(users, id: \.id) { user in
                        Button {
                            if chosen.remove(user.id) == nil { chosen.insert(user.id) }
                        } label: {
                            HStack {
                                Text(verbatim: user.username).style(.title)
                                Spacer()
                                if there.contains(user.id) {
                                    Text("Invited").style(.second)
                                } else if chosen.contains(user.id) {
                                    Image(systemName: "checkmark").foregroundStyle(palette(.accent))
                                }
                            }
                            .frame(minHeight: 44)
                            .contentShape(.rect)
                        }
                        .accessibilityAddTraits(chosen.contains(user.id) ? .isSelected : [])
                        .disabled(there.contains(user.id))
                        .plainRow()
                    }
                }
                .listStyle(.plain)
            }
            .buttonStyle(.plain)
            .page()
            .navigationTitle("Invite people")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Invite") {
                        let ids = Array(chosen)
                        account.attempt { try await account.party.change("POST", "/invitations", ["user_ids": ids]) }
                        dismiss()
                    }
                    .disabled(chosen.isEmpty)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// The address for guests as a QR code and a link.
private struct ShareParty: View {
    let party: Party
    let isHost: Bool
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    Text("Whoever has this link can add songs of the shared library until the party ends. No account needed.")
                        .style(.second).foregroundStyle(palette(.muted))
                    if let link = party.link {
                        let url = account.api.url("/party/\(escaped(link))")
                        if let code = Self.code(url.absoluteString) {
                            Image(uiImage: code).interpolation(.none).resizable().scaledToFit()
                                .padding(14).background(.white, in: .rect(cornerRadius: 24)).frame(maxWidth: 260)
                                .accessibilityLabel("QR code of the link")
                        }
                        Text(verbatim: url.absoluteString).style(.second).textSelection(.enabled)
                        ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
                            .buttonStyle(MainButtonStyle())
                        if isHost {
                            Button("New link") {
                                account.attempt {
                                    try await account.party.change("PUT", "/privacy", ["public": true, "renew": true])
                                }
                            }
                            .buttonStyle(QuietButtonStyle())
                            Text("The old link stops working. Guests who are already here stay.").style(.second)
                                .foregroundStyle(palette(.muted))
                        }
                    }
                }
                .multilineTextAlignment(.center)
                .padding(20)
                .frame(maxWidth: .infinity)
            }
            .page()
            .navigationTitle("Link for guests")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    private static func code(_ text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        guard let output = filter.outputImage, let image = CIContext().createCGImage(output, from: output.extent) else {
            return nil
        }
        return UIImage(cgImage: image)
    }
}

/// In the list of the devices: invitations of others, and the start of an own party.
struct PartyEntrance: View {
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var asks = false

    var body: some View {
        // Servers before the party mode say nothing about it.
        if account.party.view != nil {
            ForEach(account.party.invitations) { invitation in
                VStack(alignment: .leading, spacing: 10) {
                    Text("\(invitation.host.username) invites you to a party").style(.title)
                    HStack(spacing: 10) {
                        Button("Join") { account.attempt { try await account.party.accept(invitation) } }
                            .buttonStyle(MainButtonStyle())
                        Button("Decline") { account.attempt { try await account.party.decline(invitation) } }
                            .buttonStyle(QuietButtonStyle())
                    }
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.hero, in: .rect(cornerRadius: 24))
                .plainRow()
            }
            Button { asks = true } label: { Label("Start a party", systemImage: "party.popper").frame(maxWidth: .infinity) }
                .buttonStyle(QuietButtonStyle())
                .accessibilityIdentifier("start-party")
                .padding(.top, 10)
                .plainRow()
                .confirmationDialog("Start a party", isPresented: $asks, titleVisibility: .visible) {
                    Button("Only invited people") { start(open: false) }
                    Button("Also guests with the link") { start(open: true) }
                } message: {
                    Text("Everybody in the party changes the same queue. It begins with yours.")
                }
        }
    }

    private func start(open: Bool) {
        account.attempt { try await account.party.start(open: open) }
    }
}
