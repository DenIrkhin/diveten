import DeclaredAgeRange
import DiveTenKit
import StoreKit
import SwiftUI

/// The welcome page while there is no token (sample-data mode keeps one in memory), else the four
/// tabs in the web app's order and Rechercher, the tab bar's search tab. Réglages opens from the gear
/// at the top right of each tab's first screen (`SettingsButton`).
/// Each return to the foreground tells the model (days of use); when the model asks for a rating,
/// Apple's prompt shows `ReviewPrompt.delay` later.
struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.requestReview) private var requestReview
    @Environment(\.requestAgeRange) private var requestAgeRange
    @AppStorage("language") private var language: LanguageChoice = .system
    /// The result a tap on the widget opens; with no token it waits for the sign-in.
    @State private var openedResult: OpenedResult?

    var body: some View {
        let t = AppText.of(language.lang)
        Group {
            if model.token == nil {
                SignInView(t: t)
            } else {
                MainTabs(t: t)
                    .sheet(item: $openedResult) { result in
                        ResultSheet(t: t, destination: result.destination)
                            .environment(model)
                    }
            }
        }
        .onOpenURL { url in
            if let link = ResultLink(url) { openedResult = OpenedResult(link) }
        }
        .onChange(of: [model.token ?? "", language.rawValue] + model.follows.ids, initial: true) {
            model.updateWidget(language: language)
        }
        .task {
            await checkAge()
        }
        .task(id: model.token) {
            await model.refreshInfo()
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active { model.appOpened() }
        }
        .task(id: model.reviewAsks) {
            await showReviewPrompt()
        }
        .reviewProofBackground(model)
        .announcementsProofBackground(model)
    }

    /// The launch's age check (`AgeCheck`), with Apple's age categories: under 13, 13-15, 16-17, 18 or
    /// older. Apple says where a law applies from iOS 26.2.
    private func checkAge() async {
        guard #available(iOS 26.2, *) else { return }
        await model.ageCheck.run {
            try await AgeRangeService.shared.isEligibleForAgeFeatures
        } request: {
            _ = try await requestAgeRange(ageGates: 13, 16, 18)
        }
    }

    /// Apple's rating prompt, `ReviewPrompt.delay` after the model asked, so it never covers the tap
    /// that caused it; not once the welcome page or the sample data shows.
    private func showReviewPrompt() async {
        guard model.reviewAsks > 0 else { return }
        do {
            try await Task.sleep(for: ReviewPrompt.delay)
        } catch {
            return
        }
        guard model.token != nil, !model.isSampleMode else { return }
        #if DEBUG
        if model.isUITesting {
            model.uiTestReviewPrompts += 1
            guard model.uiTestShowsReviewPrompt else { return }
        }
        #endif
        requestReview()
    }
}

/// The screen a widget tap opens; its own `id` so a second tap on the same result shows it again.
private struct OpenedResult: Identifiable {
    let id = UUID()
    let destination: Destination

    init(_ link: ResultLink) {
        switch link {
        case .entry(let slug, let event, let entry):
            destination = .entry(slug: slug, event: event, entry: entry)
        case .event(let slug, let event):
            destination = .event(slug: slug, event: event)
        }
    }
}

/// The result a widget tap opens, in a sheet over the tabs, with its own navigation.
private struct ResultSheet: View {
    @Environment(\.dismiss) private var dismiss
    let t: AppText
    let destination: Destination

    var body: some View {
        DestinationStack {
            DestinationView(t: t, destination: destination)
                .destinations(t)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(t(.close)) { dismiss() }
                            .accessibilityIdentifier("result.close")
                    }
                }
        }
    }
}

/// The tabs, in the tab bar's order.
enum RootTab: Hashable {
    case meets, calendar, athletes, clubs, search
}

/// The four tabs and Rechercher: a sidebar on iPad, the bottom tab bar on iPhone. Signing out drops
/// this view, so the next sign-in starts on Compétitions as before. Athlètes' "Rechercher" button
/// selects Rechercher and asks it to open its field (`searchRequest`).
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
        // iPad: the tabs in a sidebar at the leading edge from launch; iPadOS's sidebar button folds
        // it into a bar at the top. iPhone, and an iPad window too narrow for it: the bottom tab bar.
        .tabViewStyle(.sidebarAdaptable)
        .defaultAdaptableTabBarPlacement(.sidebar)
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
        .reviewProofValue(model)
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

private extension View {
    /// UI tests read the rating prompt's counts (Debug only). A toolbar button's accessibility
    /// value does not surface to UI tests (proven by GEAR logs), so the counts also ride on an
    /// invisible 1pt text in the root background (`settings.reviewProof`), read by `RatingTests`.
    @ViewBuilder
    func reviewProofValue(_ model: AppModel) -> some View {
        #if DEBUG
        accessibilityValue(model.uiTestReviewProof)
        #else
        self
        #endif
    }

    /// UI tests read what VoiceOver was asked to say (Debug `-ui-testing` runs only), as
    /// `remote.loads` in `RemoteContent`: on an invisible 1pt text, one announcement after the other.
    @ViewBuilder
    func announcementsProofBackground(_ model: AppModel) -> some View {
        #if DEBUG
        background {
            if model.isUITesting {
                Text(verbatim: "announced: \(model.uiTestAnnouncements.joined(separator: " | "))")
                    .font(.system(size: 1))
                    .foregroundStyle(.clear)
                    .frame(width: 1, height: 1)
                    .accessibilityIdentifier("announcements")
            }
        }
        #else
        self
        #endif
    }

    @ViewBuilder
    func reviewProofBackground(_ model: AppModel) -> some View {
        #if DEBUG
        background {
            Text(model.uiTestReviewProof)
                .font(.system(size: 1))
                .foregroundStyle(.clear)
                .frame(width: 1, height: 1)
                .accessibilityIdentifier("settings.reviewProof")
                .accessibilityValue(model.uiTestReviewProof)
        }
        #else
        self
        #endif
    }
}
