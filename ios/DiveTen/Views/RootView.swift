import SwiftUI

/// The five tabs in the web app's order, with the sign-in sheet over them when Access wants a login.
struct RootView: View {
    @Environment(AppModel.self) private var model
    @AppStorage("language") private var language: LanguageChoice = .system

    var body: some View {
        @Bindable var model = model
        let t = AppText.of(language.lang)
        TabView {
            Tab(t(.meets), systemImage: "trophy") {
                MeetsTab(t: t)
            }
            .accessibilityIdentifier("tab.meets")
            Tab(t(.calendar), systemImage: "calendar") {
                CalendarTab(t: t)
            }
            .accessibilityIdentifier("tab.calendar")
            Tab(t(.athletes), systemImage: "person.2") {
                AthletesTab(t: t)
            }
            .accessibilityIdentifier("tab.athletes")
            Tab(t(.clubs), systemImage: "building.2") {
                ClubsTab(t: t)
            }
            .accessibilityIdentifier("tab.clubs")
            Tab(t(.settings), systemImage: "gearshape") {
                SettingsTab(t: t)
            }
            .accessibilityIdentifier("tab.settings")
        }
        .sheet(isPresented: $model.isSignInShown) {
            SignInView(t: t)
                .environment(model)
        }
        .task(id: model.token) {
            await model.refreshInfo()
        }
    }
}
