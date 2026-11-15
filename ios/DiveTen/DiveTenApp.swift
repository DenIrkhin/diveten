import Foundation
import SwiftUI

@main
struct DiveTenApp: App {
    @State private var model: AppModel

    init() {
        #if DEBUG
        // UI tests pass -ui-testing: each run starts with no saved settings.
        if ProcessInfo.processInfo.arguments.contains("-ui-testing"),
            let domain = Bundle.main.bundleIdentifier
        {
            UserDefaults.standard.removePersistentDomain(forName: domain)
        }
        #endif
        _model = State(initialValue: AppModel())
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
        }
    }
}
