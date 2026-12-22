import AuthenticationServices
import DiveTenKit
import SwiftUI

/// A screen a row opens. Each tab's `DestinationStack` shows these through `destinations(_:)`, and a
/// tap on the widget opens one in a sheet.
enum Destination: Hashable {
    case meet(slug: String)
    case event(slug: String, event: Int)
    case entry(slug: String, event: Int, entry: Int)
    case dive(code: String, athletes: [String])
    case athlete(id: String)
    case personalBests(athlete: String)
    case place(athlete: String, slug: String, event: Int, entry: Int)
    case comparePick(athlete: String, name: String)
    case compare(athlete: String, other: String)
    case club(id: String)
    case rankings
}

/// A navigation stack whose screens can also open a screen from a button (`stackPath`), for a
/// row that leads to two places: a list opens every `NavigationLink` of a row on one tap.
struct DestinationStack<Root: View>: View {
    @State private var path = NavigationPath()
    @ViewBuilder let root: Root

    var body: some View {
        NavigationStack(path: $path) { root }
            .environment(\.stackPath, $path)
    }
}

extension EnvironmentValues {
    /// The screens open in the `DestinationStack` around this view; a `Destination` added opens on top.
    @Entry var stackPath: Binding<NavigationPath> = .constant(NavigationPath())
}

extension View {
    /// The screens a row of any tab can open.
    func destinations(_ t: AppText) -> some View {
        navigationDestination(for: Destination.self) { destination in
            DestinationView(t: t, destination: destination)
        }
    }
}

/// One destination's screen.
struct DestinationView: View {
    let t: AppText
    let destination: Destination

    var body: some View {
        switch destination {
        case .meet(let slug):
            MeetView(t: t, slug: slug)
        case .event(let slug, let event):
            EventView(t: t, slug: slug, ordinal: event)
        case .entry(let slug, let event, let entry):
            EntryView(t: t, slug: slug, event: event, entry: entry)
        case .dive(let code, let athletes):
            DiveView(t: t, code: code, athletes: athletes)
        case .athlete(let id):
            AthleteView(t: t, id: id)
        case .personalBests(let id):
            PersonalBestsView(t: t, id: id)
        case .place(let athlete, let slug, let event, let entry):
            PlaceView(t: t, athlete: athlete, slug: slug, event: event, entry: entry)
        case .comparePick(let id, let name):
            ComparePickView(t: t, id: id, name: name)
        case .compare(let id, let other):
            CompareView(t: t, id: id, other: other)
        case .club(let id):
            ClubView(t: t, id: id)
        case .rankings:
            RankingsView(t: t)
        }
    }
}

/// A list row that picks one of several values from a menu: the system's menu picker. At the
/// accessibility text sizes that picker's row cuts its title and value off, so there the title stands
/// over the value and the row grows with both.
struct MenuPicker<Value: Hashable, Options: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    /// The selected value's words.
    let value: String
    @Binding var selection: Value
    @ViewBuilder let options: Options

    var body: some View {
        if typeSize.isAccessibilitySize {
            Menu {
                Picker(title, selection: $selection) { options }
            } label: {
                HStack(spacing: Theme.Space.s) {
                    VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                        Text(title)
                            .foregroundStyle(Theme.Palette.textPrimary)
                        Text(value)
                            .foregroundStyle(Theme.Palette.brand)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.up.chevron.down")
                        .imageScale(.small)
                        .foregroundStyle(Theme.Palette.brand)
                        .accessibilityHidden(true)
                }
                .contentShape(.rect)
            }
        } else {
            Picker(title, selection: $selection) { options }
                .pickerStyle(.menu)
        }
    }
}

/// An entry's place as the web's rank badge (`worker/app/render.ts:197-214`): for 1 to 3 the rank on
/// a disc in the medal's colour and ring, the printed rank with V for a visitor, HC for an exhibition
/// entry. VoiceOver hears "Rang 1", "Rang 2, Visiteur" for a visitor, and "Hors concours" for an
/// exhibition entry.
struct RankText: View {
    let t: AppText
    let rank: Int?
    let status: EntryStatus
    @ScaledMetric(relativeTo: .subheadline) var badgeSize: CGFloat = 30

    var body: some View {
        if status == .exhibition {
            Text(t(.exhibition))
                .font(Theme.TypeScale.tag)
                .foregroundStyle(Theme.Palette.textSecondary)
                .accessibilityLabel(t(.exhibitionTitle))
        } else if let rank {
            HStack(spacing: Theme.Space.xs) {
                if status != .visitor, (1...3).contains(rank) {
                    let medal = Theme.Palette.medal(rank)
                    Text(verbatim: "\(rank)")
                        .font(Theme.TypeScale.badge)
                        .foregroundStyle(Theme.Palette.onMedal)
                        .padding(.horizontal, Theme.Space.xs)
                        .frame(minWidth: badgeSize, minHeight: badgeSize)
                        .background(medal.fill, in: Capsule())
                        .overlay(Capsule().strokeBorder(medal.ring, lineWidth: 1.5))
                } else {
                    Text(verbatim: "\(rank)")
                        .font(Theme.TypeScale.badge)
                        .padding(.horizontal, Theme.Space.xs)
                        .frame(minWidth: badgeSize, minHeight: badgeSize)
                        .background(Theme.Palette.surfaceRaised, in: Capsule())
                }
                if status == .visitor {
                    Text(t(.visitor))
                        .font(Theme.TypeScale.tag)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: spokenRank(rank)))
        }
    }

    /// What VoiceOver reads for a ranked or visitor entry: "Rang 1", "Rang 2, Visiteur".
    private func spokenRank(_ rank: Int) -> String {
        let words = "\(t(.scoreRank)) \(rank)"
        return status == .visitor ? "\(words), \(t(.visitorTitle))" : words
    }
}

/// A row's total: the number alone on screen, read by VoiceOver as "Total 78.20".
struct TotalText: View {
    let t: AppText
    let total: Double

    var body: some View {
        Text(t.points(total))
            .font(Theme.TypeScale.points)
            .accessibilityLabel(Text(verbatim: "\(t(.colTotal)) \(t.points(total))"))
    }
}

/// The rank badge, then the total: the line under a row's name or event label at the
/// accessibility text sizes, where they no longer fit beside it. The total keeps one line and
/// shrinks to fit, so it never breaks inside the number.
struct RankAndTotal: View {
    let t: AppText
    let rank: Int?
    let status: EntryStatus
    let total: Double

    var body: some View {
        HStack(alignment: .center, spacing: Theme.Space.m) {
            RankText(t: t, rank: rank, status: status)
            TotalText(t: t, total: total)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
        }
    }
}

/// The line under a ranking or a diver's results that spells out the tags its rows show, as the
/// website's `rankLegend` in `worker/app/render.ts`: exhibition entries first, then visitors, whose
/// V shows only with a rank (`RankText`). In French: "HC — Hors concours · V — Visiteur".
struct RankLegend: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .font(Theme.TypeScale.note)
            .foregroundStyle(Theme.Palette.textSecondary)
    }

    /// The legend for rows with these ranks and statuses; `nil` when no row shows HC or V.
    static func line(_ rows: [(rank: Int?, status: EntryStatus)], t: AppText) -> String? {
        var parts: [String] = []
        if rows.contains(where: { $0.status == .exhibition }) {
            parts.append("\(t(.exhibition)) — \(t(.exhibitionTitle))")
        }
        if rows.contains(where: { $0.status == .visitor && $0.rank != nil }) {
            parts.append("\(t(.visitor)) — \(t(.visitorTitle))")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

/// A club's name; it opens the club's page when the club is known.
struct ClubLink: View {
    let name: String
    let id: String?

    var body: some View {
        if let id {
            NavigationLink(value: Destination.club(id: id)) {
                Label(name, systemImage: "building.2")
            }
            .accessibilityIdentifier("club.link")
        } else {
            Label(name, systemImage: "building.2")
        }
    }
}

/// "Affiché hors ligne, mis à jour le …" above a reply that came from the device.
struct SavedCopyLine: View {
    let t: AppText
    let saved: SavedCopy

    var body: some View {
        Label {
            Text(t(.savedCopy, ["date": t.dateTime(saved.savedAt)]))
                .accessibilityIdentifier("offline.banner")
        } icon: {
            Image(systemName: "wifi.slash")
                .foregroundStyle(Theme.Palette.warning)
                .accessibilityHidden(true)
        }
        .font(Theme.TypeScale.note)
    }
}

/// A reply's error: the sentence, with Se connecter for a sign-in error, else Réessayer, right under it.
struct ErrorView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    private let t: AppText
    private let error: APIError
    private let retry: () -> Void

    init(t: AppText, error: APIError, retry: @escaping () -> Void) {
        self.t = t
        self.error = error
        self.retry = retry
    }

    var body: some View {
        ContentUnavailableView {
            Label {
                Text(error.message(t.lang))
            } icon: {
                Image(systemName: "exclamationmark.triangle")
                    .foregroundStyle(Theme.Palette.warning)
            }
        } actions: {
            if error == .signInNeeded {
                Button {
                    // Copied out of the environment before the task starts, as Swift 6 asks.
                    let session = webAuthenticationSession
                    Task { await model.signIn(with: session) }
                } label: {
                    Text(t(.signIn))
                        .foregroundStyle(Theme.Palette.onFill)
                }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(model.isSigningIn)
                    .accessibilityIdentifier("load.signIn")
            } else {
                Button(t(.retry), action: retry)
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .accessibilityIdentifier("load.retry")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("load.error")
    }
}

/// A reply shown as rows of a list: a spinner row, then the saved-copy line and the rows, or the
/// error with Se connecter or Réessayer. The caller runs the load.
struct FetchRows<Value: Sendable, Content: View>: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    private let t: AppText
    private let fetch: Fetch<Value>
    private let retry: () -> Void
    private let content: (Value) -> Content

    init(
        t: AppText, fetch: Fetch<Value>, retry: @escaping () -> Void,
        @ViewBuilder content: @escaping (Value) -> Content
    ) {
        self.t = t
        self.fetch = fetch
        self.retry = retry
        self.content = content
    }

    var body: some View {
        switch fetch {
        case .loading:
            ProgressView(t(.loading))
                .tint(Theme.Palette.brand)
        case .loaded(let value, let saved):
            if let saved {
                SavedCopyLine(t: t, saved: saved)
            }
            content(value)
        case .failed(let error):
            Text(error.message(t.lang))
                .foregroundStyle(Theme.Palette.textSecondary)
                .accessibilityIdentifier("load.error")
            if error == .signInNeeded {
                Button(t(.signIn)) {
                    let session = webAuthenticationSession
                    Task { await model.signIn(with: session) }
                }
                    .frame(minHeight: 44)
                    .foregroundStyle(Theme.Palette.brand)
                    .disabled(model.isSigningIn)
                    .accessibilityIdentifier("load.signIn")
            } else {
                Button(t(.retry), action: retry)
                    .frame(minHeight: 44)
                    .foregroundStyle(Theme.Palette.brand)
                    .accessibilityIdentifier("load.retry")
            }
        }
    }
}
