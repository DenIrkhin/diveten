import DiveTenKit
import Foundation
import SwiftUI

/// Réglages, in a sheet from the gear at the top right of each tab (`SettingsButton`), in the web
/// Settings page's order with the account after the language (`renderSettingsPage`):
/// language, the province (only for an account the server lets pick one), the signed-in email with Sign out (in sample-data mode, Quitter les données d'exemple
/// instead), the followed divers and clubs with Unfollow, the offline note, the data sources, the privacy note
/// with the privacy policy link, the support link, and Rate DiveTen, which opens the App Store's
/// page to write a review. Close returns to the tab. Sign out asks first,
/// in a dialog that says what the device forgets.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @AppStorage("language") private var language: LanguageChoice = .system
    @Environment(\.dismiss) private var dismiss
    private let t: AppText
    @State private var attempt = 0
    @State private var confirmsSignOut = false

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker(t(.language), selection: $language) {
                        Text(t(.languageSystem)).tag(LanguageChoice.system)
                        Text(verbatim: "Français").tag(LanguageChoice.fr)
                        Text(verbatim: "English").tag(LanguageChoice.en)
                    }
                    .pickerStyle(.segmented)
                    .controlSize(.large)
                    .accessibilityIdentifier("settings.language")
                } header: {
                    SectionTitle(text: t(.language))
                }
                .surfaceRow()
                if model.provinces.count > 1 {
                    Section {
                        Picker(t(.province), selection: Binding(get: { model.province }, set: { model.choose($0) })) {
                            ForEach(model.provinces, id: \.self) { province in
                                Text(province.name(lang: t.lang)).tag(province)
                            }
                        }
                        .tint(Theme.Palette.brand)
                        .accessibilityIdentifier("settings.province")
                    }
                    .surfaceRow()
                }
                if model.isSampleMode {
                    Section {
                        Button(t(.sampleLeave)) { model.leaveSampleMode() }
                            .foregroundStyle(Theme.Palette.brand)
                            .accessibilityIdentifier("settings.leaveSample")
                    } header: {
                        SectionTitle(text: t(.sampleData))
                    }
                    .surfaceRow()
                } else if !model.isOpen {
                    // An open site has no account to show or leave.
                    Section {
                        if let info = model.info {
                            if let email = info.signedInAs {
                                Text(email)
                                    .accessibilityIdentifier("settings.email")
                            }
                        } else {
                            // While /api/v1/info answers. It asks again each time Réglages opens
                            // after a failed try, such as an offline launch.
                            ProgressView()
                                .controlSize(.small)
                                .tint(Theme.Palette.brand)
                                .accessibilityLabel(t(.loading))
                                .accessibilityIdentifier("settings.emailLoading")
                                .task { await model.refreshInfo() }
                        }
                        Button(role: .destructive) {
                            confirmsSignOut = true
                        } label: {
                            Text(t(.signOut))
                                .foregroundStyle(Theme.Palette.danger)
                        }
                        .accessibilityIdentifier("settings.signOut")
                        .confirmationDialog(t(.signOut), isPresented: $confirmsSignOut, titleVisibility: .hidden) {
                            Button(t(.signOut), role: .destructive) { model.signOut() }
                                .accessibilityIdentifier("settings.signOutConfirm")
                            // iOS 26 and later never show a cancel-role button in this dialog (a tap outside
                            // cancels), so Annuler is an ordinary button; the cancel-role one keeps the tap
                            // outside and VoiceOver's escape.
                            Button(t(.cancel)) {}
                                .accessibilityIdentifier("settings.signOutCancel")
                            Button(t(.cancel), role: .cancel) {}
                        } message: {
                            Text(t(.signOutConfirm))
                        }
                    } header: {
                        SectionTitle(text: t(.signedInAs))
                    }
                    .surfaceRow()
                }
                Section {
                    if model.follows.ids.isEmpty || model.followedShowsNone {
                        Text(t(.noFollowed))
                            .foregroundStyle(Theme.Palette.textSecondary)
                            .accessibilityIdentifier("settings.noFollowed")
                    } else {
                        FetchRows(t: t, fetch: model.followed, retry: { attempt += 1 }) { reply in
                            ForEach(model.shownFollowed(reply), id: \.athlete.id) { item in
                                FollowedNameRow(t: t, name: item.athlete.name, identifier: "settings.unfollow") {
                                    model.unfollow(item.athlete.id)
                                }
                            }
                        }
                    }
                } header: {
                    SectionTitle(text: t(.followedDivers))
                }
                .surfaceRow()
                if model.showsFollowedClubs {
                    Section {
                        FetchRows(t: t, fetch: model.clubList, retry: { attempt += 1 }) { reply in
                            ForEach(model.shownClubs(reply), id: \.id) { club in
                                FollowedNameRow(t: t, name: club.name, identifier: "settings.unfollowClub") {
                                    model.unfollowClub(club.id)
                                }
                            }
                        }
                    } header: {
                        SectionTitle(text: t(.followedClubs))
                    }
                    .surfaceRow()
                }
                Section {
                    Text(t(.offlineNote))
                } header: {
                    SectionTitle(text: t(.offline))
                }
                .surfaceRow()
                Section {
                    ForEach(AppText.sourcePages, id: \.self) { page in
                        if let url = URL(string: page) {
                            Link(Self.label(url), destination: url)
                                .foregroundStyle(Theme.Palette.brand)
                        }
                    }
                } header: {
                    SectionTitle(text: t(.dataSources))
                }
                .surfaceRow()
                Section {
                    Text(t(.privacyNotice))
                    Link(t(.privacyPolicy), destination: Site.url.appending(path: "privacy"))
                        .foregroundStyle(Theme.Palette.brand)
                        .accessibilityIdentifier("settings.privacyPolicy")
                } header: {
                    SectionTitle(text: t(.privacy))
                }
                .surfaceRow()
                Section {
                    Link(t(.support), destination: Site.url.appending(path: "support"))
                        .foregroundStyle(Theme.Palette.brand)
                        .accessibilityIdentifier("settings.support")
                    RateRow(t: t)
                }
                .surfaceRow()
            }
            .themedList()
            .navigationTitle(t(.settings))
            .toolbarTitleDisplayMode(.inlineLarge)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(role: .close) { dismiss() }
                        .accessibilityIdentifier("settings.close")
                }
            }
            .task(id: "\(model.followsStamp)|\(model.token ?? "")|\(attempt)") {
                await model.refreshFollowed(saying: t)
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

/// A followed diver's or club's name and Unfollow.
private struct FollowedNameRow: View {
    let t: AppText
    let name: String
    let identifier: String
    let unfollow: () -> Void

    var body: some View {
        HStack {
            Text(name)
            Spacer()
            Button(t(.unfollow), action: unfollow)
                .buttonStyle(.borderless)
                .frame(minHeight: 44)
                .accessibilityLabel(Text(verbatim: "\(t(.unfollow)) \(name)"))
                .foregroundStyle(Theme.Palette.brand)
                .accessibilityIdentifier(identifier)
        }
    }
}

/// "Rate DiveTen": opens the App Store's page to write a review of the app. It never shows Apple's
/// rating prompt (`RootView`).
private struct RateRow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    private let t: AppText

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        Button(t(.rateApp)) {
            #if DEBUG
            // UI tests check the URL the row would open; they never open the App Store.
            if model.isUITesting {
                model.uiTestOpenedURL = AppModel.reviewPageURL.absoluteString
                return
            }
            #endif
            openURL(AppModel.reviewPageURL)
        }
        .foregroundStyle(Theme.Palette.brand)
        .accessibilityIdentifier("settings.rate")
        .openedURLProofValue(model)
    }
}

private extension View {
    /// UI tests read the URL "Rate DiveTen" would open through its accessibility value (Debug only).
    @ViewBuilder
    func openedURLProofValue(_ model: AppModel) -> some View {
        #if DEBUG
        accessibilityValue(model.uiTestOpenedURLProof)
        #else
        self
        #endif
    }
}
