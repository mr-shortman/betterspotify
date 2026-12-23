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
            delegate.onTerminate = { [app] in app.account?.terminated() }
            switch phase {
            case .active: app.account?.appeared()
            case .background: app.account?.disappeared()
            default: break
            }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    var onTerminate: (() -> Void)?

    func applicationWillTerminate(_ application: UIApplication) { onTerminate?() }

    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // SwiftUI has no way to set the font of page titles.
        func font(_ size: CGFloat, _ style: UIFont.TextStyle) -> UIFont {
            let semibold = [UIFontDescriptor.TraitKey.weight: UIFont.Weight.semibold]
            let descriptor = UIFontDescriptor(fontAttributes: [.family: "Instrument Sans", .traits: semibold])
            return UIFontMetrics(forTextStyle: style).scaledFont(for: UIFont(descriptor: descriptor, size: size))
        }
        let bar = UINavigationBar.appearance()
        bar.largeTitleTextAttributes = [.font: font(30, .largeTitle), .kern: -0.75]
        bar.titleTextAttributes = [.font: font(17, .headline)]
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
