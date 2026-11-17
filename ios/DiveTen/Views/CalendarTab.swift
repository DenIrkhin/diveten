import DiveTenKit
import SwiftUI

/// Calendrier: the season's meets from Plongeon Québec, upcoming first with undated ones after them,
/// then past ones (`CalendarOrder`; `worker/app/render.ts:1131-1213`). Links open in Safari. Before
/// the first calendar ingest, the reply has no season and the empty state shows.
struct CalendarTab: View {
    @Environment(AppModel.self) private var model
    private let t: AppText

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        let today = model.today
        NavigationStack {
            RemoteContent(t: t, load: { try await $0.calendar() }) { reply in
                CalendarList(t: t, reply: reply, today: today)
            }
            .navigationTitle(t(.calendar))
            .toolbarTitleDisplayMode(.inlineLarge)
        }
    }
}

private struct CalendarList: View {
    let t: AppText
    let reply: CalendarReply
    let today: String

    var body: some View {
        if let season = reply.season {
            let split = CalendarOrder.split(reply.entries, today: today)
            List {
                Section {
                    Text(t(.calendarSeason, ["season": season.season]))
                    if let url = URL(string: season.sourceUrl) {
                        Link(t(.calendarSourceLink), destination: url)
                            .foregroundStyle(Theme.Palette.brand)
                            .accessibilityIdentifier("calendar.source")
                    }
                }
                .surfaceRow()
                Section {
                    if split.upcoming.isEmpty {
                        Text(t(.calendarNoUpcoming))
                            .foregroundStyle(Theme.Palette.textSecondary)
                    }
                    ForEach(split.upcoming, id: \.position) { entry in
                        CalendarRow(t: t, entry: entry)
                    }
                } header: {
                    SectionTitle(text: t(.calendarUpcoming))
                }
                .surfaceRow()
                if !split.past.isEmpty {
                    Section {
                        ForEach(split.past, id: \.position) { entry in
                            CalendarRow(t: t, entry: entry)
                        }
                    } header: {
                        SectionTitle(text: t(.calendarPast))
                    }
                    .surfaceRow()
                }
            }
            .themedList()
            .accessibilityIdentifier("calendar.list")
        } else {
            ContentUnavailableView(t(.calendarEmpty), systemImage: "calendar")
                .accessibilityIdentifier("calendar.empty")
        }
    }
}

/// One meet of the calendar. Title, dates and place, section and Sportity code are one VoiceOver
/// sentence; the links follow it.
private struct CalendarRow: View {
    let t: AppText
    let entry: CalendarEntry

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                Text(entry.title)
                    .font(Theme.TypeScale.rowTitle)
                Text(meta)
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.textSecondary)
                HStack(spacing: Theme.Space.s) {
                    CapsuleTag(text: section)
                    if let code = entry.sportityCode {
                        Text(t(.calendarSportity, ["code": code]))
                            .font(Theme.TypeScale.note)
                            .foregroundStyle(Theme.Palette.textSecondary)
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("calendar.row")
            ForEach(Array(links.enumerated()), id: \.offset) { _, link in
                Link(destination: link.url) {
                    Label(link.label, systemImage: "doc")
                        .frame(minHeight: 44)
                }
                .buttonStyle(.borderless)
                .foregroundStyle(Theme.Palette.brand)
                .accessibilityIdentifier("calendar.link")
            }
        }
    }

    /// "Date à venir" with no start date, as the web shows it (`render.ts:1133-1137`).
    private var meta: String {
        let date = entry.startDate == nil ? t(.calendarDateTba) : t.dates(entry.startDate, entry.endDate)
        guard let place = entry.place else { return date }
        return "\(date) · \(place)"
    }

    private var section: String {
        switch entry.section {
        case .provincial: t(.calendarSectionProvincial)
        case .regional: t(.calendarSectionRegional)
        case .other, .unknown: t(.calendarSectionOther)
        }
    }

    /// The safe links, with the web's two translated labels (`render.ts:1111-1129`, `:1148-1172`).
    private var links: [(label: String, url: URL)] {
        entry.links.compactMap { link -> (label: String, url: URL)? in
            guard CalendarLinks.isSafe(link.url), let url = URL(string: link.url) else { return nil }
            switch CalendarLinks.kind(link.label) {
            case .invitation: return (t(.calendarLinkInvitation), url)
            case .registration: return (t(.calendarLinkRegistration), url)
            case .other: return (link.label, url)
            }
        }
    }
}
