import SwiftUI

/// The welcome page while there is no token (sample-data mode keeps one in memory),
/// else the five tabs in the web app's order.
struct RootView: View {
    @Environment(AppModel.self) private var model
    @AppStorage("language") private var language: LanguageChoice = .system

    var body: some View {
        let t = AppText.of(language.lang)
        Group {
            if model.token == nil {
                SignInView(t: t)
            } else {
                TabView {
                    Tab(t(.meets), systemImage: "trophy") {
                        MeetsTab(t: t).modifier(SampleLabel(t: t))
                    }
                    .accessibilityIdentifier("tab.meets")
                    Tab(t(.calendar), systemImage: "calendar") {
                        CalendarTab(t: t).modifier(SampleLabel(t: t))
                    }
                    .accessibilityIdentifier("tab.calendar")
                    Tab(t(.athletes), systemImage: "person.2") {
                        AthletesTab(t: t).modifier(SampleLabel(t: t))
                    }
                    .accessibilityIdentifier("tab.athletes")
                    Tab(t(.clubs), systemImage: "building.2") {
                        ClubsTab(t: t).modifier(SampleLabel(t: t))
                    }
                    .accessibilityIdentifier("tab.clubs")
                    Tab(t(.settings), systemImage: "gearshape") {
                        SettingsTab(t: t).modifier(SampleLabel(t: t))
                    }
                    .accessibilityIdentifier("tab.settings")
                }
            }
        }
        .task(id: model.token) {
            await model.refreshInfo()
        }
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
