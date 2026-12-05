import SwiftUI

/// The welcome page while there is no token (sample-data mode keeps one in memory), else the four
/// tabs in the web app's order and Rechercher, the tab bar's search tab. Réglages opens from the gear
/// at the top right of each tab's first screen (`SettingsButton`).
struct RootView: View {
    @Environment(AppModel.self) private var model
    @AppStorage("language") private var language: LanguageChoice = .system

    var body: some View {
        let t = AppText.of(language.lang)
        Group {
            if model.token == nil {
                SignInView(t: t)
            } else {
                MainTabs(t: t)
            }
        }
        .task(id: model.token) {
            await model.refreshInfo()
        }
    }
}

/// The tabs, in the tab bar's order.
enum RootTab: Hashable {
    case meets, calendar, athletes, clubs, search
}

/// The four tabs and Rechercher. Signing out drops this view, so the next sign-in starts on
/// Compétitions as before. Athlètes' "Rechercher" button selects Rechercher and asks it to open its
/// field (`searchRequest`).
private struct MainTabs: View {
    let t: AppText
    @State private var selection: RootTab = .meets
    @State private var searchRequest = 0

    var body: some View {
        TabView(selection: $selection) {
            Tab(t(.meets), systemImage: "trophy", value: RootTab.meets) {
                MeetsTab(t: t).modifier(SampleLabel(t: t))
            }
            .accessibilityIdentifier("tab.meets")
            Tab(t(.calendar), systemImage: "calendar", value: RootTab.calendar) {
                CalendarTab(t: t).modifier(SampleLabel(t: t))
            }
            .accessibilityIdentifier("tab.calendar")
            Tab(t(.athletes), systemImage: "person.2", value: RootTab.athletes) {
                AthletesTab(t: t) {
                    selection = .search
                    searchRequest += 1
                }
                .modifier(SampleLabel(t: t))
            }
            .accessibilityIdentifier("tab.athletes")
            Tab(t(.clubs), systemImage: "building.2", value: RootTab.clubs) {
                ClubsTab(t: t).modifier(SampleLabel(t: t))
            }
            .accessibilityIdentifier("tab.clubs")
            Tab(t(.search), systemImage: "magnifyingglass", value: RootTab.search, role: .search) {
                SearchTab(t: t, searchRequest: searchRequest).modifier(SampleLabel(t: t))
            }
            .accessibilityIdentifier("tab.search")
        }
        // One tap on Rechercher opens its field at the bottom, with the keyboard.
        .tabViewSearchActivation(.searchTabSelection)
    }
}

/// "Données d'exemple" at the bottom of a tab while sample-data mode is on, so nobody takes the
/// sample replies for real results. At the bottom, the iPad's floating tab strip cannot cover it.
private struct SampleLabel: ViewModifier {
    @Environment(AppModel.self) private var model
    let t: AppText

    func body(content: Content) -> some View {
        content.safeAreaInset(edge: .bottom, spacing: 0) {
            if model.isSampleMode {
                Label(t(.sampleData), systemImage: "testtube.2")
                    .font(Theme.TypeScale.note.bold())
                    .foregroundStyle(Theme.Palette.warning)
                    .padding(.horizontal, Theme.Space.m)
                    .padding(.vertical, Theme.Space.xs + Theme.Space.xxs)
                    .background(Theme.Palette.warningSurface, in: Capsule())
                    .padding(.bottom, Theme.Space.xs)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("sample.label")
            }
        }
    }
}

/// The gear at the top right of each tab's first screen, as App Store's account button: it opens
/// Réglages in a sheet.
struct SettingsButton: View {
    @Environment(AppModel.self) private var model
    let t: AppText
    @State private var isShown = false

    var body: some View {
        Button {
            isShown = true
        } label: {
            Label(t(.settings), systemImage: "gearshape")
        }
        .accessibilityIdentifier("settings.open")
        .sheet(isPresented: $isShown) {
            SettingsView(t: t)
                .modifier(SampleLabel(t: t))
                .environment(model)
        }
    }
}

extension View {
    /// Réglages' gear at the trailing end of the navigation bar.
    func settingsButton(_ t: AppText) -> some View {
        toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                SettingsButton(t: t)
            }
        }
    }
}
