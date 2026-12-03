// Optional iOS SwiftUI + WKWebView starter template for Mac/Xcode users.
// Replace HOST_ORIGIN with your own Hermes Mesh host URL and hit Run in Xcode.
import SwiftUI
import WebKit

struct HermesWebView: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.load(URLRequest(url: url))
        return wv
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

@main
struct HermesMeshApp: App {
    private let hostOrigin = "https://YOUR-HOST.ts.net:8749/hermes-mesh/app"
    var body: some Scene {
        WindowGroup {
            if let u = URL(string: hostOrigin) {
                HermesWebView(url: u).ignoresSafeArea()
            }
        }
    }
}
