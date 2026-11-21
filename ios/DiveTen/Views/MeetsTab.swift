import DiveTenKit
import SwiftUI

/// Compétitions: the published meets with a search box and a sort menu, using the web's rules
/// (`MeetList`; `worker/app/render.ts:308-409`). A row opens the meet.
struct MeetsTab: View {
    let t: AppText

    var body: some View {
        NavigationStack {
            RemoteContent(t: t, load: { try await $0.meets() }) { reply in
                MeetsList(t: t, meets: reply.meets)
            }
            .navigationTitle(t(.meets))
            .toolbarTitleDisplayMode(.inlineLarge)
            .destinations(t)
        }
    }
}

private struct MeetsList: View {
    private let t: AppText
    private let meets: [MeetListItem]
    @State private var query = ""
    @State private var sort: MeetSort = .dates
    @State private var direction: SortDirection = MeetSort.dates.defaultDirection

    init(t: AppText, meets: [MeetListItem]) {
        self.t = t
        self.meets = meets
    }

    var body: some View {
        let shown = MeetList.sort(
            MeetList.filter(meets, query: query), by: sort, direction: direction, lang: t.lang)
        List {
            SearchField(
                prompt: t(.searchPlaceholder), text: $query, id: "meets.search", clearLabel: t(.clearSearch))
                .surfaceRow()
            if shown.isEmpty {
                Text(query.isEmpty ? t(.noMeets) : t(.noMeetsFound))
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .surfaceRow()
            }
            if sort == .dates {
                ForEach(Array(MeetList.months(shown, lang: t.lang).enumerated()), id: \.offset) { _, month in
                    Section {
                        ForEach(month.meets, id: \.slug) { meet in
                            meetLink(meet)
                        }
                    } header: {
                        SectionTitle(text: month.label ?? t(.noDate))
                            .accessibilityIdentifier("meets.month")
                    }
                    .surfaceRow()
                }
            } else {
                ForEach(shown, id: \.slug) { meet in
                    meetLink(meet)
                }
                .surfaceRow()
            }
        }
        .themedList()
        .accessibilityIdentifier("meets.list")
        .scrollDismissesKeyboard(.immediately)
        .onChange(of: sort) { _, newSort in
            direction = newSort.defaultDirection
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Picker(t(.sortBy), selection: $sort) {
                        Text(t(.colDates)).tag(MeetSort.dates)
                        Text(t(.colMeet)).tag(MeetSort.name)
                        Text(t(.colEvents)).tag(MeetSort.events)
                        Text(t(.colAthletes)).tag(MeetSort.athletes)
                    }
                    Picker(t(.sortDirection), selection: $direction) {
                        Text(t(.sortDesc)).tag(SortDirection.desc)
                        Text(t(.sortAsc)).tag(SortDirection.asc)
                    }
                } label: {
                    Label(t(.sortBy), systemImage: "arrow.up.arrow.down")
                }
                .accessibilityIdentifier("meets.sort")
            }
        }
    }

    private func meetLink(_ meet: MeetListItem) -> some View {
        NavigationLink(value: Destination.meet(slug: meet.slug)) {
            MeetRow(t: t, meet: meet)
        }
        .accessibilityIdentifier("meets.row")
    }
}

/// One meet: name, pool, dates, then the events and athletes counts.
private struct MeetRow: View {
    let t: AppText
    let meet: MeetListItem

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            Text(meet.name)
                .font(Theme.TypeScale.rowTitle)
            if let venue = meet.venue {
                Text(venue)
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            Text(t.dates(meet.startDate, meet.endDate))
                .font(Theme.TypeScale.meta.weight(.semibold))
                .foregroundStyle(Theme.Palette.brand)
            Text(verbatim: "\(t(.colEvents)) \(meet.eventCount) · \(t(.colAthletes)) \(meet.athleteCount)")
                .font(Theme.TypeScale.note)
                .foregroundStyle(Theme.Palette.textSecondary)
                .monospacedDigit()
        }
        .padding(.vertical, Theme.Space.xs)
        .accessibilityElement(children: .combine)
    }
}

/// A meet: dates and pool, the original booklet, the sex filter, and the events by board in the
/// web's order (`worker/app/render.ts:571-646`). An event opens its ranking.
struct MeetView: View {
    let t: AppText
    let slug: String

    var body: some View {
        RemoteContent(t: t, key: slug, load: { [slug] client in try await client.meet(slug: slug) }) { reply in
            MeetEvents(t: t, reply: reply)
        }
    }
}

private struct MeetEvents: View {
    private let t: AppText
    private let reply: MeetReply
    @State private var sex: Sex? = nil

    init(t: AppText, reply: MeetReply) {
        self.t = t
        self.reply = reply
    }

    var body: some View {
        let meet = reply.meet
        let groups = EventText.groups(EventFilter.events(reply.events, sex: sex))
        List {
            Section {
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    Text(meet.name)
                        .font(Theme.TypeScale.screenTitle)
                    Text(meta)
                        .font(Theme.TypeScale.meta)
                        .foregroundStyle(Theme.Palette.onHeroSecondary)
                }
                .padding(.vertical, Theme.Space.s)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("meet.header")
                .heroRow()
                if let url = Self.bookletURL(meet.sourceUrl) {
                    Link(t(.originalPdf), destination: url)
                        .foregroundStyle(Theme.Palette.brand)
                        .accessibilityIdentifier("meet.pdf")
                        .surfaceRow()
                }
                Picker(t(.filterEvents), selection: $sex) {
                    Text(t(.filterAll)).tag(Sex?.none)
                    Text(t(.filterGirls)).tag(Sex?.some(.female))
                    Text(t(.filterBoys)).tag(Sex?.some(.male))
                    Text(t(.filterMixed)).tag(Sex?.some(.mixed))
                }
                .pickerStyle(.segmented)
                .controlSize(.large)
                .accessibilityIdentifier("meet.filter")
                .surfaceRow()
            }
            if groups.isEmpty {
                Text(t(.noEventsMatching))
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .surfaceRow()
            }
            ForEach(groups, id: \.apparatus) { group in
                Section {
                    ForEach(group.events, id: \.ordinal) { event in
                        NavigationLink(value: Destination.event(slug: meet.slug, event: event.ordinal)) {
                            EventItemRow(t: t, event: event)
                        }
                        .accessibilityIdentifier("meet.event")
                    }
                } header: {
                    SectionTitle(text: EventText.board(group.apparatus, lang: t.lang))
                }
                .surfaceRow()
            }
        }
        .themedList()
        .accessibilityIdentifier("meet.list")
        .navigationTitle(meet.name)
        .navigationBarTitleDisplayMode(.inline)
    }

    /// Dates, then the pool and city when the booklet names them.
    private var meta: String {
        let dates = t.dates(reply.meet.startDate, reply.meet.endDate)
        let place = [reply.meet.venue, reply.meet.city].compactMap { $0 }.filter { !$0.isEmpty }
            .joined(separator: ", ")
        return place.isEmpty ? dates : "\(dates) · \(place)"
    }

    /// The booklet's address when it is http or https, as the web checks it (`render.ts:581-589`).
    private static func bookletURL(_ text: String) -> URL? {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(),
            scheme == "http" || scheme == "https"
        else { return nil }
        return url
    }
}

/// One event: its name, then its number of entries.
private struct EventItemRow: View {
    let t: AppText
    let event: EventItem

    var body: some View {
        HStack {
            Text(t.event(event))
            Spacer()
            CapsuleTag(text: "\(event.entryCount)")
        }
        .accessibilityElement(children: .combine)
    }
}
