import DiveTenKit
import SwiftUI

/// Compétitions: the published meets with level chips and a sort menu, using the web's rules
/// (`MeetList`; `worker/app/render.ts:347-487`). A row opens the meet. Rechercher finds a meet by its
/// name or pool.
struct MeetsTab: View {
    let t: AppText

    var body: some View {
        DestinationStack {
            RemoteContent(t: t, load: { try await $0.meets() }) { reply in
                MeetsList(t: t, meets: reply.meets)
            }
            .navigationTitle(t(.meets))
            .toolbarTitleDisplayMode(.inlineLarge)
            .destinations(t)
            .settingsButton(t)
        }
    }
}

private struct MeetsList: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let meets: [MeetListItem]
    @State private var sort: MeetSort = .dates
    @State private var direction: SortDirection = MeetSort.dates.defaultDirection
    @State private var level: MeetLevel?

    init(t: AppText, meets: [MeetListItem]) {
        self.t = t
        self.meets = meets
    }

    var body: some View {
        let shown = MeetList.sort(
            MeetList.filter(meets, query: "", level: level), by: sort, direction: direction, lang: t.lang)
        List {
            NavigationLink(value: Destination.rankings) {
                Label(t(.seasonRanking), systemImage: "list.number")
            }
            .accessibilityIdentifier("meets.ranking")
            .surfaceRow()
            LevelChips(t: t, selection: $level).surfaceRow()
            if shown.isEmpty {
                Text(level == nil ? noMeets : t(.noMeetsFound))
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

    /// The empty list: a province other than Quebec is named.
    private var noMeets: String {
        model.province == .qc
            ? t(.noMeets)
            : t(.noMeetsInProvince, ["province": model.province.placeName(lang: t.lang)])
    }

    private func meetLink(_ meet: MeetListItem) -> some View {
        NavigationLink(value: Destination.meet(slug: meet.slug)) {
            MeetRow(t: t, meet: meet)
        }
        .accessibilityIdentifier("meets.row")
    }
}

/// One meet: name, pool, dates, then the events and athletes counts. At the accessibility text sizes
/// the level tag goes on the line under the name, so the name keeps the row's whole width.
struct MeetRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let t: AppText
    let meet: MeetListItem

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            if typeSize.isAccessibilitySize {
                nameAndLevel
            } else {
                HStack(alignment: .firstTextBaseline, spacing: Theme.Space.s) {
                    nameAndLevel
                }
            }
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

    /// The meet's name, then its level tag when it has a level.
    @ViewBuilder private var nameAndLevel: some View {
        Text(meet.name)
            .font(Theme.TypeScale.rowTitle)
        if let level = meet.level, let label = levelLabel(level, t) {
            CapsuleTag(text: label)
        }
    }
}

/// The web's label of a known level (`LEVEL_LABELS`, `worker/i18n.ts:1118-1121`); `nil` for `unknown`.
private func levelLabel(_ level: MeetLevel, _ t: AppText) -> String? {
    switch level {
    case .regional: t(.levelRegional)
    case .provincial: t(.levelProvincial)
    case .national: t(.levelNational)
    case .international: t(.levelInternational)
    case .unknown: nil
    }
}

/// The web's level chips (`worker/app/render.ts:434-443`): Toutes, then the levels in the web's
/// order (`worker/app/level.ts:4`). They wrap onto more lines when the screen is too narrow or the
/// text too large for one, so every chip shows with no sideways scroll.
private struct LevelChips: View {
    let t: AppText
    @Binding var selection: MeetLevel?
    private static let levels: [MeetLevel] = [.regional, .provincial, .national, .international]

    var body: some View {
        WrappingRow(spacing: Theme.Space.s) {
            chip(nil, label: t(.filterAll), id: "all")
            ForEach(Self.levels, id: \.self) { level in
                chip(level, label: levelLabel(level, t) ?? level.rawValue, id: level.rawValue)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(t(.filterLevel))
        .accessibilityIdentifier("meets.levels")
    }

    private func chip(_ level: MeetLevel?, label: String, id: String) -> some View {
        let isSelected = selection == level
        return Button {
            selection = level
        } label: {
            Text(label)
                .font(Theme.TypeScale.tag)
                .foregroundStyle(isSelected ? Theme.Palette.onFill : Theme.Palette.brand)
                .padding(.horizontal, Theme.Space.m)
                .padding(.vertical, Theme.Space.xs)
                .background(isSelected ? Theme.Palette.brand : Theme.Palette.surfaceRaised, in: Capsule())
                // Keeps wrapped lines apart where a capsule is taller than the 44 pt below.
                .padding(.vertical, Theme.Space.xxs)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier("meets.level.\(id)")
    }
}

/// Places its views side by side, `spacing` apart, and starts a new line when the next one does not
/// fit.
private nonisolated struct WrappingRow: Layout {
    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let placed = frames(of: subviews, in: proposal.width ?? .infinity)
        return CGSize(width: placed.map(\.maxX).max() ?? 0, height: placed.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, frame) in zip(subviews, frames(of: subviews, in: bounds.width)) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                proposal: ProposedViewSize(frame.size))
        }
    }

    /// Each view's frame from the row's top left, in lines at most `width` wide.
    private func frames(of subviews: Subviews, in width: CGFloat) -> [CGRect] {
        var frames: [CGRect] = []
        var origin = CGPoint.zero
        var lineHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if origin.x > 0, origin.x + size.width > width {
                origin = CGPoint(x: 0, y: origin.y + lineHeight)
                lineHeight = 0
            }
            frames.append(CGRect(origin: origin, size: size))
            origin.x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return frames
    }
}

/// A meet: dates and pool, the original booklet, "Ajouter au calendrier" for a dated meet, the sex filter (when the events have two or more
/// of girls, boys and mixed), and the events by board in the web's order
/// (`worker/app/render.ts:571-646`). An event opens its ranking.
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
        let sexes = Self.sexes(of: reply.events)
        let groups = EventText.groups(EventFilter.events(reply.events, sex: Self.shown(sex, among: sexes)))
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
                if let days = MeetDays(start: meet.startDate, end: meet.endDate) {
                    AddToCalendarButton(
                        t: t, draft: CalendarDraft(title: meet.name, days: days, place: place, notes: nil)
                    )
                    .surfaceRow()
                }
                if sexes.count >= 2 {
                    Picker(t(.filterEvents), selection: $sex) {
                        Text(t(.filterAll)).tag(Sex?.none)
                        if sexes.contains(.female) {
                            Text(t(.filterGirls)).tag(Sex?.some(.female))
                        }
                        if sexes.contains(.male) {
                            Text(t(.filterBoys)).tag(Sex?.some(.male))
                        }
                        if sexes.contains(.mixed) {
                            Text(t(.filterMixed)).tag(Sex?.some(.mixed))
                        }
                    }
                    .pickerStyle(.segmented)
                    .controlSize(.large)
                    .accessibilityIdentifier("meet.filter")
                    .surfaceRow()
                }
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
        return place.map { "\(dates) · \($0)" } ?? dates
    }

    /// The pool and city, when the booklet names them.
    private var place: String? {
        let place = [reply.meet.venue, reply.meet.city].compactMap { $0 }.filter { !$0.isEmpty }
            .joined(separator: ", ")
        return place.isEmpty ? nil : place
    }

    /// The sexes the events have, out of girls, boys and mixed; an event of unknown sex counts for none.
    private static func sexes(of events: [EventItem]) -> Set<Sex> {
        Set(events.compactMap(\.sex)).subtracting([.unknown])
    }

    /// The chosen sex while the filter shows and offers it; otherwise `nil`: every event.
    private static func shown(_ sex: Sex?, among sexes: Set<Sex>) -> Sex? {
        guard sexes.count >= 2, let sex, sexes.contains(sex) else { return nil }
        return sex
    }

    /// The booklet's address when it is http or https, as the web checks it (`render.ts:581-589`).
    private static func bookletURL(_ text: String) -> URL? {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(),
            scheme == "http" || scheme == "https"
        else { return nil }
        return url
    }
}

/// One event: its name, then its number of entries, read by VoiceOver as "3 plongeurs".
private struct EventItemRow: View {
    let t: AppText
    let event: EventItem

    var body: some View {
        HStack {
            Text(t.event(event))
            Spacer()
            CapsuleTag(text: "\(event.entryCount)")
                .accessibilityLabel(Text(verbatim: t.entryCount(event)))
        }
        .accessibilityElement(children: .combine)
    }
}
