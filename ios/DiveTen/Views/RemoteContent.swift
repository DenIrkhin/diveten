import DiveTenKit
import SwiftUI

/// Loads one reply when it appears, and again when the token, `key` or Réessayer changes, on a pull
/// down and when the app comes back from the background. Shows a spinner, the reply, or the error in
/// the app's language (`ErrorView`); a pull or a return whose load fails keeps the reply shown. A
/// saved copy shows under the line "Affiché hors ligne, mis à jour le …". `onLoad` sees each reply
/// once it is shown. VoiceOver says an error as it replaces the spinner.
struct RemoteContent<Value: Sendable, Content: View>: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let key: String
    private let load: (APIClient) async throws -> Loaded<Value>
    private let onLoad: (Value) -> Void
    private let content: (Value) -> Content
    @State private var phase: Fetch<Value> = .loading
    /// The province `phase` was loaded in.
    @State private var loadedProvince: Province?
    @State private var attempt = 0
    #if DEBUG
    /// The loads this screen finished, for the UI tests (`remote.loads`).
    @State private var loads = 0
    #endif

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
        .refreshable { await reload() }
        .reloadOnReturn { await reload() }
        #if DEBUG
        .overlay(alignment: .topLeading) {
            if model.isUITesting {
                // The UI tests read the count; clear and 1 point high, so no screenshot shows it.
                Text(verbatim: "\(loads)")
                    .font(.system(size: 1))
                    .foregroundStyle(.clear)
                    .allowsHitTesting(false)
                    .accessibilityIdentifier("remote.loads")
            }
        }
        #endif
        .task(id: "\(key)|\(model.token ?? "")|\(model.province.rawValue)|\(attempt)") {
            // Another province: the last one's rows never stay while its own load.
            if let loadedProvince, loadedProvince != model.province { phase = .loading }
            loadedProvince = model.province
            guard let next = await model.fetch(load) else { return }
            show(next, keepingRows: false)
        }
    }

    /// A pull down or a return to the app: one new load.
    private func reload() async {
        guard let next = await model.fetch(load) else { return }
        show(next, keepingRows: true)
    }

    /// Shows a finished load: the reply, else the error, unless `keepingRows` and a reply is shown.
    private func show(_ next: Fetch<Value>, keepingRows: Bool) {
        #if DEBUG
        loads += 1
        #endif
        if keepingRows, case .failed = next, case .loaded = phase { return }
        phase = next
        if case .loaded(let value, _) = next { onLoad(value) }
        if !keepingRows, case .failed(let error) = next { model.announceError(error, in: t) }
    }
}

extension View {
    /// Runs `reload` each time the app comes back from the background (the Home Screen, another app).
    /// A launch or a glance at Control Center only makes the app inactive, so it runs nothing.
    func reloadOnReturn(_ reload: @escaping () async -> Void) -> some View {
        modifier(ReloadOnReturn(reload: reload))
    }
}

private struct ReloadOnReturn: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase
    let reload: () async -> Void
    @State private var wasInBackground = false
    @State private var returns = 0
    @State private var reloaded = 0

    func body(content: Content) -> some View {
        content
            .onChange(of: scenePhase) { _, phase in
                switch phase {
                case .background:
                    wasInBackground = true
                case .active where wasInBackground:
                    wasInBackground = false
                    returns += 1
                default:
                    break
                }
            }
            // A view that appears again later must not reload again for the same return.
            .task(id: returns) {
                guard returns > reloaded else { return }
                reloaded = returns
                await reload()
            }
    }
}
