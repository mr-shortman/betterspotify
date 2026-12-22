import BetterspotifyCore
import SwiftUI

struct LoginView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.colorScheme) private var scheme
    @State private var server = UserDefaults.standard.string(forKey: "server") ?? ""
    @State private var username = ""
    @State private var password = ""
    @State private var busy = false
    @FocusState private var focus: Field?

    private enum Field { case server, username, password }

    var body: some View {
        let palette = Palette(setting: "honey", cover: nil, dark: scheme == .dark)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: "betterspotify").style(.page)
                    Text("Log in to your server.").style(.second).foregroundStyle(palette(.muted))
                }
                .padding(.bottom, 14)
                field("Server, for example music.example.ts.net", $server, .server)
                    .textContentType(.URL).keyboardType(.URL).accessibilityIdentifier("server")
                field("Username", $username, .username)
                    .textContentType(.username).accessibilityIdentifier("username")
                SecureField("Password", text: $password)
                    .textContentType(.password)
                    .focused($focus, equals: .password)
                    .submitLabel(.go)
                    .modifier(FieldLook())
                    .accessibilityIdentifier("password")
                if let message = app.message {
                    Text(message).style(.second).foregroundStyle(palette(.danger)).accessibilityIdentifier("message")
                }
                Button(action: login) {
                    Group { if busy { ProgressView().tint(palette(.onAccent)) } else { Text("Log in") } }
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(MainButtonStyle())
                .disabled(busy || server.isEmpty || username.isEmpty || password.isEmpty)
                .accessibilityIdentifier("login")
                .padding(.top, 8)
            }
            .frame(maxWidth: 420)
            .padding(24)
            .padding(.top, 60)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .onSubmit {
            switch focus {
            case .server: focus = .username
            case .username: focus = .password
            default: login()
            }
        }
        .page()
        .environment(\.palette, palette)
        .tint(palette(.accent))
    }

    private func field(_ title: LocalizedStringKey, _ text: Binding<String>, _ field: Field) -> some View {
        TextField(title, text: text)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($focus, equals: field)
            .submitLabel(.next)
            .modifier(FieldLook())
    }

    private func login() {
        guard !busy else { return }
        busy = true
        app.message = nil
        Task {
            do {
                try await app.login(server: server, username: username, password: password)
            } catch {
                app.message = errorText(error)
            }
            busy = false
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
