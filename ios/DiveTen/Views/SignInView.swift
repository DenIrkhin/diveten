import AuthenticationServices
import SwiftUI

/// The welcome page, in place of the tabs while there is no token and the site asks for one: at first launch, after Sign out,
/// after leaving the sample data, and when Access refuses the token. One tap on "Se connecter"
/// starts the login (`AppModel.signIn(with:)`: Safari's ephemeral login sheet, where a passkey or an
/// emailed code both work, then the code exchange of api/v1/README.md, App sign-in). Under it,
/// "Explorer avec des données d'exemple" opens the app on the bundled sample replies instead. VoiceOver
/// says a failed sign-in as it shows.
struct SignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    private let t: AppText

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        ScrollView {
            VStack(spacing: Theme.Space.l) {
                Text(verbatim: "DiveTen")
                    .font(Theme.TypeScale.appTitle)
                    .foregroundStyle(Theme.Palette.brand)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("signin.title")
                Text(t(.signInHint))
                    .font(Theme.TypeScale.body)
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("signin.hint")
                Button {
                    // Copied out of the environment before the task starts, as Swift 6 asks.
                    let session = webAuthenticationSession
                    Task {
                        await model.signIn(with: session)
                        // Said here, not on a change of `signInFailed`: a second failure that comes at once
                        // leaves no change to observe.
                        if model.signInFailed { model.announce(t(.signInFailed), urgent: true) }
                    }
                } label: {
                    Text(t(.signIn))
                        .foregroundStyle(Theme.Palette.onFill)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(model.isSigningIn)
                .accessibilityIdentifier("signin.start")
                .signInProofValue(model)
                if model.signInFailed {
                    Text(t(.signInFailed))
                        .font(Theme.TypeScale.note)
                        .foregroundStyle(Theme.Palette.danger)
                        .accessibilityIdentifier("signin.error")
                }
                Button(t(.sampleExplore)) { model.startSampleMode() }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .accessibilityIdentifier("signin.sample")
            }
            .frame(maxWidth: 480)
            .padding()
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("signin.welcome")
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .scrollBounceBehavior(.basedOnSize)
        .background(Theme.Palette.background)
    }
}

private extension View {
    /// UI tests read the sign-in state through the start button's accessibility value (Debug only).
    @ViewBuilder
    func signInProofValue(_ model: AppModel) -> some View {
        #if DEBUG
        accessibilityValue(model.uiTestSignInProof)
        #else
        self
        #endif
    }
}
