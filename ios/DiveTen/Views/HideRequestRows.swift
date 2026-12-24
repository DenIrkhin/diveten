import DiveTenKit
import SwiftUI

/// The rows at the foot of a diver's page that ask DiveTen to hide the profile. The button says that
/// nothing is hidden by the tap and that a person answers. Its alert sends the request, alone or with
/// a request to remove the sender's own sign-in; both are done by hand, from `/admin`. Once sent, the
/// outcome replaces the button. After a failure the button stays, under the outcome: the rows are the
/// page's last, so words added below it would sit behind the tab bar.
struct HideRequestRows: View {
    @Environment(AppModel.self) private var model
    let t: AppText
    let id: String
    @State private var asks = false
    @State private var sending = false
    @State private var outcome: Result<HideRequestAnswer, APIError>?

    var body: some View {
        if let outcome {
            Text(Self.words(outcome, t))
                .font(Theme.TypeScale.note)
                .accessibilityIdentifier("athlete.hide.status")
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
                        Text(t(.hideAsk))
                            .font(Theme.TypeScale.rowTitle)
                            .foregroundStyle(Theme.Palette.brand)
                        Text(t(.hideAskNote))
                            .font(Theme.TypeScale.note)
                            .foregroundStyle(Theme.Palette.textSecondary)
                    }
                    if sending {
                        Spacer()
                        ProgressView()
                    }
                }
            }
            .disabled(sending)
            .accessibilityIdentifier("athlete.hide")
            // An alert, not a confirmation dialog: its message and its three buttons show the same
            // way on iPhone and iPad.
            .alert(t(.hideAsk), isPresented: $asks) {
                Button(t(.hideSend)) { send(removeSignIn: false) }
                Button(t(.hideSendRemoveSignIn)) { send(removeSignIn: true) }
                Button(t(.cancel), role: .cancel) {}
            } message: {
                Text(t(.hideAskMessage))
            }
        }
    }

    private func send(removeSignIn: Bool) {
        sending = true
        outcome = nil
        Task {
            let next = await model.load { try await $0.requestHide(athlete: id, removeSignIn: removeSignIn) }
            sending = false
            guard let next else { return }
            outcome = next
            model.announce(Self.words(next, t), urgent: true)
        }
    }

    private static func words(_ outcome: Result<HideRequestAnswer, APIError>, _ t: AppText) -> String {
        switch outcome {
        case .success(.received): t(.hideReceived)
        case .success(.already): t(.hideAlready)
        case .success(.unavailable): t(.hideUnavailable)
        case .failure(let error): error.message(t.lang)
        }
    }
}
