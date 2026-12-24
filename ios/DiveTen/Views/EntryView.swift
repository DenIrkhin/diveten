import DiveTenKit
import SwiftUI

/// One entry's dives (`worker/app/render.ts:958-1131`). The header shows the divers (or the
/// team), the event, the final rank and total, the carried points and the struck-score note.
/// Below it: links to the divers and the club, then each dive with its code, its plain name under
/// it (`DiveNames`; none for a code World Aquatics' tables lack), DD, judges' scores (struck
/// through when they do not count), penalty, points, running total and rank after it. A dive row
/// opens what its code means (`DiveView`). The share button at the top right shares the result as
/// a picture (`ResultPicture`).
struct EntryView: View {
    let t: AppText
    let slug: String
    let event: Int
    let entry: Int

    var body: some View {
        RemoteContent(
            t: t, key: "\(slug)/\(event)/\(entry)",
            load: { [slug, event, entry] client in
                try await client.entry(meet: slug, event: event, entry: entry)
            }
        ) { reply in
            EntryDives(t: t, slug: slug, reply: reply)
        }
    }
}

private struct EntryDives: View {
    let t: AppText
    let slug: String
    let reply: EntryReply
    @State private var meet: MeetDetail? = nil

    var body: some View {
        let apparatus = reply.event.apparatus
        let team = apparatus == "team"
        // A dive not performed shows no scores, so it strikes none.
        let dropped = reply.dives.map {
            $0.performed ? Scores.dropped($0.scores, apparatus: apparatus) : Set<Int>()
        }
        let names = reply.entry.divers.map(\.name).joined(separator: " / ")
        List {
            Section {
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    Text(team ? (reply.entry.club ?? "") : names)
                        .font(Theme.TypeScale.screenTitle)
                    Text(t.event(reply.event))
                        .font(Theme.TypeScale.meta)
                        .foregroundStyle(Theme.Palette.onHeroSecondary)
                    Text(verbatim: "\(t(.finalRank, ["rank": rankText])) — \(t.points(reply.entry.total))")
                        .font(Theme.TypeScale.rowTitle)
                        .accessibilityLabel(
                            Text(verbatim: "\(t(.finalRank, ["rank": rankText])), \(t(.colTotal)) \(t.points(reply.entry.total))"))
                    if let carried = reply.entry.carriedTotal {
                        Text(t(.carried, ["points": t.points(carried)]))
                            .font(Theme.TypeScale.meta)
                    }
                    ForEach(reply.personalBests ?? [], id: \.athleteId) { best in
                        Label(personalBestText(best), systemImage: "trophy")
                            .font(Theme.TypeScale.meta)
                    }
                    if dropped.contains(where: { !$0.isEmpty }) {
                        Text(t(.droppedNote))
                            .font(Theme.TypeScale.note)
                            .foregroundStyle(Theme.Palette.onHeroSecondary)
                    }
                }
                .padding(.vertical, Theme.Space.s)
                .accessibilityElement(children: .combine)
                .heroRow()
                ForEach(reply.entry.divers, id: \.id) { diver in
                    NavigationLink(value: Destination.athlete(id: diver.id)) {
                        Label(diver.name, systemImage: "person")
                    }
                    .accessibilityIdentifier("entry.diver")
                }
                .surfaceRow()
                if !team, let club = reply.entry.club {
                    ClubLink(name: club, id: reply.entry.clubId)
                        .surfaceRow()
                }
                ForEach(reply.personalBests ?? [], id: \.athleteId) { best in
                    NavigationLink(
                        value: Destination.place(
                            athlete: best.athleteId, slug: slug, event: reply.event.ordinal, entry: reply.entry.ordinal)
                    ) {
                        Label(placeLinkText(best), systemImage: "list.number")
                    }
                    .accessibilityIdentifier("entry.place")
                }
                .surfaceRow()
            }
            Section {
                if reply.dives.isEmpty {
                    Text(t(.standingsOnlyNote))
                        .font(Theme.TypeScale.note)
                        .foregroundStyle(Theme.Palette.textSecondary)
                        .accessibilityIdentifier("entry.standingsNote")
                } else {
                    ForEach(Array(reply.dives.enumerated()), id: \.offset) { index, dive in
                        NavigationLink(value: Destination.dive(code: dive.code, athletes: athletes(of: dive))) {
                            DiveRow(t: t, dive: dive, dropped: dropped[index], divers: reply.entry.divers, team: team)
                        }
                        .accessibilityIdentifier("entry.dive")
                    }
                }
            }
            .surfaceRow()
        }
        .themedList()
        .accessibilityIdentifier("entry.list")
        .navigationTitle(team ? (reply.entry.club ?? "") : names)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let meet {
                ToolbarItem(placement: .topBarTrailing) {
                    ShareResultLink(picture: ResultPicture(t: t, event: reply.event, entry: reply.entry, meet: meet))
                }
            }
        }
        .loadsMeet(slug, into: $meet)
    }

    /// Who set a personal best with this entry, and on how many dives. A pair names the diver.
    private func personalBestText(_ best: EntryPersonalBest) -> String {
        let divers = reply.entry.divers
        let mark =
            divers.count == 1
            ? t(.personalBest)
            : t(.personalBestOf, ["name": divers.first { $0.id == best.athleteId }?.name ?? ""])
        return "\(mark) · \(t.diveCount(best.dives))"
    }

    /// The link to the places of a personal best. A pair names the diver.
    private func placeLinkText(_ best: EntryPersonalBest) -> String {
        let divers = reply.entry.divers
        guard divers.count > 1, let name = divers.first(where: { $0.id == best.athleteId })?.name else {
            return t(.placeTitle)
        }
        return "\(t(.placeTitle)) · \(name)"
    }

    /// Whose record the dive's page shows: a team dive's named members, else every diver.
    private func athletes(of dive: Dive) -> [String] {
        let divers = reply.entry.divers
        guard let positions = dive.diverPositions else { return divers.map(\.id) }
        return positions.compactMap { $0 >= 1 && $0 <= divers.count ? divers[$0 - 1].id : nil }
    }

    /// The web's final rank (`render.ts:749-756`): HC for an exhibition entry, `-` with no rank, the
    /// rank with V for a visitor.
    private var rankText: String {
        let entry = reply.entry
        if entry.status == .exhibition { return t(.exhibition) }
        guard let rank = entry.rank else { return "-" }
        return entry.status == .visitor ? "\(rank) \(t(.visitor))" : "\(rank)"
    }
}

/// One dive, read by VoiceOver as one sentence that says which scores do not count. A dive not
/// performed is dimmed and shows "Non exécuté" where the judges' scores go, with 0.00 points;
/// VoiceOver says "Non exécuté" once. At the accessibility text sizes the penalty, points, running
/// total and rank each take a line.
private struct DiveRow: View {
    let t: AppText
    let dive: Dive
    let dropped: Set<Int>
    let divers: [AthleteRef]
    let team: Bool
    @ScaledMetric(relativeTo: .body) var chipWidth: CGFloat = 52
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            HStack {
                Text(verbatim: roundText)
                    .font(Theme.TypeScale.rowTitle)
                Text(code)
                    .font(Theme.TypeScale.diveCode)
                Spacer()
                Text(verbatim: ddText)
                    .font(Theme.TypeScale.meta)
                    .monospacedDigit()
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            if let diveName {
                Text(verbatim: diveName)
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            if team, !who.isEmpty {
                Text(who)
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            if dive.performed {
                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: chipWidth), spacing: Theme.Space.xs)],
                    alignment: .leading, spacing: Theme.Space.xs
                ) {
                    ForEach(Array(dive.scores.enumerated()), id: \.offset) { index, score in
                        ScoreText(t: t, score: score, dropped: dropped.contains(index))
                    }
                }
            } else {
                Text(t(.notPerformed))
                    .font(Theme.TypeScale.meta)
                    .fontWeight(.semibold)
            }
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                    figures
                }
                .font(Theme.TypeScale.meta)
            } else {
                HStack(spacing: Theme.Space.m) {
                    figures
                }
                .font(Theme.TypeScale.meta)
            }
        }
        .foregroundStyle(dive.performed ? Theme.Palette.textPrimary : Theme.Palette.textSecondary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            ([roundText, code, diveName ?? "", ddText, who] + scoreLabels
                + [penaltyText, pointsText, totalText, rankText].compactMap { $0 })
                .filter { !$0.isEmpty }
                .joined(separator: ", "))
    }

    /// The penalty, points, running total and rank, in that order.
    @ViewBuilder private var figures: some View {
        if let penaltyText {
            Text(verbatim: penaltyText)
                .foregroundStyle(Theme.Palette.danger)
        }
        Text(verbatim: pointsText)
            .fontWeight(.semibold)
            .monospacedDigit()
        Text(verbatim: totalText)
            .fontWeight(.semibold)
            .monospacedDigit()
        if let rankText {
            Text(verbatim: rankText)
        }
    }

    // LazyVGrid children are not merged by `.combine`, so the row's label is built here from the same
    // pieces it shows, in the order it shows them.
    private var roundText: String { "\(t(.scoreRound)) \(dive.round)" }
    private var ddText: String { "\(t(.scoreDd)) \(String(format: "%.1f", dive.dd))" }
    /// What VoiceOver reads where the scores show: each judge's score, or "Non exécuté" once for a
    /// dive not performed.
    private var scoreLabels: [String] {
        guard dive.performed else { return [t(.notPerformed)] }
        return dive.scores.enumerated().map { index, score in
            ScoreText.label(t: t, score: score, dropped: dropped.contains(index))
        }
    }
    private var penaltyText: String? {
        guard let penalty = dive.penalty, penalty != 0 else { return nil }
        return "\(t(.scorePenalty)) -\(String(format: "%g", abs(penalty)))"
    }
    private var pointsText: String {
        "\(t(.scorePoints)) \(t.points(dive.performed ? dive.points : 0))"
    }
    private var totalText: String { "\(t(.scoreTotal)) \(t.points(dive.runningTotal))" }
    private var rankText: String? {
        guard !team, let rank = dive.rankAfter else { return nil }
        return "\(t(.scoreRank)) \(rank)"
    }

    /// The code after its height, `10m` shown as `10 m` (`render.ts:787`).
    private var code: String {
        guard let height = dive.height else { return dive.code }
        return "\(DiveNames.board(height)) \(dive.code)"
    }

    /// The dive's plain name in the app's language, such as "Avant 1½ saut périlleux, carpé" for
    /// `103B`; nil for a code World Aquatics' table lacks, which then shows alone.
    private var diveName: String? { DiveNames.name(dive.code, lang: t.lang) }

    /// For a team dive, who did it: `diverPositions` are places in the entry's divers, from 1.
    private var who: String {
        (dive.diverPositions ?? [])
            .compactMap { $0 >= 1 && $0 <= divers.count ? divers[$0 - 1].name : nil }
            .joined(separator: " / ")
    }
}

/// A judge's score; one that does not count is struck through, in the dropped colour and a dashed
/// outline, and read with "ne compte pas".
private struct ScoreText: View {
    let t: AppText
    let score: Double
    let dropped: Bool

    /// The words VoiceOver reads for one score.
    static func label(t: AppText, score: Double, dropped: Bool) -> String {
        let text = String(format: "%.1f", score)
        return dropped ? "\(text) \(t(.droppedScore))" : text
    }

    var body: some View {
        let text = String(format: "%.1f", score)
        Text(verbatim: text)
            .font(Theme.TypeScale.score)
            .strikethrough(dropped)
            .foregroundStyle(dropped ? Theme.Palette.scoreDropped : Theme.Palette.textPrimary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, Theme.Space.xs)
            .background {
                RoundedRectangle(cornerRadius: Theme.Radius.chip)
                    .fill(dropped ? Color.clear : Theme.Palette.surfaceRaised)
            }
            .overlay {
                if dropped {
                    RoundedRectangle(cornerRadius: Theme.Radius.chip)
                        .strokeBorder(Theme.Palette.scoreDropped, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
                }
            }
            .accessibilityLabel(Text(verbatim: Self.label(t: t, score: score, dropped: dropped)))
    }
}
