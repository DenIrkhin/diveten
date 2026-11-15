import DiveTenKit
import SwiftUI
import WebKit

/// A `WKWebView` on the default website data store. After each page load that ends on the DiveTen
/// host, it reads that host's `CF_Authorization` cookie and hands the value over once.
struct AccessWebView: UIViewRepresentable {
    let url: URL
    let onToken: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onToken: onToken)
    }

    func makeUIView(context: Context) -> WKWebView {
        let webView = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        webView.navigationDelegate = context.coordinator
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        private let onToken: (String) -> Void
        private var handedOver = false

        init(onToken: @escaping (String) -> Void) {
            self.onToken = onToken
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            // Only once Access has let the page through to DiveTen: a cookie Access rejects sends
            // the page back to cloudflareaccess.com, and nothing is handed over.
            guard webView.url?.host() == AppModel.siteHost else { return }
            Task {
                let cookies = await webView.configuration.websiteDataStore.httpCookieStore.allCookies()
                guard !handedOver,
                    let token = AccessToken.from(cookies: cookies, host: AppModel.siteHost)
                else { return }
                handedOver = true
                onToken(token)
            }
        }
    }
}
