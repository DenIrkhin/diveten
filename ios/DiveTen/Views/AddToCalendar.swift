import DiveTenKit
import EventKit
import EventKitUI
import Foundation
import SwiftUI

/// A meet as the system's event editor opens with it: an all-day event.
struct CalendarDraft {
    let title: String
    let days: MeetDays
    let place: String?
    let notes: String?
}

/// "Ajouter au calendrier": opens the system's event editor filled with the meet, where the person
/// saves or cancels. The editor runs outside the app, so the app asks for no calendar permission and
/// reads no calendar.
struct AddToCalendarButton: View {
    private let t: AppText
    private let draft: CalendarDraft
    @State private var isEditing = false

    init(t: AppText, draft: CalendarDraft) {
        self.t = t
        self.draft = draft
    }

    var body: some View {
        Button {
            isEditing = true
        } label: {
            Label(t(.addToCalendar), systemImage: "calendar.badge.plus")
                .frame(minHeight: 44)
        }
        .buttonStyle(.borderless)
        .foregroundStyle(Theme.Palette.brand)
        .accessibilityLabel(Text(verbatim: "\(t(.addToCalendar)), \(draft.title)"))
        .accessibilityIdentifier("calendar.add")
        .sheet(isPresented: $isEditing) {
            EventEditor(draft: draft)
                .ignoresSafeArea()
        }
    }
}

private struct EventEditor: UIViewControllerRepresentable {
    @Environment(\.dismiss) private var dismiss
    let draft: CalendarDraft

    func makeCoordinator() -> Coordinator {
        Coordinator(dismiss: dismiss)
    }

    func makeUIViewController(context: Context) -> EKEventEditViewController {
        let store = EKEventStore()
        let event = EKEvent(eventStore: store)
        // The meet's days in the phone's own time zone; an all-day event's end day is included.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        event.title = draft.title
        event.isAllDay = true
        event.startDate = calendar.date(from: draft.days.first)
        event.endDate = calendar.date(from: draft.days.last)
        event.location = draft.place
        event.notes = draft.notes
        let editor = EKEventEditViewController()
        editor.eventStore = store
        editor.event = event
        editor.editViewDelegate = context.coordinator
        return editor
    }

    func updateUIViewController(_ editor: EKEventEditViewController, context: Context) {}

    final class Coordinator: NSObject, EKEventEditViewDelegate {
        private let dismiss: DismissAction

        init(dismiss: DismissAction) {
            self.dismiss = dismiss
        }

        func eventEditViewController(
            _ controller: EKEventEditViewController, didCompleteWith action: EKEventEditViewAction
        ) {
            dismiss()
        }
    }
}
