import DiveTenKit
import SwiftUI

/// The Cloudflare Access login in a web view. Access sends a login code by email; once signed in,
/// the page lands on `/api/v1/info` and the web view holds the `CF_Authorization` cookie.
struct SignInView: View {
    @Environment(AppModel.self) private var model
    private let t: AppText

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Text(t(.signInHint))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding()
                AccessWebView(url: model.signInURL) { token in
                    model.signedIn(token: token)
                }
                .accessibilityIdentifier("signin.webview")
            }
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
}
