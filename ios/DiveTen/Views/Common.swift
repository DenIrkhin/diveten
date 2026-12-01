import AuthenticationServices
import DiveTenKit
import SwiftUI

/// A screen a row opens. Each tab's `NavigationStack` shows these through `destinations(_:)`.
enum Destination: Hashable {
    case meet(slug: String)
    case event(slug: String, event: Int)
    case entry(slug: String, event: Int, entry: Int)
    case athlete(id: String)
    case club(id: String)
}

extension View {
    /// The screens a row of any tab can open.
    func destinations(_ t: AppText) -> some View {
        navigationDestination(for: Destination.self) { destination in
            switch destination {
            case .meet(let slug):
                MeetView(t: t, slug: slug)
            case .event(let slug, let event):
                EventView(t: t, slug: slug, ordinal: event)
            case .entry(let slug, let event, let entry):
                EntryView(t: t, slug: slug, event: event, entry: entry)
            case .athlete(let id):
                AthleteView(t: t, id: id)
            case .club(let id):
                ClubView(t: t, id: id)
            }
        }
    }
}

/// A search box with an accessibility identifier, which SwiftUI's `.searchable` field lacks. The
/// return key closes the keyboard.
struct SearchField: View {
    let prompt: String
    @Binding var text: String
    let id: String
    let clearLabel: String

    var body: some View {
        HStack {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(Theme.Palette.textSecondary)
                .accessibilityHidden(true)
            TextField(prompt, text: $text)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .accessibilityIdentifier(id)
            if !text.isEmpty {
                Button {
                    text = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                }
                .buttonStyle(.borderless)
                .foregroundStyle(Theme.Palette.textSecondary)
                .frame(minWidth: 44, minHeight: 44)
                .accessibilityLabel(clearLabel)
            }
        }
        .frame(minHeight: 44)
    }
}

/// An entry's place as the web's rank badge (`worker/app/render.ts:197-214`): a medal and the rank
/// for 1 to 3, the printed rank with V for a visitor, HC for an exhibition entry. The medal is
/// colour and symbol; VoiceOver hears the rank and the words.
struct RankText: View {
    let t: AppText
    let rank: Int?
    let status: EntryStatus
    @ScaledMetric(relativeTo: .subheadline) var badgeSize: CGFloat = 30

    var body: some View {
        if status == .exhibition {
            Text(t(.exhibition))
                .font(Theme.TypeScale.tag)
                .foregroundStyle(Theme.Palette.textSecondary)
                .accessibilityLabel(t(.exhibitionTitle))
        } else if let rank {
            HStack(spacing: Theme.Space.xs) {
                if status != .visitor, (1...3).contains(rank) {
                    let medal = Theme.Palette.medal(rank)
                    Image(systemName: "medal.fill")
                        .foregroundStyle(medal.ring)
                        .accessibilityHidden(true)
                    Text(verbatim: "\(rank)")
                        .font(Theme.TypeScale.badge)
                        .foregroundStyle(Theme.Palette.onMedal)
                        .padding(.horizontal, Theme.Space.xs)
                        .frame(minWidth: badgeSize, minHeight: badgeSize)
                        .background(medal.fill, in: Capsule())
                        .overlay(Capsule().strokeBorder(medal.ring, lineWidth: 1.5))
                } else {
                    Text(verbatim: "\(rank)")
                        .font(Theme.TypeScale.badge)
                        .padding(.horizontal, Theme.Space.xs)
                        .frame(minWidth: badgeSize, minHeight: badgeSize)
                        .background(Theme.Palette.surfaceRaised, in: Capsule())
                }
                if status == .visitor {
                    Text(t(.visitor))
                        .font(Theme.TypeScale.tag)
                        .accessibilityLabel(t(.visitorTitle))
                }
            }
        }
    }
}

/// A club's name; it opens the club's page when the club is known.
struct ClubLink: View {
    let name: String
    let id: String?

    var body: some View {
        if let id {
            NavigationLink(value: Destination.club(id: id)) {
                Label(name, systemImage: "building.2")
            }
            .accessibilityIdentifier("club.link")
        } else {
            Label(name, systemImage: "building.2")
        }
    }
}

/// "Affiché hors ligne, mis à jour le …" above a reply that came from the device.
struct SavedCopyLine: View {
    let t: AppText
    let saved: SavedCopy

    var body: some View {
        Label {
            Text(t(.savedCopy, ["date": t.dateTime(saved.savedAt)]))
                .accessibilityIdentifier("offline.banner")
        } icon: {
            Image(systemName: "wifi.slash")
                .foregroundStyle(Theme.Palette.warning)
                .accessibilityHidden(true)
        }
        .font(Theme.TypeScale.note)
    }
}

/// A reply's error: the sentence, with Se connecter for a sign-in error, else Réessayer, right under it.
struct ErrorView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    private let t: AppText
    private let error: APIError
    private let retry: () -> Void

    init(t: AppText, error: APIError, retry: @escaping () -> Void) {
        self.t = t
        self.error = error
        self.retry = retry
    }

    var body: some View {
        ContentUnavailableView {
            Label {
                Text(error.message(t.lang))
            } icon: {
                Image(systemName: "exclamationmark.triangle")
                    .foregroundStyle(Theme.Palette.warning)
            }
        } actions: {
            if error == .signInNeeded {
                Button {
                    // Copied out of the environment before the task starts, as Swift 6 asks.
                    let session = webAuthenticationSession
                    Task { await model.signIn(with: session) }
                } label: {
                    Text(t(.signIn))
                        .foregroundStyle(Theme.Palette.onFill)
                }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(model.isSigningIn)
                    .accessibilityIdentifier("load.signIn")
            } else {
                Button(t(.retry), action: retry)
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .accessibilityIdentifier("load.retry")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("load.error")
    }
}

/// A reply shown as rows of a list: a spinner row, then the saved-copy line and the rows, or the
/// error with Se connecter or Réessayer. The caller runs the load.
struct FetchRows<Value: Sendable, Content: View>: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    private let t: AppText
    private let fetch: Fetch<Value>
    private let retry: () -> Void
    private let content: (Value) -> Content

    init(
        t: AppText, fetch: Fetch<Value>, retry: @escaping () -> Void,
        @ViewBuilder content: @escaping (Value) -> Content
    ) {
        self.t = t
        self.fetch = fetch
        self.retry = retry
        self.content = content
    }

    var body: some View {
        switch fetch {
        case .loading:
            ProgressView(t(.loading))
                .tint(Theme.Palette.brand)
        case .loaded(let value, let saved):
            if let saved {
                SavedCopyLine(t: t, saved: saved)
            }
            content(value)
        case .failed(let error):
            Text(error.message(t.lang))
                .foregroundStyle(Theme.Palette.textSecondary)
                .accessibilityIdentifier("load.error")
            if error == .signInNeeded {
                Button(t(.signIn)) {
                    let session = webAuthenticationSession
                    Task { await model.signIn(with: session) }
                }
                    .frame(minHeight: 44)
                    .foregroundStyle(Theme.Palette.brand)
                    .disabled(model.isSigningIn)
                    .accessibilityIdentifier("load.signIn")
            } else {
                Button(t(.retry), action: retry)
                    .frame(minHeight: 44)
                    .foregroundStyle(Theme.Palette.brand)
                    .accessibilityIdentifier("load.retry")
            }
        }
    }
}
