import DiveTenKit
import SwiftUI

/// Calendrier: the season's meets from Plongeon Québec, as a list or a month grid, with a sort menu.
/// The list shows upcoming meets first with undated ones after them, then past ones
/// (`CalendarOrder`; `worker/app/render.ts:1375-1583`); the month grid marks each meet's days
/// (`CalendarMonth`). Links open in Safari. Before the first calendar ingest, the reply has no
/// season and the empty state shows. Rechercher finds a meet by its title, place or Sportity code.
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
            .settingsButton(t)
        }
    }
}

/// The calendar's two views. The reader's choice stays on the device.
enum CalendarViewChoice: String {
    case list, month
}

private struct CalendarList: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let reply: CalendarReply
    private let today: String
    @AppStorage("calendarView") private var choice: CalendarViewChoice = .list
    @State private var sort: CalendarSort = .dates
    @State private var direction: SortDirection = CalendarSort.dates.defaultDirection
    /// The month the grid shows; `nil` until the reader moves, which shows `CalendarMonth.opening`.
    @State private var month: YearMonth? = nil
    /// The day the reader tapped (`YYYY-MM-DD`); `nil` shows `CalendarMonth.defaultDay`.
    @State private var tappedDay: String? = nil

    init(t: AppText, reply: CalendarReply, today: String) {
        self.t = t
        self.reply = reply
        self.today = today
    }

    var body: some View {
        if let season = reply.season {
            List {
                Section {
                    Picker(t(.calendarView), selection: $choice) {
                        Text(t(.calendarViewList)).tag(CalendarViewChoice.list)
                        Text(t(.calendarViewMonth)).tag(CalendarViewChoice.month)
                    }
                    .pickerStyle(.segmented)
                    .controlSize(.large)
                    .accessibilityIdentifier("calendar.view")
                }
                .surfaceRow()
                if choice == .list {
                    listSections(season: season)
                } else {
                    monthSections()
                }
            }
            .themedList()
            .accessibilityIdentifier("calendar.list")
            .onChange(of: sort) { _, newSort in
                direction = newSort.defaultDirection
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Picker(t(.sortBy), selection: $sort) {
                            Text(t(.colDates)).tag(CalendarSort.dates)
                            Text(t(.colName)).tag(CalendarSort.name)
                            Text(t(.calendarSortLevel)).tag(CalendarSort.level)
                        }
                        Picker(t(.sortDirection), selection: $direction) {
                            Text(t(.sortDesc)).tag(SortDirection.desc)
                            Text(t(.sortAsc)).tag(SortDirection.asc)
                        }
                    } label: {
                        Label(t(.sortBy), systemImage: "arrow.up.arrow.down")
                    }
                    .accessibilityIdentifier("calendar.sort")
                }
            }
        } else {
            ContentUnavailableView(
                t(model.province == .qc ? .calendarEmpty : .calendarNoProvince), systemImage: "calendar")
                .accessibilityIdentifier("calendar.empty")
        }
    }

    /// The list: the season and its source, then upcoming meets (undated ones after them), then past
    /// ones, each section in the sort menu's order.
    @ViewBuilder
    private func listSections(season: CalendarSeason) -> some View {
        Section {
            Text(t(.calendarSeason, ["season": season.season]))
            if let url = URL(string: season.sourceUrl) {
                Link(t(.calendarSourceLink), destination: url)
                    .foregroundStyle(Theme.Palette.brand)
                    .accessibilityIdentifier("calendar.source")
            }
        }
        .surfaceRow()
        let split = CalendarOrder.split(reply.entries, today: today)
        let upcoming = CalendarOrder.sort(split.upcoming, by: sort, direction: direction, lang: t.lang)
        let past = CalendarOrder.sort(split.past, by: sort, direction: direction, lang: t.lang)
        Section {
            if upcoming.isEmpty {
                Text(t(.calendarNoUpcoming))
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            ForEach(upcoming, id: \.position) { entry in
                CalendarRow(t: t, entry: entry)
            }
        } header: {
            SectionTitle(text: t(.calendarUpcoming))
        }
        .surfaceRow()
        if !past.isEmpty {
            Section {
                ForEach(past, id: \.position) { entry in
                    CalendarRow(t: t, entry: entry)
                }
            } header: {
                SectionTitle(text: t(.calendarPast))
            }
            .surfaceRow()
        }
    }

    /// The month: the grid, then the chosen day's meets, then the undated ones, in the sort menu's
    /// order.
    @ViewBuilder
    private func monthSections() -> some View {
        let range = CalendarMonth.range(reply.entries, today: today)
        let current = month ?? CalendarMonth.opening(reply.entries, today: today)
        let sorted = CalendarOrder.sort(reply.entries, by: sort, direction: direction, lang: t.lang)
        let weeks = CalendarMonth.weeks(current, entries: sorted)
        let days = weeks.joined().compactMap { $0 }
        let tapped = days.first { $0.date == tappedDay && !$0.entries.isEmpty }
        let selected = tapped?.date ?? CalendarMonth.defaultDay(weeks, today: today)
        let undated = CalendarMonth.undated(sorted)
        Section {
            MonthGrid(
                t: t, month: current, weeks: weeks, today: today, selected: selected,
                canGoBack: current > range.lowerBound, canGoForward: current < range.upperBound,
                move: { newMonth in
                    month = newMonth
                    tappedDay = nil
                },
                select: { date in
                    tappedDay = date
                    // The day's meets show under the grid, away from VoiceOver's focus.
                    let titles = days.first { $0.date == date }?.entries.map(\.title) ?? []
                    model.announce(([t.dates(date, date)] + titles).joined(separator: ", "))
                })
        }
        .surfaceRow()
        if let day = days.first(where: { $0.date == selected }) {
            Section {
                ForEach(day.entries, id: \.position) { entry in
                    CalendarRow(t: t, entry: entry)
                }
            } header: {
                SectionTitle(text: t.dates(day.date, day.date))
            }
            .surfaceRow()
        } else {
            Text(t(.calendarMonthEmpty))
                .foregroundStyle(Theme.Palette.textSecondary)
                .surfaceRow()
        }
        if !undated.isEmpty {
            Section {
                ForEach(undated, id: \.position) { entry in
                    CalendarRow(t: t, entry: entry)
                }
            } header: {
                SectionTitle(text: t(.calendarDateTba))
            }
            .surfaceRow()
        }
    }
}

/// One meet of the calendar. Title, dates and place, section and Sportity code are one VoiceOver
/// sentence; the links follow it, each read with the meet's title ("Invitation, Invitation de Noël de
/// Sainte-Ondine"), then, for a dated meet, "Ajouter au calendrier". At the accessibility text
/// sizes the Sportity code goes on the line under the section.
struct CalendarRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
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
                if typeSize.isAccessibilitySize {
                    sectionAndCode
                } else {
                    HStack(spacing: Theme.Space.s) {
                        sectionAndCode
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
                .accessibilityLabel(Text(verbatim: "\(link.label), \(entry.title)"))
                .accessibilityIdentifier("calendar.link")
            }
            if entry.startDate != nil, let days = MeetDays(start: entry.startDate, end: entry.endDate) {
                AddToCalendarButton(
                    t: t,
                    draft: CalendarDraft(
                        title: entry.title, days: days, place: entry.place,
                        notes: entry.sportityCode.map { t(.calendarSportity, ["code": $0]) }))
            }
        }
    }

    /// The section's tag, then the Sportity code when the meet has one.
    @ViewBuilder private var sectionAndCode: some View {
        CapsuleTag(text: section)
        if let code = entry.sportityCode {
            Text(t(.calendarSportity, ["code": code]))
                .font(Theme.TypeScale.note)
                .foregroundStyle(Theme.Palette.textSecondary)
        }
    }

    /// "Date à venir" with no start date, as the web shows it (`render.ts:1133-1137`).
    private var meta: String {
        let date = entry.startDate == nil ? t(.calendarDateTba) : t.dates(entry.startDate, entry.endDate)
        guard let place = entry.place else { return date }
        return "\(date) · \(place)"
    }

    private var section: String { sectionLabel(entry.section, t) }

    /// The safe links, labelled as the web labels them (`worker/i18n.ts` `calendarLinkLabel`).
    private var links: [(label: String, url: URL)] {
        entry.links.compactMap { link -> (label: String, url: URL)? in
            guard CalendarLinks.isSafe(link.url), let url = URL(string: link.url) else { return nil }
            switch CalendarLinks.kind(link.label, lang: t.lang) {
            case .invitation: return (t(.calendarLinkInvitation), url)
            case .registration: return (t(.calendarLinkRegistration), url)
            case .results: return (t(.calendarLinkResults), url)
            case .schedule: return (t(.calendarLinkSchedule), url)
            case .program: return (t(.calendarLinkProgram), url)
            case .eligibility: return (t(.calendarLinkEligibility), url)
            case .technical: return (t(.calendarLinkTechnical), url)
            case .details: return (t(.calendarLinkDetails), url)
            case .other: return (link.label, url)
            }
        }
    }
}

/// The section's name on a row's tag, under the month grid and in a day's VoiceOver label.
private func sectionLabel(_ section: CalendarSection, _ t: AppText) -> String {
    switch section {
    case .provincial: t(.calendarSectionProvincial)
    case .regional: t(.calendarSectionRegional)
    case .other, .unknown: t(.calendarSectionOther)
    }
}

/// A section's mark in the month grid: a disc for provincial, a triangle for regional, a hollow
/// square for other, each in its own colour too, so the shape tells them apart without the colour.
private struct SectionMark: View {
    let section: CalendarSection
    let size: CGFloat

    var body: some View {
        Image(systemName: symbol)
            .resizable()
            .scaledToFit()
            .fontWeight(.heavy)
            .foregroundStyle(colour)
            .frame(width: size, height: size)
    }

    private var symbol: String {
        switch section {
        case .provincial: "circle.fill"
        case .regional: "triangle.fill"
        case .other, .unknown: "square"
        }
    }

    private var colour: Color {
        switch section {
        case .provincial: Theme.Palette.brand
        case .regional: Theme.Palette.accent
        case .other, .unknown: Theme.Palette.textSecondary
        }
    }
}

/// What each mark of the month grid means: "Provincial", "Régional", "Autre", side by side, or one
/// per line at the accessibility text sizes. Hidden from VoiceOver, which hears a day's sections on
/// the day itself.
private struct SectionLegend: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .footnote) private var markSize: CGFloat = 8
    let t: AppText

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: Theme.Space.xs) { items }
            } else {
                HStack(spacing: Theme.Space.l) { items }
            }
        }
        .font(Theme.TypeScale.note)
        .foregroundStyle(Theme.Palette.textSecondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityHidden(true)
    }

    private var items: some View {
        ForEach([CalendarSection.provincial, .regional, .other], id: \.self) { section in
            HStack(spacing: Theme.Space.xs) {
                SectionMark(section: section, size: markSize)
                Text(sectionLabel(section, t))
            }
        }
    }
}

/// The month grid: the month's name between the previous and next buttons, the weekday initials,
/// one button per day, then the legend of the sections' marks. The buttons are borderless so that
/// each one, not the whole row, takes its tap.
private struct MonthGrid: View {
    let t: AppText
    let month: YearMonth
    let weeks: [[CalendarDay?]]
    let today: String
    let selected: String?
    let canGoBack: Bool
    let canGoForward: Bool
    let move: (YearMonth) -> Void
    let select: (String) -> Void

    var body: some View {
        VStack(spacing: Theme.Space.s) {
            HStack {
                Button {
                    move(month.previous)
                } label: {
                    Image(systemName: "chevron.left")
                        .foregroundStyle(canGoBack ? Theme.Palette.brand : Theme.Palette.textSecondary)
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.borderless)
                .disabled(!canGoBack)
                .accessibilityLabel(t(.calendarPrevMonth))
                .accessibilityIdentifier("calendar.prevMonth")
                Spacer()
                Text(CalendarMonth.title(month, lang: t.lang))
                    .font(Theme.TypeScale.rowTitle)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button {
                    move(month.next)
                } label: {
                    Image(systemName: "chevron.right")
                        .foregroundStyle(canGoForward ? Theme.Palette.brand : Theme.Palette.textSecondary)
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.borderless)
                .disabled(!canGoForward)
                .accessibilityLabel(t(.calendarNextMonth))
                .accessibilityIdentifier("calendar.nextMonth")
            }
            Grid(horizontalSpacing: 0, verticalSpacing: Theme.Space.xs) {
                GridRow {
                    ForEach(Array(CalendarMonth.weekdayInitials(lang: t.lang).enumerated()), id: \.offset) {
                        _, initial in
                        Text(initial)
                            .font(Theme.TypeScale.tag)
                            .foregroundStyle(Theme.Palette.textSecondary)
                            .frame(maxWidth: .infinity)
                    }
                }
                .accessibilityHidden(true)
                ForEach(Array(weeks.enumerated()), id: \.offset) { _, week in
                    GridRow {
                        ForEach(Array(week.enumerated()), id: \.offset) { _, cell in
                            if let cell {
                                DayCell(
                                    t: t, day: cell, isToday: cell.date == today,
                                    isSelected: cell.date == selected, select: select)
                            } else {
                                Color.clear
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .accessibilityHidden(true)
                            }
                        }
                    }
                }
            }
            SectionLegend(t: t)
        }
        .padding(.vertical, Theme.Space.xs)
    }
}

/// One day of the grid: its number, then its meets' section marks (three at most, `SectionMark`).
/// VoiceOver hears the date, the number of meets and their sections. A day without a meet is dimmed and
/// cannot be tapped. The number's circle is `size` across, or the column's width less 2 pt a side
/// when the column is narrower (the largest text sizes), so no circle runs into the next day. The
/// number keeps 4 pt clear of its circle's sides and shrinks to fit, so neighbouring two-digit
/// days keep a gap between them. VoiceOver says "aujourd'hui" on today, and skips any other day
/// without a meet.
private struct DayCell: View {
    let t: AppText
    let day: CalendarDay
    let isToday: Bool
    let isSelected: Bool
    let select: (String) -> Void
    /// The circle's side at most; a narrower column sets it instead.
    @ScaledMetric(relativeTo: .subheadline) private var size: CGFloat = 32
    /// A section mark's side, 12 pt at most so that three fit in a column.
    @ScaledMetric(relativeTo: .subheadline) private var scaledMark: CGFloat = 8
    private var markSize: CGFloat { min(scaledMark, 12) }

    var body: some View {
        if day.entries.isEmpty && !isToday {
            // Drawn but not there for VoiceOver: `accessibilityHidden` leaves a disabled button in the tree.
            button.accessibilityRepresentation { EmptyView() }
        } else {
            button
                .accessibilityLabel(Text(verbatim: "\(spokenDate), \(count)"))
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityIdentifier("calendar.day")
        }
    }

    private var button: some View {
        Button {
            select(day.date)
        } label: {
            VStack(spacing: Theme.Space.xxs) {
                Text(verbatim: "\(day.day)")
                    .font(isToday ? Theme.TypeScale.meta.weight(.bold) : Theme.TypeScale.meta)
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                    .foregroundStyle(numberColour)
                    .padding(.horizontal, Theme.Space.xs)
                    .frame(maxWidth: size, maxHeight: size)
                    .aspectRatio(1, contentMode: .fit)
                    .background {
                        if isSelected {
                            Circle().fill(Theme.Palette.brand)
                        } else if isToday {
                            Circle().strokeBorder(Theme.Palette.brand, lineWidth: 1.5)
                        }
                    }
                    .padding(.horizontal, 2)
                HStack(spacing: Theme.Space.xxs) {
                    ForEach(Array(day.entries.prefix(3).enumerated()), id: \.offset) { _, entry in
                        SectionMark(section: entry.section, size: markSize)
                    }
                }
                .frame(height: markSize)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .disabled(day.entries.isEmpty)
    }

    private var spokenDate: String {
        let date = t.dates(day.date, day.date)
        return isToday ? "\(date), \(t(.calendarToday))" : date
    }

    private var numberColour: Color {
        if isSelected { return Theme.Palette.onFill }
        return day.entries.isEmpty ? Theme.Palette.textSecondary : Theme.Palette.textPrimary
    }

    /// The number of meets, then each of their sections once: "2 compétitions, Provincial, Autre".
    private var count: String {
        let meets =
            switch day.entries.count {
            case 0: t(.calendarDayNone)
            case 1: t(.calendarDayOne)
            default: t(.calendarDayMany, ["count": "\(day.entries.count)"])
            }
        var sections: [String] = []
        for entry in day.entries {
            let label = sectionLabel(entry.section, t)
            if !sections.contains(label) { sections.append(label) }
        }
        return ([meets] + sections).joined(separator: ", ")
    }
}
