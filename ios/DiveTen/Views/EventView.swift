import DiveTenKit
import SwiftUI

/// An event's ranking: rank, divers, club and total, in the reply's order (ranked and visitor by
/// rank, then exhibition; `api/v1/README.md:117`). A team row shows the team's name with its members
/// under it (`worker/app/render.ts:648-727`). A row opens the entry's dives, or, for an entry
/// printed only in the final standings, the diver's page (none for a team); such an event shows the
/// booklet note. When the ranking shows V or HC, a legend row under it spells them out. A long press
/// on a row (VoiceOver: the row's actions) shares that result as a picture (`ResultPicture`), so a
/// result with no dives page can be shared too.
struct EventView: View {
    let t: AppText
    let slug: String
    let ordinal: Int

    var body: some View {
        RemoteContent(
            t: t, key: "\(slug)/\(ordinal)",
            load: { [slug, ordinal] client in try await client.event(meet: slug, ordinal: ordinal) }
        ) { reply in
            EventRanking(t: t, slug: slug, reply: reply)
        }
    }
}

/// The loaded ranking, with its meet for the rows' pictures.
private struct EventRanking: View {
    let t: AppText
    let slug: String
    let reply: EventReply
    @State private var meet: MeetDetail? = nil

    var body: some View {
        List {
            if !reply.entries.isEmpty && reply.entries.allSatisfy({ $0.hasDives == false }) {
                Text(t(.standingsOnlyNote))
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .surfaceRow()
                    .accessibilityIdentifier("event.standingsNote")
            }
            ForEach(reply.entries, id: \.ordinal) { entry in
                let row = EntryRow(t: t, entry: entry, team: reply.event.apparatus == "team")
                Group {
                    if entry.hasDives == false {
                        if entry.divers.count == 1 {
                            NavigationLink(value: Destination.athlete(id: entry.divers[0].id)) { row }
                                .accessibilityIdentifier("event.row")
                        } else {
                            row.accessibilityIdentifier("event.row")
                        }
                    } else {
                        NavigationLink(
                            value: Destination.entry(slug: slug, event: reply.event.ordinal, entry: entry.ordinal)
                        ) { row }
                        .accessibilityIdentifier("event.row")
                    }
                }
                .contextMenu {
                    if let meet {
                        ShareResultLink(picture: ResultPicture(t: t, event: reply.event, entry: entry, meet: meet))
                    }
                }
            }
            .surfaceRow()
            if let legend = RankLegend.line(reply.entries.map { (rank: $0.rank, status: $0.status) }, t: t) {
                RankLegend(text: legend)
                    .surfaceRow()
                    .accessibilityIdentifier("event.legend")
            }
        }
        .themedList()
        .accessibilityIdentifier("event.list")
        .navigationTitle(t.event(reply.event))
        .navigationBarTitleDisplayMode(.inline)
        .loadsMeet(slug, into: $meet)
    }
}

/// One ranking row, read by VoiceOver as one sentence in the order shown; an exhibition entry is
/// dimmed. The rank sits in a column of fixed width, scaled with the text size, so the names of
/// every row start at the same x. At the accessibility text sizes the names lead and the rank and
/// total go on the line under them, so a long name wraps instead of being cut.
private struct EntryRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The rank column: wide enough for a two-digit rank with V, the widest badge.
    @ScaledMetric(relativeTo: .subheadline) private var rankWidth: CGFloat = 56
    let t: AppText
    let entry: EntryItem
    let team: Bool

    var body: some View {
        layout
            .foregroundStyle(entry.status == .exhibition ? Theme.Palette.textSecondary : Theme.Palette.textPrimary)
            .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var layout: some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                names
                RankAndTotal(t: t, rank: entry.rank, status: entry.status, total: entry.total)
            }
        } else {
            HStack(alignment: .center, spacing: Theme.Space.m) {
                RankText(t: t, rank: entry.rank, status: entry.status)
                    .frame(width: rankWidth, alignment: .leading)
                names
                Spacer()
                Text(t.points(entry.total))
                    .font(Theme.TypeScale.points)
            }
        }
    }

    /// The divers (for a team: the team's club, with its divers under it), then the club.
    private var names: some View {
        let divers = entry.divers.map(\.name).joined(separator: " / ")
        return VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            Text(team ? (entry.club ?? "") : divers)
                .font(Theme.TypeScale.rowTitle)
            if team {
                Text(divers)
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.textSecondary)
            } else if let club = entry.club {
                Text(club)
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
        }
    }
}
