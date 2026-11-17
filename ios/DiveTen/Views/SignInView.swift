import AuthenticationServices
import DiveTenKit
import SwiftUI

/// The sign-in sheet. "Se connecter" opens the Cloudflare Access login in Safari's login sheet
/// (`ASWebAuthenticationSession` through SwiftUI's `webAuthenticationSession`, sharing Safari's
/// cookies), where a passkey or an emailed code both work. The Worker's `/api/v1/app-sign-in` then
/// hands the Access token back on `diveten://signed-in` (api/v1/README.md, App sign-in). Under it,
/// "Explorer avec des données d'exemple" opens the app on the bundled sample replies instead.
struct SignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var isSigningIn = false
    @State private var failed = false
    private let t: AppText

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: Theme.Space.l) {
                Text(t(.signInHint))
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .multilineTextAlignment(.center)
                Button {
                    // Copied out of the environment before the task starts, as Swift 6 asks.
                    let session = webAuthenticationSession
                    Task { await signIn(with: session) }
                } label: {
                    Text(t(.signIn))
                        .foregroundStyle(Theme.Palette.onFill)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(isSigningIn)
                .accessibilityIdentifier("signin.start")
                if failed {
                    Text(t(.signInFailed))
                        .font(Theme.TypeScale.note)
                        .foregroundStyle(Theme.Palette.danger)
                        .accessibilityIdentifier("signin.error")
                }
                Button(t(.sampleExplore)) { model.startSampleMode() }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .accessibilityIdentifier("signin.sample")
                Spacer()
            }
            .frame(maxWidth: .infinity)
            .padding()
            .background(Theme.Palette.background)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("signin.sheet")
            .navigationTitle(t(.signInTitle))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(t(.cancel)) { model.isSignInShown = false }
                        .accessibilityIdentifier("signin.cancel")
                }
            }
        }
    }

    /// Opens the Access login in Safari's sheet with a new `state`. When the person closes the sheet,
    /// this sheet stays as it was; any other failure, or a callback without the sent `state` and a
    /// token, shows `signInFailed`.
    private func signIn(with session: WebAuthenticationSession) async {
        isSigningIn = true
        failed = false
        defer { isSigningIn = false }
        let state = AccessToken.newState()
        do {
            let callback = try await session.authenticate(
                using: AccessToken.signInURL(site: AppModel.siteURL, state: state),
                callback: .customScheme(AccessToken.callbackScheme),
                preferredBrowserSession: .shared,
                additionalHeaderFields: [:])
            guard let token = AccessToken.from(callback: callback, state: state) else {
                failed = true
                return
            }
            model.signedIn(token: token)
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            // Closed by the person: no error.
        } catch {
            failed = true
        }
    }
}
