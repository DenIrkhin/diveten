import DiveTenKit
import SwiftUI

/// One entry's dives (`worker/app/render.ts:729-890`). The header shows the divers (or the team),
/// the event, the final rank and total, the carried points and the struck-score note. Below it:
/// links to the divers and the club, then each dive with its code, DD, judges' scores (struck
/// through when they do not count), penalty, points, running total and rank after it.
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
            EntryDives(t: t, reply: reply)
        }
    }
}

private struct EntryDives: View {
    let t: AppText
    let reply: EntryReply

    var body: some View {
        let apparatus = reply.event.apparatus
        let team = apparatus == "team"
        let dropped = reply.dives.map { Scores.dropped($0.scores, apparatus: apparatus) }
        let names = reply.entry.divers.map(\.name).joined(separator: " / ")
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(team ? (reply.entry.club ?? "") : names)
                        .font(.title2.bold())
                    Text(t.event(reply.event))
                        .foregroundStyle(.secondary)
                    Text(verbatim: "\(t(.finalRank, ["rank": rankText])) — \(t.points(reply.entry.total))")
                        .font(.headline)
                    if let carried = reply.entry.carriedTotal {
                        Text(t(.carried, ["points": t.points(carried)]))
                    }
                    if dropped.contains(where: { !$0.isEmpty }) {
                        Text(t(.droppedNote))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
                ForEach(reply.entry.divers, id: \.id) { diver in
                    NavigationLink(value: Destination.athlete(id: diver.id)) {
                        Label(diver.name, systemImage: "person")
                    }
                    .accessibilityIdentifier("entry.diver")
                }
                if !team, let club = reply.entry.club {
                    ClubLink(name: club, id: reply.entry.clubId)
                }
            }
            Section {
                ForEach(Array(reply.dives.enumerated()), id: \.offset) { index, dive in
                    DiveRow(t: t, dive: dive, dropped: dropped[index], divers: reply.entry.divers, team: team)
                        .accessibilityIdentifier("entry.dive")
                }
            }
        }
        .accessibilityIdentifier("entry.list")
        .navigationTitle(team ? (reply.entry.club ?? "") : names)
        .navigationBarTitleDisplayMode(.inline)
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
/// performed is dimmed.
private struct DiveRow: View {
    let t: AppText
    let dive: Dive
    let dropped: Set<Int>
    let divers: [AthleteRef]
    let team: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(verbatim: "\(t(.scoreRound)) \(dive.round)")
                    .font(.headline)
                Text(code)
                    .font(.headline.monospaced())
                Spacer()
                Text(verbatim: "\(t(.scoreDd)) \(String(format: "%.1f", dive.dd))")
            }
            if team, !who.isEmpty {
                Text(who)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 10) {
                ForEach(Array(dive.scores.enumerated()), id: \.offset) { index, score in
                    ScoreText(t: t, score: score, dropped: dropped.contains(index))
                }
            }
            HStack(spacing: 12) {
                if let penalty = dive.penalty, penalty != 0 {
                    Text(verbatim: "\(t(.scorePenalty)) -\(String(format: "%g", abs(penalty)))")
                }
                Text(verbatim: "\(t(.scorePoints)) \(dive.performed ? t.points(dive.points) : t(.notPerformed))")
                Text(verbatim: "\(t(.scoreTotal)) \(t.points(dive.runningTotal))")
                if !team, let rank = dive.rankAfter {
                    Text(verbatim: "\(t(.scoreRank)) \(rank)")
                }
            }
            .font(.subheadline)
        }
        .opacity(dive.performed ? 1 : 0.6)
        .accessibilityElement(children: .combine)
    }

    /// The code after its height, `10m` shown as `10 m` (`render.ts:787`).
    private var code: String {
        guard let height = dive.height else { return dive.code }
        let shown = height.lowercased().hasSuffix("m") ? "\(height.dropLast()) m" : height
        return "\(shown) \(dive.code)"
    }

    /// For a team dive, who did it: `diverPositions` are places in the entry's divers, from 1.
    private var who: String {
        (dive.diverPositions ?? [])
            .compactMap { $0 >= 1 && $0 <= divers.count ? divers[$0 - 1].name : nil }
            .joined(separator: " / ")
    }
}

/// A judge's score; one that does not count is struck through, greyed and read with "ne compte pas".
private struct ScoreText: View {
    let t: AppText
    let score: Double
    let dropped: Bool

    var body: some View {
        let text = String(format: "%.1f", score)
        Text(verbatim: text)
            .monospacedDigit()
            .strikethrough(dropped)
            .foregroundStyle(dropped ? HierarchicalShapeStyle.secondary : HierarchicalShapeStyle.primary)
            .accessibilityLabel(Text(verbatim: dropped ? "\(text) \(t(.droppedScore))" : text))
    }
}
