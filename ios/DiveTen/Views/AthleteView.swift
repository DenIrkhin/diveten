import DiveTenKit
import SwiftUI

/// A diver's page (`worker/app/render.ts:958-1075`): the clubs, the meet count, Follow / Unfollow,
/// and every result by meet, newest meet first, so the first result is the newest. A merged id
/// answers with the kept diver; when the device follows the merged id, it follows the kept one
/// instead.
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
    let t: AppText
    let reply: AthleteReply

    var body: some View {
        let athlete = reply.athlete
        let meets = Self.byMeet(reply.results)
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(athlete.name)
                        .font(.title2.bold())
                    Text(meets.count == 1 ? t(.meetCountSingle) : t(.meetCountPlural, ["count": "\(meets.count)"]))
                        .foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
                ForEach(Self.clubs(reply.results), id: \.name) { club in
                    ClubLink(name: club.name, id: club.id)
                }
                FollowButton(t: t, id: athlete.id)
            }
            ForEach(meets, id: \.meet.slug) { group in
                Section {
                    NavigationLink(value: Destination.meet(slug: group.meet.slug)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(group.meet.name)
                                .font(.headline)
                            Text(t.dates(group.meet.startDate, group.meet.endDate))
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .accessibilityIdentifier("athlete.meet")
                    ForEach(Array(group.results.enumerated()), id: \.offset) { _, result in
                        NavigationLink(
                            value: Destination.entry(
                                slug: group.meet.slug, event: result.event.ordinal, entry: result.entry.ordinal)
                        ) {
                            ResultRow(t: t, result: result)
                        }
                        .accessibilityIdentifier("athlete.result")
                    }
                }
            }
            Section {
                Text(t(.privacyNoticeAthlete))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityIdentifier("athlete.list")
        .navigationTitle(athlete.name)
        .navigationBarTitleDisplayMode(.inline)
    }

    /// Results grouped by meet in the reply's order, newest meet first (`render.ts:986-1009`).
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

    /// The distinct clubs of the results; a team's name is not a club (`render.ts:965-979`).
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

/// Follow / Unfollow for one diver, kept on this device.
private struct FollowButton: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let id: String

    init(t: AppText, id: String) {
        self.t = t
        self.id = id
    }

    var body: some View {
        let following = model.follows.contains(id)
        Button {
            if following { model.unfollow(id) } else { model.follow(id) }
        } label: {
            Label(following ? t(.unfollow) : t(.follow), systemImage: following ? "star.fill" : "star")
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.borderedProminent)
        .accessibilityIdentifier("athlete.follow")
    }
}

/// One result: the event (with the team for a team event), the rank badge and the total. An
/// exhibition result is dimmed.
private struct ResultRow: View {
    let t: AppText
    let result: AthleteResult

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
            Spacer()
            RankText(t: t, rank: result.entry.rank, status: result.entry.status)
            Text(t.points(result.entry.total))
                .monospacedDigit()
        }
        .opacity(result.entry.status == .exhibition ? 0.6 : 1)
        .accessibilityElement(children: .combine)
    }

    private var label: String {
        let event = t.event(result.event)
        guard result.event.apparatus == "team", let club = result.entry.club else { return event }
        return "\(event) · \(club)"
    }
}
