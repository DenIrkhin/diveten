import AuthenticationServices
import DiveTenKit
import SwiftUI

/// The sign-in sheet. "Se connecter" opens the Cloudflare Access login in Safari's login sheet
/// (`ASWebAuthenticationSession` through SwiftUI's `webAuthenticationSession`, ephemeral: it shares no
/// cookies with Safari, so no Access cookie stays there and every sign-in asks again for a passkey or
/// an emailed code, even on a shared device), where a passkey or an emailed code both work. The
/// Worker's `/api/v1/app-sign-in/start`
/// then redirects to the HTTPS callback `https://diveten.com/api/v1/app-sign-in/callback`, which
/// carries a one-time code in its fragment; the app trades the code and its PKCE verifier for the
/// Access token at `/api/v1/app-sign-in/exchange` (api/v1/README.md, App sign-in). Under it,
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
                .signInProofValue(model)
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

    /// Opens the Access login in Safari's sheet with a new `state` and PKCE challenge, then trades
    /// the code in the HTTPS callback for the token. When the person closes the sheet, this sheet
    /// stays as it was; any other failure, a callback without the sent `state` and a code, or a
    /// refused exchange shows `signInFailed` and sends no authenticated request.
    private func signIn(with session: WebAuthenticationSession) async {
        isSigningIn = true
        failed = false
        defer { isSigningIn = false }
        let state = AccessToken.newState()
        let verifier = AccessToken.newCodeVerifier()
        let challenge = AccessToken.codeChallenge(for: verifier)
        do {
            #if DEBUG
            // UI tests never open the real browser session: the seam returns a fixed callback or a cancel.
            let callback: URL
            if model.isUITesting {
                guard case .callback(let url)? = model.uiTestSignIn?(state) else { return }
                callback = url
            } else {
                callback = try await authenticate(session, state: state, challenge: challenge)
            }
            #else
            let callback = try await authenticate(session, state: state, challenge: challenge)
            #endif
            guard let code = AccessToken.code(from: callback, state: state),
                let token = await model.exchangeSignInCode(code, codeVerifier: verifier)
            else {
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

    private func authenticate(_ session: WebAuthenticationSession, state: String, challenge: String) async throws -> URL {
        try await session.authenticate(
            using: AccessToken.signInURL(site: AppModel.siteURL, state: state, codeChallenge: challenge),
            callback: .https(host: AccessToken.callbackHost, path: AccessToken.callbackPath),
            preferredBrowserSession: .ephemeral,
            additionalHeaderFields: [:])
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
