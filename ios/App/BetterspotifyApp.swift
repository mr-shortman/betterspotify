import SwiftUI

@main
struct BetterspotifyApp: App {
    @UIApplicationDelegateAdaptor private var delegate: AppDelegate
    @Environment(\.scenePhase) private var phase
    @State private var app = AppModel()

    var body: some Scene {
        WindowGroup {
            Group {
                if let account = app.account {
                    MainView()
                        .environment(account)
                        .environment(account.player)
                        .environment(account.downloads)
                        .preferredColorScheme(account.colorScheme)
                } else {
                    LoginView()
                }
            }
            .environment(app)
        }
        .onChange(of: phase, initial: true) { _, phase in
            switch phase {
            case .active: app.account?.appeared()
            case .background: app.account?.disappeared()
            default: break
            }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    /// iOS started the app because downloads finished while it was closed.
    func application(
        _ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        Downloads.finishedInBackground = completionHandler
    }
}
