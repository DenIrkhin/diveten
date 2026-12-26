import DiveTenKit
import SwiftUI

/// The rows of a request to DiveTen that a person answers: its button, an alert that says what will
/// happen and sends it, and the outcome, which replaces the button. After a failure the button stays,
/// under the outcome: on a diver's page these rows are the last, so words added below the button would
/// sit behind the tab bar.
struct RequestRows: View {
    @Environment(AppModel.self) private var model
    let t: AppText
    /// The button's accessibility identifier; the outcome's adds `.status`.
    let identifier: String
    let title: Word
    var note: Word? = nil
    var tint = Theme.Palette.brand
    let message: Word
    let received: Word
    let already: Word
    let send: (APIClient) async throws -> RequestAnswer
    @State private var asks = false
    @State private var sending = false
    @State private var outcome: Result<RequestAnswer, APIError>?

    var body: some View {
        if let outcome {
            Text(words(outcome))
                .font(Theme.TypeScale.note)
                .accessibilityIdentifier("\(identifier).status")
        }
        switch outcome {
        case .success(.received), .success(.already):
            EmptyView()
        default:
            Button {
                asks = true
            } label: {
                HStack {
                    VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                        Text(t(title))
                            .font(Theme.TypeScale.rowTitle)
                            .foregroundStyle(tint)
                        if let note {
                            Text(t(note))
                                .font(Theme.TypeScale.note)
                                .foregroundStyle(Theme.Palette.textSecondary)
                        }
                    }
                    if sending {
                        Spacer()
                        ProgressView()
                    }
                }
            }
            .disabled(sending)
            .accessibilityIdentifier(identifier)
            // An alert, not a confirmation dialog: its message and its buttons show the same way on
            // iPhone and iPad.
            .alert(t(title), isPresented: $asks) {
                Button(t(.requestSend)) { submit() }
                Button(t(.cancel), role: .cancel) {}
            } message: {
                Text(t(message))
            }
        }
    }

    private func submit() {
        sending = true
        outcome = nil
        Task {
            let next = await model.load(send)
            sending = false
            guard let next else { return }
            outcome = next
            model.announce(words(next), urgent: true)
        }
    }

    private func words(_ outcome: Result<RequestAnswer, APIError>) -> String {
        switch outcome {
        case .success(.received): t(received)
        case .success(.already): t(already)
        case .success(.unavailable): t(.requestUnavailable)
        case .failure(let error): error.message(t.lang)
        }
    }
}
