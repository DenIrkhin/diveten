import DiveTenKit
import Foundation
import SwiftUI

/// Réglages (`worker/app/render.ts:1215-1257`), in the web Settings page's order with the account
/// after the language: language, the signed-in email with Sign out (in sample-data mode, Quitter les
/// données d'exemple instead), the followed divers with Unfollow, the offline note, the data
/// sources, the privacy note with the privacy policy link, and the support link.
struct SettingsTab: View {
    @Environment(AppModel.self) private var model
    @AppStorage("language") private var language: LanguageChoice = .system
    private let t: AppText
    @State private var attempt = 0

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(t(.language)) {
                    Picker(t(.language), selection: $language) {
                        Text(t(.languageSystem)).tag(LanguageChoice.system)
                        Text(verbatim: "Français").tag(LanguageChoice.fr)
                        Text(verbatim: "English").tag(LanguageChoice.en)
                    }
                    .pickerStyle(.segmented)
                    .controlSize(.large)
                    .accessibilityIdentifier("settings.language")
                }
                if model.isSampleMode {
                    Section(t(.sampleData)) {
                        Button(t(.sampleLeave)) { model.leaveSampleMode() }
                            .accessibilityIdentifier("settings.leaveSample")
                    }
                } else {
                    Section(t(.signedInAs)) {
                        Text(model.info?.signedInAs ?? "—")
                            .accessibilityIdentifier("settings.email")
                        Button(t(.signOut), role: .destructive) {
                            Task { await model.signOut() }
                        }
                        .accessibilityIdentifier("settings.signOut")
                    }
                }
                Section(t(.followedDivers)) {
                    if model.follows.ids.isEmpty || model.followedShowsNone {
                        Text(t(.noFollowed))
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("settings.noFollowed")
                    } else {
                        FetchRows(t: t, fetch: model.followed, retry: { attempt += 1 }) { reply in
                            ForEach(model.shownFollowed(reply), id: \.athlete.id) { item in
                                FollowedDiverRow(t: t, athlete: item.athlete)
                            }
                        }
                    }
                }
                Section(t(.offline)) {
                    Text(t(.offlineNote))
                }
                Section(t(.dataSources)) {
                    ForEach(AppText.sourcePages, id: \.self) { page in
                        if let url = URL(string: page) {
                            Link(Self.label(url), destination: url)
                        }
                    }
                }
                Section(t(.privacy)) {
                    Text(t(.privacyNotice))
                    Link(t(.privacyPolicy), destination: AppModel.siteURL.appending(path: "privacy"))
                        .accessibilityIdentifier("settings.privacyPolicy")
                }
                Section {
                    Link(t(.support), destination: AppModel.siteURL.appending(path: "support"))
                        .accessibilityIdentifier("settings.support")
                }
            }
            .navigationTitle(t(.settings))
            .task(id: "\(model.follows.ids.joined(separator: ","))|\(model.token ?? "")|\(attempt)") {
                await model.refreshFollowed()
            }
        }
    }

    /// Host and path without the last slash, as the web Settings page shows a source.
    private static func label(_ url: URL) -> String {
        var path = url.path()
        if path.hasSuffix("/") { path.removeLast() }
        return (url.host() ?? "") + path
    }
}

/// A followed diver's name and Unfollow.
private struct FollowedDiverRow: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let athlete: AthleteRef

    init(t: AppText, athlete: AthleteRef) {
        self.t = t
        self.athlete = athlete
    }

    var body: some View {
        HStack {
            Text(athlete.name)
            Spacer()
            Button(t(.unfollow)) { model.unfollow(athlete.id) }
                .buttonStyle(.borderless)
                .frame(minHeight: 44)
                .accessibilityLabel(Text(verbatim: "\(t(.unfollow)) \(athlete.name)"))
                .accessibilityIdentifier("settings.unfollow")
        }
    }
}
