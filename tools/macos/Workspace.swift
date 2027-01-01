import AppKit
import WebKit

// No native scripting bridge. The same authenticated loopback UI is also used by the CLI.
final class Workspace: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let window: NSWindow
    let view: WKWebView
    var onLoaded: (() -> Void)?
    private var children: [Workspace] = []
    private weak var owner: Workspace?
    private let port: Int
    private var loadingFirstPage = false

    init(configuration: WKWebViewConfiguration = WKWebViewConfiguration(), port: Int = 4288) {
        self.port = port
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820),
                          styleMask: [.titled,.closable,.miniaturizable,.resizable],
                          backing: .buffered, defer: false)
        view = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 540, height: 420)
        window.collectionBehavior = [.fullScreenPrimary]
        window.title = "LaserLab"
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(srgbRed: 0.04, green: 0.07, blue: 0.11, alpha: 1)
        view.underPageBackgroundColor = window.backgroundColor
        window.contentView = view
        window.delegate = self
        view.navigationDelegate = self
        view.uiDelegate = self
        if let screen = NSScreen.main {
            let frame = screen.visibleFrame
            window.setContentSize(NSSize(width: min(1380, frame.width * 0.93), height: min(930, frame.height * 0.88)))
        }
        window.center()
    }

    static func addMenus(to main: NSMenu) {
        func menu(_ name: String) -> NSMenu {
            let m = NSMenu(title: name)
            let item = NSMenuItem()
            item.submenu = m
            main.addItem(item)
            return m
        }
        let edit = menu("Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        for (name, action, key) in [("Cut","cut:","x"), ("Copy","copy:","c"), ("Paste","paste:","v"), ("Select All","selectAll:","a")] {
            edit.addItem(withTitle: name, action: Selector(action), keyEquivalent: key)
        }
        let display = menu("View")
        display.addItem(withTitle: "Reload", action: #selector(reloadWorkspace(_:)), keyEquivalent: "r")
        display.addItem(withTitle: "Actual Size", action: #selector(normalSize(_:)), keyEquivalent: "0")
        display.addItem(withTitle: "Zoom In", action: #selector(bigger(_:)), keyEquivalent: "=")
        display.addItem(withTitle: "Zoom Out", action: #selector(smaller(_:)), keyEquivalent: "-")
        let windows = menu("Window")
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
    }

    @objc func reloadWorkspace(_ sender: Any?) { view.reload() }
    @objc func normalSize(_ sender: Any?) { view.pageZoom = 1 }
    @objc func bigger(_ sender: Any?) { view.pageZoom = min(2, view.pageZoom + 0.1) }
    @objc func smaller(_ sender: Any?) { view.pageZoom = max(0.6, view.pageZoom - 0.1) }

    func start(_ ticket: String) {
        _ = window.setFrameAutosaveName("LaserLabWorkspace")
        loadingFirstPage = true
        show()
        let url = URL(string: "http://127.0.0.1:4288/lab#access=" + ticket)!
        view.load(URLRequest(url: url))
    }

    func show() {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(view)
        NSApp.activate(ignoringOtherApps: true)
    }

    func close() {
        for child in children { child.close() }
        children.removeAll()
        view.stopLoading()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        window.delegate = nil
        window.close()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if let parent = owner {
            parent.children.removeAll { $0 === self }
            close()
        } else {
            // Closing the main window keeps jobs running. Dock click brings the same view back.
            window.orderOut(nil)
        }
        return false
    }

    private func local(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == "127.0.0.1" && url.port == port && url.user == nil && url.password == nil
    }

    private func external(_ url: URL, _ action: WKNavigationAction) {
        guard action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
              url.scheme == "https" || url.scheme == "http", url.host != nil, url.user == nil, url.password == nil else { return }
        NSWorkspace.shared.open(url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.shouldPerformDownload && (local(url) || url.scheme == "blob") {
            decisionHandler(.download)
        } else if action.targetFrame?.isMainFrame != true || local(url) || url.absoluteString == "about:blank" {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            external(url, action)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url, action.sourceFrame.isMainFrame else { return nil }
        guard url.scheme == "http", url.host == "127.0.0.1", let destination = url.port,
              destination == port || action.navigationType == .linkActivated else {
            external(url, action)
            return nil
        }
        let child = Workspace(configuration: configuration, port: destination)
        child.owner = self
        children.append(child)
        child.window.title = "LaserLab Preview"
        child.show()
        return child.view
    }

    func webViewDidClose(_ webView: WKWebView) { if owner != nil { window.performClose(nil) } }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if loadingFirstPage { confirmReady(120) }
    }

    // Report successful rendering only once there is an authenticated editor, never its contents.
    private func confirmReady(_ attempts: Int) {
        guard loadingFirstPage, attempts > 0, let url = view.url, local(url) else { return }
        view.evaluateJavaScript("!location.hash && !!document.querySelector('textarea[aria-label=Message]')") { [weak self] value, _ in
            guard let self = self, self.loadingFirstPage else { return }
            if value as? Bool == true {
                self.loadingFirstPage = false
                self.onLoaded?()
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now()+0.25) { [weak self] in self?.confirmReady(attempts-1) }
            }
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard frame.isMainFrame else { completionHandler(); return }
        let dialog = NSAlert()
        dialog.messageText = message
        dialog.addButton(withTitle: "OK")
        dialog.beginSheetModal(for: window) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard frame.isMainFrame else { completionHandler(false); return }
        let dialog = NSAlert()
        dialog.messageText = message
        dialog.addButton(withTitle: "OK")
        dialog.addButton(withTitle: "Cancel")
        dialog.beginSheetModal(for: window) { result in completionHandler(result == .alertFirstButtonReturn) }
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        if response.isForMainFrame && (!response.canShowMIMEType || disposition.lowercased().hasPrefix("attachment")) {
            decisionHandler(.download)
        } else { decisionHandler(.allow) }
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }
}
