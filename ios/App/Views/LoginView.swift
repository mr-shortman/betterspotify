import BetterspotifyCore
import SwiftUI

/// Two steps, like in the other apps: which server, then which user.
struct LoginView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.colorScheme) private var scheme
    @State private var address = UserDefaults.standard.string(forKey: "server") ?? ""
    @State private var username = ""
    @State private var password = ""
    @State private var busy = false
    @FocusState private var focus: Field?

    private enum Field { case server, username, password }

    var body: some View {
        let palette = Palette(setting: "honey", cover: nil, dark: scheme == .dark)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(verbatim: "betterspotify").style(.section).padding(.bottom, 18)
                if let server = app.server { loginStep(server, palette) } else { serverStep(palette) }
            }
            .frame(maxWidth: 420)
            .padding(24)
            .padding(.top, 60)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .onSubmit {
            switch focus {
            case .server: connect()
            case .username: focus = .password
            default: login()
            }
        }
        .page()
        .environment(\.palette, palette)
        .tint(palette(.accent))
    }

    @ViewBuilder
    private func serverStep(_ palette: Palette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            StepMark(step: 1)
            Text("Connect to your server").style(.page)
            Text("The address you open in the browser.").style(.second).foregroundStyle(palette(.muted))
        }
        .padding(.bottom, 14)
        field("Server, for example music.example.ts.net", $address, .server)
            .textContentType(.URL).keyboardType(.URL).submitLabel(.next).accessibilityIdentifier("server")
        message(palette)
        mainButton("Next", palette, disabled: address.isEmpty, action: connect).accessibilityIdentifier("connect")
    }

    @ViewBuilder
    private func loginStep(_ server: URL, _ palette: Palette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            StepMark(step: 2)
            Text("Log in").style(.page)
            Text("Log in with your account.").style(.second).foregroundStyle(palette(.muted))
        }
        .padding(.bottom, 14)
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Server").style(.title)
                Text(verbatim: hostAndPort(server)).style(.second).foregroundStyle(palette(.muted)).lineLimit(1)
            }
            Spacer(minLength: 0)
            Button("Change") {
                address = server.absoluteString
                app.askForServer()
            }
            .buttonStyle(QuietButtonStyle())
            .disabled(busy)
            .accessibilityIdentifier("ask-for-server")
        }
        field("Username", $username, .username)
            .textContentType(.username).submitLabel(.next).accessibilityIdentifier("username")
        SecureField("Password", text: $password)
            .textContentType(.password)
            .focused($focus, equals: .password)
            .submitLabel(.go)
            .modifier(FieldLook())
            .accessibilityIdentifier("password")
        message(palette)
        mainButton("Log in", palette, disabled: username.isEmpty || password.isEmpty, action: login)
            .accessibilityIdentifier("login")
    }

    private func field(_ title: LocalizedStringKey, _ text: Binding<String>, _ field: Field) -> some View {
        TextField(title, text: text)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($focus, equals: field)
            .modifier(FieldLook())
    }

    @ViewBuilder
    private func message(_ palette: Palette) -> some View {
        if let message = app.message {
            Text(message).style(.second).foregroundStyle(palette(.danger)).accessibilityIdentifier("message")
        }
    }

    private func mainButton(
        _ title: LocalizedStringKey, _ palette: Palette, disabled: Bool, action: @escaping @MainActor () -> Void
    ) -> some View {
        Button(action: action) {
            Group { if busy { ProgressView().tint(palette(.onAccent)) } else { Text(title) } }
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(MainButtonStyle())
        .disabled(busy || disabled)
        .padding(.top, 8)
    }

    private func hostAndPort(_ server: URL) -> String {
        (server.host() ?? "") + (server.port.map { ":\($0)" } ?? "")
    }

    private func connect() {
        run {
            try await app.connect(to: address)
            focus = .username
        }
    }

    private func login() {
        run { try await app.login(username: username, password: password) }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        app.message = nil
        Task {
            do { try await work() } catch { app.message = errorText(error) }
            busy = false
        }
    }
}

private struct StepMark: View {
    @Environment(\.palette) private var palette
    let step: Int

    var body: some View {
        HStack(spacing: 6) {
            ForEach(1...2, id: \.self) { number in
                Capsule().fill(palette(number <= step ? .accent : .raised)).frame(width: 24, height: 4)
            }
            Text("Step \(step) of 2").style(.second).foregroundStyle(palette(.muted)).padding(.leading, 6)
        }
    }
}

struct FieldLook: ViewModifier {
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        content
            .font(.custom("Instrument Sans", size: 16, relativeTo: .body))
            .padding(.horizontal, 16)
            .frame(minHeight: 48)
            .background(palette(.raised), in: .rect(cornerRadius: 16))
    }
}
