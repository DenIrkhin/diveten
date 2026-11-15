import DiveTenKit
import Foundation
import SwiftUI

/// Réglages, in the web Settings page's order: language, the signed-in email with Sign out, the
/// data sources and the privacy note.
struct SettingsTab: View {
    @Environment(AppModel.self) private var model
    @AppStorage("language") private var language: LanguageChoice = .system
    private let t: AppText

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(t.language) {
                    Picker(t.language, selection: $language) {
                        Text(t.languageSystem).tag(LanguageChoice.system)
                        Text(verbatim: "Français").tag(LanguageChoice.fr)
                        Text(verbatim: "English").tag(LanguageChoice.en)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("settings.language")
                }
                Section(t.signedInAs) {
                    Text(model.info?.signedInAs ?? "—")
                        .accessibilityIdentifier("settings.email")
                    Button(t.signOut, role: .destructive) {
                        Task { await model.signOut() }
                    }
                    .accessibilityIdentifier("settings.signOut")
                }
                Section(t.dataSources) {
                    ForEach(AppText.sourcePages, id: \.self) { page in
                        if let url = URL(string: page) {
                            Link(Self.label(url), destination: url)
                        }
                    }
                }
                Section(t.privacy) {
                    Text(t.privacyNotice)
                }
            }
            .navigationTitle(t.settings)
        }
    }

    /// Host and path without the last slash, as the web Settings page shows a source.
    private static func label(_ url: URL) -> String {
        var path = url.path()
        if path.hasSuffix("/") { path.removeLast() }
        return (url.host() ?? "") + path
    }
}
