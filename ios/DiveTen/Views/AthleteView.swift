import Charts
import DiveTenKit
import SwiftUI

/// A diver's page (`worker/app/render.ts:1107-1241`): the clubs, the meet count, and every result, by
/// meet (newest meet first, so the first result is the newest) or by board (each board's results,
/// `renderBoardView`). A row opens the diver's Personal Bests. The star at the top right follows or unfollows the diver
/// on this device. A result printed only in the final standings opens its event instead of its dives.
/// A merged id answers with the kept diver; when the device follows the merged id, it follows the
/// kept one instead.
/// When the results show HC or V, a legend under them spells the tags out, as under a ranking.
struct AthleteView: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let id: String

    init(t: AppText, id: String) {
        self.t = t
        self.id = id
    }

    var body: some View {
        RemoteContent(
            t: t, key: id, load: { [id] client in try await client.athlete(id: id) },
            onLoad: { (reply: AthleteReply) in
                let asked = id.lowercased()
                if reply.athlete.id != asked { model.applyMerges([asked: reply.athlete.id]) }
            }
        ) { reply in
            AthleteResults(t: t, reply: reply)
        }
    }
}

/// A meet's results on the diver's page.
private struct MeetResults {
    let meet: MeetRef
    var results: [AthleteResult]
}

/// A club in the diver's results.
private struct ClubRef: Hashable {
    let name: String
    let id: String?
}

private struct AthleteResults: View {
    private enum ResultsView: Hashable { case byMeet, byBoard }

    @Environment(AppModel.self) private var model
    let t: AppText
    let reply: AthleteReply
    @State private var layout: ResultsView = .byMeet

    init(t: AppText, reply: AthleteReply) {
        self.t = t
        self.reply = reply
    }

    var body: some View {
        let athlete = reply.athlete
        let meets = Self.byMeet(reply.results)
        List {
            Section {
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    Text(athlete.name)
                        .font(Theme.TypeScale.screenTitle)
                    Text(meets.count == 1 ? t(.meetCountSingle) : t(.meetCountPlural, ["count": "\(meets.count)"]))
                        .font(Theme.TypeScale.meta)
                        .foregroundStyle(Theme.Palette.onHeroSecondary)
                }
                .padding(.vertical, Theme.Space.s)
                .accessibilityElement(children: .combine)
                .heroRow()
                ForEach(Self.clubs(reply.results), id: \.name) { club in
                    ClubLink(name: club.name, id: club.id)
                }
                .surfaceRow()
                NavigationLink(value: Destination.personalBests(athlete: athlete.id)) {
                    Text(t(.personalBests))
                }
                .accessibilityIdentifier("athlete.personalBests")
                .surfaceRow()
                NavigationLink(value: Destination.comparePick(athlete: athlete.id, name: athlete.name)) {
                    Text(t(.compare))
                }
                .accessibilityIdentifier("athlete.compare")
                .surfaceRow()
                if let progress = reply.progress, !progress.isEmpty {
                    DisclosureGroup(t(.progress)) {
                        ForEach(Array(progress.enumerated()), id: \.offset) { _, series in
                            ProgressLine(t: t, series: series)
                        }
                    }
                    .accessibilityIdentifier("athlete.progress")
                    .surfaceRow()
                }
                Picker(t(.resultsView), selection: $layout) {
                    Text(t(.viewByMeet)).tag(ResultsView.byMeet)
                    Text(t(.viewByBoard)).tag(ResultsView.byBoard)
                }
                .pickerStyle(.segmented)
                .controlSize(.large)
                .accessibilityIdentifier("athlete.view")
                .surfaceRow()
            }
            switch layout {
            case .byMeet:
                ForEach(meets, id: \.meet.slug) { group in
                    Section {
                        NavigationLink(value: Destination.meet(slug: group.meet.slug)) {
                            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                                Text(group.meet.name)
                                    .font(Theme.TypeScale.rowTitle)
                                Text(t.dates(group.meet.startDate, group.meet.endDate))
                                    .font(Theme.TypeScale.meta)
                                    .foregroundStyle(Theme.Palette.textSecondary)
                            }
                            .accessibilityElement(children: .combine)
                        }
                        .accessibilityIdentifier("athlete.meet")
                        ForEach(Array(group.results.enumerated()), id: \.offset) { _, result in
                            NavigationLink(value: Self.destination(result)) {
                                ResultRow(t: t, result: result)
                            }
                            .accessibilityIdentifier("athlete.result")
                        }
                    }
                    .surfaceRow()
                }
            case .byBoard:
                ForEach(EventText.boards(reply.results), id: \.apparatus) { group in
                    Section {
                        ForEach(Array(group.results.enumerated()), id: \.offset) { _, result in
                            NavigationLink(value: Self.destination(result)) {
                                BoardResultRow(t: t, result: result)
                            }
                            .accessibilityIdentifier("athlete.boardResult")
                        }
                    } header: {
                        SectionTitle(text: EventText.board(group.apparatus, lang: t.lang))
                    }
                    .surfaceRow()
                }
            }
            if let legend = RankLegend.line(reply.results.map { (rank: $0.entry.rank, status: $0.entry.status) }, t: t) {
                Section {
                    RankLegend(text: legend)
                        .accessibilityIdentifier("athlete.legend")
                }
                .surfaceRow()
            }
            Section {
                Text(t(.privacyNoticeAthlete))
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.textSecondary)
                // Sample data names no real diver and no signed-in person: nothing to ask.
                if !model.isSampleMode {
                    RequestRows(
                        t: t, identifier: "athlete.hide", title: .hideAsk, note: .hideAskNote,
                        message: .hideAskMessage, received: .hideReceived, already: .hideAlready,
                        send: { [id = athlete.id] in try await $0.requestHide(athlete: id) })
                }
            }
            .surfaceRow()
        }
        .themedList()
        .accessibilityIdentifier("athlete.list")
        .navigationTitle(athlete.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                DiverFollowButton(t: t, id: athlete.id, name: athlete.name)
            }
        }
    }

    /// A result with dives opens them; one printed only in the final standings opens its event.
    private static func destination(_ result: AthleteResult) -> Destination {
        if result.entry.hasDives == false {
            return .event(slug: result.meet.slug, event: result.event.ordinal)
        }
        return .entry(slug: result.meet.slug, event: result.event.ordinal, entry: result.entry.ordinal)
    }

    /// Results grouped by meet in the reply's order, newest meet first (`render.ts:1231-1254`).
    private static func byMeet(_ results: [AthleteResult]) -> [MeetResults] {
        var groups: [MeetResults] = []
        for result in results {
            if let index = groups.firstIndex(where: { $0.meet.slug == result.meet.slug }) {
                groups[index].results.append(result)
            } else {
                groups.append(MeetResults(meet: result.meet, results: [result]))
            }
        }
        return groups
    }

    /// The distinct clubs of the results; a team's name is not a club (`render.ts:1210-1224`).
    private static func clubs(_ results: [AthleteResult]) -> [ClubRef] {
        var seen = Set<String>()
        var clubs: [ClubRef] = []
        for result in results where result.event.apparatus != "team" {
            guard let club = result.entry.club, seen.insert(club).inserted else { continue }
            clubs.append(ClubRef(name: club, id: result.entry.clubId))
        }
        return clubs
    }
}

/// One line of the progress chart: comparable totals over time. Each point says its meet, date and
/// total to VoiceOver; the first and last totals are also written under the chart. At the
/// accessibility text sizes the months do not fit under the chart, so only those two dates show.
private struct ProgressLine: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let t: AppText
    let series: ProgressSeries
    @ScaledMetric(relativeTo: .body) private var chartHeight: CGFloat = 140
    /// Room for the half of an axis number that stands above the chart, or below it with no months.
    @ScaledMetric(relativeTo: .caption2) private var axisNumberRoom: CGFloat = 6

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            Text("\(EventText.seriesLabel(series, lang: t.lang)) · \(t.diveCount(series.dives))")
                .font(Theme.TypeScale.rowTitle)
            Chart(Array(series.results.enumerated()), id: \.offset) { _, result in
                if let date = Self.day(result.meet.startDate) {
                    LineMark(x: .value(t(.colDates), date), y: .value(t(.scoreTotal), result.entry.total))
                        .accessibilityHidden(true)
                    PointMark(x: .value(t(.colDates), date), y: .value(t(.scoreTotal), result.entry.total))
                        .accessibilityLabel(
                            "\(result.meet.name), \(t.dates(result.meet.startDate, result.meet.endDate))"
                        )
                        .accessibilityValue(t.points(result.entry.total))
                }
            }
            .chartYScale(domain: .automatic(includesZero: false))
            .chartXAxis {
                if typeSize.isAccessibilitySize {
                    AxisMarks { _ in AxisGridLine() }
                } else {
                    AxisMarks()
                }
            }
            .environment(\.locale, t.locale)
            .foregroundStyle(Theme.Palette.brand)
            .frame(height: chartHeight)
            .padding(.top, axisNumberRoom)
            .padding(.bottom, typeSize.isAccessibilitySize ? axisNumberRoom : 0)
            if let first = series.results.first, let last = series.results.last {
                Text(verbatim: "\(line(first))\n\(line(last))")
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
        }
    }

    private func line(_ result: AthleteResult) -> String {
        "\(t.dates(result.meet.startDate, result.meet.endDate)) · \(t.points(result.entry.total))"
    }

    /// The local day of an ISO date ("2026-02-14").
    private static func day(_ iso: String?) -> Date? {
        let parts = (iso ?? "").split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Calendar(identifier: .gregorian).date(
            from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }
}

/// A diver's page's star.
private struct DiverFollowButton: View {
    @Environment(AppModel.self) private var model
    let t: AppText
    let id: String
    let name: String

    var body: some View {
        let following = model.follows.contains(id)
        FollowButton(t: t, name: name, following: following, identifier: "athlete.follow") {
            if following { model.unfollow(id) } else { model.follow(id) }
        }
    }
}

/// The star at the top right of a diver's or a club's page, as a Favourite button: outlined while
/// this device does not follow it, filled once it does. A tap follows or unfollows at once, with a
/// light haptic and the star filling or emptying. To VoiceOver it is a switch named Follow and the
/// name in both states, as the website's follow toggle (`worker/app/render.ts:194-216`), on once the
/// device follows. The plain style keeps the bar from redrawing it as a system bar button, so its
/// 44 pt frame holds. The star stays at the bar's default text size; at the accessibility sizes a
/// long press shows it, with the same words, in the large content viewer, as for the bar's own
/// buttons.
struct FollowButton: View {
    let t: AppText
    let name: String
    let following: Bool
    let identifier: String
    let toggle: () -> Void

    var body: some View {
        let title = "\(t(.follow)) \(name)"
        let symbol = following ? "star.fill" : "star"
        Button {
            withAnimation { toggle() }
        } label: {
            Image(systemName: symbol)
                .font(.body)
                .imageScale(.large)
                .dynamicTypeSize(...DynamicTypeSize.large)
                .foregroundStyle(Theme.Palette.brand)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityRepresentation {
            Toggle(isOn: Binding(get: { following }, set: { if $0 != following { withAnimation { toggle() } } })) {
                Text(verbatim: title)
            }
            .accessibilityIdentifier(identifier)
        }
        .accessibilityShowsLargeContentViewer {
            Label(title, systemImage: symbol)
        }
        .sensoryFeedback(.impact(weight: .light), trigger: following)
    }
}

/// One result: the event (with the team for a team event), the rank badge and the total. An
/// exhibition result is dimmed. At the accessibility text sizes the rank and total go on the line
/// under the event label.
private struct ResultRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let t: AppText
    let result: AthleteResult

    var body: some View {
        layout
            .foregroundStyle(
                result.entry.status == .exhibition ? Theme.Palette.textSecondary : Theme.Palette.textPrimary)
            .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var layout: some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                Text(eventLabel(t, result))
                RankAndTotal(t: t, rank: result.entry.rank, status: result.entry.status, total: result.entry.total)
            }
        } else {
            HStack(alignment: .center, spacing: Theme.Space.m) {
                Text(eventLabel(t, result))
                Spacer()
                RankText(t: t, rank: result.entry.rank, status: result.entry.status)
                TotalText(t: t, total: result.entry.total)
            }
        }
    }
}

/// The event label of a result, with the club for a team event.
private func eventLabel(_ t: AppText, _ result: AthleteResult) -> String {
    let event = t.event(result.event)
    guard result.event.apparatus == "team", let club = result.entry.club else { return event }
    return "\(event) · \(club)"
}

/// One result on a board: the meet and its dates, then the event, rank and total. An exhibition
/// result is dimmed. At the accessibility text sizes the rank and total go on the line under the
/// event label.
private struct BoardResultRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let t: AppText
    let result: AthleteResult

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            Text(result.meet.name)
                .font(Theme.TypeScale.rowTitle)
            Text(t.dates(result.meet.startDate, result.meet.endDate))
                .font(Theme.TypeScale.meta)
                .foregroundStyle(Theme.Palette.textSecondary)
            if typeSize.isAccessibilitySize {
                Text(eventLabel(t, result))
                RankAndTotal(t: t, rank: result.entry.rank, status: result.entry.status, total: result.entry.total)
            } else {
                HStack(alignment: .center, spacing: Theme.Space.m) {
                    Text(eventLabel(t, result))
                    Spacer()
                    RankText(t: t, rank: result.entry.rank, status: result.entry.status)
                    TotalText(t: t, total: result.entry.total)
                }
            }
        }
        .foregroundStyle(
            result.entry.status == .exhibition ? Theme.Palette.textSecondary : Theme.Palette.textPrimary)
        .accessibilityElement(children: .combine)
    }
}
