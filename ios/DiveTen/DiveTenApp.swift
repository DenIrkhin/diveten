import DiveTenKit
import Foundation
import SwiftUI
import os

@main
struct DiveTenApp: App {
    @State private var model: AppModel

    init() {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        Log.lifecycle.notice("launch: version \(version, privacy: .public) build \(build, privacy: .public)")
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
