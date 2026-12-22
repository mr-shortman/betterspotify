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
    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // SwiftUI has no way to set the font of page titles.
        func font(_ size: CGFloat, _ style: UIFont.TextStyle) -> UIFont? {
            UIFont(name: "InstrumentSans-SemiBold", size: size).map { UIFontMetrics(forTextStyle: style).scaledFont(for: $0) }
        }
        let bar = UINavigationBar.appearance()
        if let large = font(30, .largeTitle) { bar.largeTitleTextAttributes = [.font: large, .kern: -0.75] }
        if let small = font(17, .headline) { bar.titleTextAttributes = [.font: small] }
        return true
    }

    /// iOS started the app because downloads finished while it was closed.
    func application(
        _ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        Downloads.finishedInBackground = completionHandler
    }
}
