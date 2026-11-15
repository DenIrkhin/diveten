import DiveTenKit
import SwiftUI

// The four list tabs. Each shows one plain list from its `APIClient` call; the screens cycle
// (`diveten-ios-screens`) replaces them.

struct MeetsTab: View {
    let t: AppText

    var body: some View {
        NavigationStack {
            RemoteContent(t: t, load: { try await $0.meets() }) { loaded in
                List(loaded.value.meets, id: \.slug) { meet in
                    Text(meet.name)
                }
                .overlay {
                    if loaded.value.meets.isEmpty {
                        ContentUnavailableView(t.empty, systemImage: "tray")
                    }
                }
            }
            .navigationTitle(t.meets)
        }
    }
}

struct CalendarTab: View {
    let t: AppText

    var body: some View {
        NavigationStack {
            RemoteContent(t: t, load: { try await $0.calendar() }) { loaded in
                List(loaded.value.entries, id: \.position) { entry in
                    Text(entry.title)
                }
                .overlay {
                    if loaded.value.entries.isEmpty {
                        ContentUnavailableView(t.calendarEmpty, systemImage: "calendar")
                    }
                }
            }
            .navigationTitle(t.calendar)
        }
    }
}

struct AthletesTab: View {
    private let t: AppText
    @State private var query = ""

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        NavigationStack {
            Group {
                if AthleteSearch.canSearch(query) {
                    RemoteContent(
                        t: t, key: query,
                        load: { [query] client in try await client.searchAthletes(query) }
                    ) { loaded in
                        List(loaded.value.athletes, id: \.id) { athlete in
                            Text(athlete.name)
                        }
                        .overlay {
                            if loaded.value.athletes.isEmpty {
                                ContentUnavailableView(t.noAthletes, systemImage: "person.slash")
                            }
                        }
                    }
                } else {
                    ContentUnavailableView(t.searchHint, systemImage: "magnifyingglass")
                }
            }
            .navigationTitle(t.athletes)
            .searchable(
                text: $query, placement: .navigationBarDrawer(displayMode: .always),
                prompt: t.searchLabel)
        }
    }
}

struct ClubsTab: View {
    let t: AppText

    var body: some View {
        NavigationStack {
            RemoteContent(t: t, load: { try await $0.clubs() }) { loaded in
                List(loaded.value.clubs, id: \.id) { club in
                    Text(club.name)
                }
                .overlay {
                    if loaded.value.clubs.isEmpty {
                        ContentUnavailableView(t.empty, systemImage: "tray")
                    }
                }
            }
            .navigationTitle(t.clubs)
        }
    }
}
