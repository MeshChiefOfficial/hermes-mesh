// Hermes Mesh iOS (SwiftUI + WKWebView) — zero third-party dependencies.
// Features: Server URL onboarding (saved in UserDefaults), optional Face ID / Touch ID lock,
// microphone & speech permissions for Voice/Talk Call, pull-to-refresh, external link handling,
// and in-app file download sharing via UIActivityViewController.
import LocalAuthentication
import SwiftUI
import WebKit

final class HermesAppState: ObservableObject {
    @AppStorage("hermes_server_url") var serverURL: String = ""
    @AppStorage("hermes_biometric_lock") var biometricLock: Bool = false
    @Published var unlocked: Bool = true
    @Published var authError: String? = nil

    func authenticateIfNeeded() {
        guard biometricLock, !serverURL.isEmpty else {
            unlocked = true
            return
        }
        unlocked = false
        let ctx = LAContext()
        var err: NSError?
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else {
            unlocked = true
            return
        }
        ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock Hermes Mesh") { ok, evalErr in
            DispatchQueue.main.async {
                self.unlocked = ok
                self.authError = ok ? nil : (evalErr?.localizedDescription ?? "Authentication failed")
            }
        }
    }
}

struct HermesWebView: UIViewRepresentable {
    let url: URL
    let onResetHost: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onResetHost: onResetHost) }

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.websiteDataStore = .default()
        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.navigationDelegate = context.coordinator
        wv.uiDelegate = context.coordinator
        wv.allowsBackForwardNavigationGestures = true
        wv.scrollView.bounces = true

        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.handleRefresh(_:)), for: .valueChanged)
        wv.scrollView.refreshControl = refresh
        context.coordinator.webView = wv

        wv.load(URLRequest(url: url))
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        weak var webView: WKWebView?
        let onResetHost: () -> Void
        private var downloadDestination: URL?

        init(onResetHost: @escaping () -> Void) { self.onResetHost = onResetHost }

        @objc func handleRefresh(_ sender: UIRefreshControl) {
            webView?.reload()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { sender.endRefreshing() }
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if let target = navigationAction.request.url {
                if target.path == "/android/connection" {
                    onResetHost()
                    decisionHandler(.cancel)
                    return
                }
                if navigationAction.targetFrame == nil, let scheme = target.scheme, scheme.hasPrefix("http") {
                    UIApplication.shared.open(target)
                    decisionHandler(.cancel)
                    return
                }
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            if !navigationResponse.canShowMIMEType {
                decisionHandler(.download)
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(suggestedFilename)
            try? FileManager.default.removeItem(at: tmp)
            downloadDestination = tmp
            completionHandler(tmp)
        }

        func downloadDidFinish(_ download: WKDownload) {
            guard let fileURL = downloadDestination else { return }
            DispatchQueue.main.async {
                guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
                      let root = scene.windows.first?.rootViewController else { return }
                let sheet = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
                root.present(sheet, animated: true)
            }
        }

        @available(iOS 15.0, *)
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(.grant)
        }
    }
}

struct SetupView: View {
    @ObservedObject var state: HermesAppState
    @State private var draftURL: String = ""
    @State private var errorMsg: String? = nil

    var body: some View {
        NavigationView {
            Form {
                Section(header: Text("Hermes Mesh Server"), footer: Text("Enter your private Tailscale or HTTPS server URL (e.g. https://my-server.ts.net:8749/hermes-mesh/app).")) {
                    TextField("https://your-host.ts.net:8749/hermes-mesh/app", text: $draftURL)
                        .keyboardType(.URL)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                }
                Section(header: Text("Security")) {
                    Toggle("Require Face ID / Passcode", isOn: $state.biometricLock)
                }
                if let errorMsg {
                    Text(errorMsg).foregroundColor(.red).font(.footnote)
                }
                Button("Connect to Hermes Mesh") {
                    var trimmed = draftURL.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty && !trimmed.contains("/hermes-mesh/app") {
                        trimmed = trimmed.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/hermes-mesh/app"
                    }
                    guard let u = URL(string: trimmed), ["https", "http"].contains(u.scheme?.lowercased() ?? "") else {
                        errorMsg = "Please enter a valid https:// URL."
                        return
                    }
                    errorMsg = nil
                    state.serverURL = trimmed
                    state.unlocked = true
                }
                .buttonStyle(.borderedProminent)
            }
            .navigationTitle("Hermes Mesh")
        }
        .onAppear { draftURL = state.serverURL }
    }
}

@main
struct HermesMeshApp: App {
    @StateObject private var state = HermesAppState()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            if state.serverURL.isEmpty || URL(string: state.serverURL) == nil {
                SetupView(state: state)
            } else if !state.unlocked {
                VStack(spacing: 16) {
                    Image(systemName: "lock.shield.fill").font(.system(size: 48)).foregroundColor(.indigo)
                    Text("Hermes Mesh Locked").font(.title2).bold()
                    if let err = state.authError { Text(err).font(.footnote).foregroundColor(.secondary) }
                    Button("Unlock") { state.authenticateIfNeeded() }.buttonStyle(.borderedProminent)
                }
                .onAppear { state.authenticateIfNeeded() }
            } else if let url = URL(string: state.serverURL) {
                HermesWebView(url: url, onResetHost: { state.serverURL = "" })
                    .ignoresSafeArea(edges: .bottom)
            }
        }
        .onChange(of: scenePhase) { phase in
            if phase == .background && state.biometricLock { state.unlocked = false }
            if phase == .active && !state.unlocked { state.authenticateIfNeeded() }
        }
    }
}
