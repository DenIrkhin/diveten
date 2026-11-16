import DiveTenKit
import SwiftUI

/// Loads one reply when it appears, and again when the token, `key` or Réessayer changes. Shows a
/// spinner, the reply, or the error in the app's language (`ErrorView`). A saved copy shows under
/// the line "Affiché hors ligne, mis à jour le …". `onLoad` sees each reply once it is shown.
struct RemoteContent<Value: Sendable, Content: View>: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let key: String
    private let load: (APIClient) async throws -> Loaded<Value>
    private let onLoad: (Value) -> Void
    private let content: (Value) -> Content
    @State private var phase: Fetch<Value> = .loading
    @State private var attempt = 0

    init(
        t: AppText, key: String = "", load: @escaping (APIClient) async throws -> Loaded<Value>,
        onLoad: @escaping (Value) -> Void = { _ in },
        @ViewBuilder content: @escaping (Value) -> Content
    ) {
        self.t = t
        self.key = key
        self.load = load
        self.onLoad = onLoad
        self.content = content
    }

    var body: some View {
        Group {
            switch phase {
            case .loading:
                ProgressView(t(.loading))
                    .tint(Theme.Palette.brand)
            case .loaded(let value, let saved):
                content(value)
                    .safeAreaInset(edge: .top, spacing: 0) {
                        if let saved {
                            SavedCopyLine(t: t, saved: saved)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal)
                                .padding(.vertical, Theme.Space.s)
                                .background(Theme.Palette.warningSurface, ignoresSafeAreaEdges: [])
                        }
                    }
            case .failed(let error):
                ErrorView(t: t, error: error) {
                    phase = .loading
                    attempt += 1
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.Palette.background)
        .task(id: "\(key)|\(model.token ?? "")|\(attempt)") {
            guard let next = await model.fetch(load) else { return }
            phase = next
            if case .loaded(let value, _) = next { onLoad(value) }
        }
    }
}
