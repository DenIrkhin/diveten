import DiveTenKit
import SwiftUI

/// Loads one API reply when it appears, and again when the token or `key` changes. Shows a spinner,
/// the reply, or the error in the app's language. After a sign-in error it offers the sign-in sheet.
struct RemoteContent<Value: Sendable, Content: View>: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let key: String
    private let load: (APIClient) async throws -> Value
    private let content: (Value) -> Content
    @State private var phase: Phase = .loading

    private enum Phase {
        case loading
        case loaded(Value)
        case failed(APIError)
    }

    init(
        t: AppText, key: String = "", load: @escaping (APIClient) async throws -> Value,
        @ViewBuilder content: @escaping (Value) -> Content
    ) {
        self.t = t
        self.key = key
        self.load = load
        self.content = content
    }

    var body: some View {
        Group {
            switch phase {
            case .loading:
                ProgressView(t.loading)
            case .loaded(let value):
                content(value)
            case .failed(let error):
                VStack(spacing: 16) {
                    ContentUnavailableView(error.message(t.lang), systemImage: "exclamationmark.triangle")
                    if error == .signInNeeded {
                        Button(t.signIn) { model.isSignInShown = true }
                            .buttonStyle(.borderedProminent)
                            .accessibilityIdentifier("load.signIn")
                    }
                }
            }
        }
        .task(id: "\(key)|\(model.token ?? "")") {
            switch await model.load(load) {
            case .success(let value)?:
                phase = .loaded(value)
            case .failure(let error)?:
                phase = .failed(error)
            case nil:
                break
            }
        }
    }
}
