import AppKit
import Foundation

// The Finder launcher owns only the worker it starts. All app data stays in the
// selected LaserLab checkout, just as it does for the Windows and CLI launchers.
final class Launcher: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 476, height: 264),
                                  styleMask: [.titled, .closable, .miniaturizable],
                                  backing: .buffered, defer: false)
    private let title = NSTextField(labelWithString: "Starting LaserLab")
    private let detail = NSTextField(wrappingLabelWithString: "")
    private let progress = NSProgressIndicator()
    private let primary = NSButton()
    private let secondary = NSButton()
    private var worker: Process?
    private var signalMonitor: DispatchSourceSignal?
    private var ready = false
    private var stopping = false
    private var log: FileHandle?
    private var logURL: URL?
    private var workspace: URL?
    private var failure: String?
    private let packaged = Bundle.main.url(forResource: "workspace", withExtension: "zip") != nil
    private let home = URL(string: "http://127.0.0.1:4288/lab")!

    func applicationDidFinishLaunching(_ note: Notification) {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        let menu = NSMenu()
        menu.addItem(withTitle: "Quit LaserLab", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = menu
        NSApp.mainMenu = main
        window.title = "LaserLab"
        window.delegate = self
        window.isReleasedWhenClosed = false
        let icon = NSImageView(frame: NSRect(x: 24, y: 173, width: 64, height: 64))
        icon.image = NSApp.applicationIconImage
        title.frame = NSRect(x: 104, y: 190, width: 350, height: 30)
        title.font = NSFont.systemFont(ofSize: 21, weight: .semibold)
        detail.frame = NSRect(x: 30, y: 86, width: 416, height: 77)
        detail.font = NSFont.systemFont(ofSize: 14)
        detail.textColor = .secondaryLabelColor
        progress.frame = NSRect(x: 30, y: 78, width: 416, height: 8)
        progress.isIndeterminate = true
        primary.frame = NSRect(x: 262, y: 20, width: 190, height: 38)
        secondary.frame = NSRect(x: 24, y: 20, width: 144, height: 38)
        for button in [primary, secondary] {
            button.bezelStyle = .rounded
            button.target = self
        }
        primary.keyEquivalent = "\r"
        primary.action = #selector(action)
        secondary.action = #selector(showLog)
        secondary.title = "View Log"
        for view in [icon, title, detail, progress, primary, secondary] as [NSView] {
            window.contentView?.addSubview(view)
        }
        // Finder and the test runner can terminate the app without leaving a server behind.
        signal(SIGTERM, SIG_IGN)
        let monitor = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        monitor.setEventHandler { [weak self] in
            self?.stopping = true
            NSApp.terminate(nil)
        }
        monitor.resume()
        signalMonitor = monitor
        present()
        launch()
    }

    private func present() {
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func valid(_ folder: URL) -> Bool {
        let fm = FileManager.default
        return ["start.mjs", "package.json", "package-lock.json", "server/index.ts", "tools/build-ui.mjs"].allSatisfy {
            fm.isReadableFile(atPath: folder.appendingPathComponent($0).path)
        } && fm.isWritableFile(atPath: folder.path)
    }

    private func chooseWorkspace() -> URL? {
        let adjacent = Bundle.main.bundleURL.deletingLastPathComponent()
        if valid(adjacent) { return adjacent }
        // Finder may isolate an app downloaded from the internet from its sibling files.
        if let last = UserDefaults.standard.url(forKey: "LaserLabFolder"), valid(last) { return last }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.message = "Select the extracted LaserLab folder containing start.mjs. Only choose a copy you trust."
        panel.prompt = "Use LaserLab Folder"
        guard panel.runModal() == .OK, let folder = panel.url else { return nil }
        if valid(folder) { UserDefaults.standard.set(folder, forKey: "LaserLabFolder") }
        return folder
    }

    private func launch() {
        guard worker == nil else { return }
        ready = false
        failure = nil
        title.stringValue = "Starting LaserLab"
        detail.stringValue = "The first launch downloads Node.js and Chromium and builds the workspace. Keep this window open. This can take a few minutes."
        progress.isHidden = false
        progress.startAnimation(nil)
        primary.title = "Starting…"
        primary.isEnabled = false
        secondary.isEnabled = false
        if packaged {
            let folder = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Application Support/LaserLab/Desktop", isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                        attributes: [.posixPermissions: 0o700])
            } catch {
                fail("Couldn’t create your LaserLab folder in Application Support. Check permissions and disk space.")
                return
            }
            workspace = folder
        } else {
            guard let root = chooseWorkspace() else { NSApp.terminate(nil); return }
            guard valid(root) else {
                fail("Select the entire extracted LaserLab folder in a writable location. Keep the files together.")
                return
            }
            workspace = root
        }
        checkPort()
    }

    private func checkPort() {
        var request = URLRequest(url: URL(string: "/health", relativeTo: home)!)
        request.timeoutInterval = 2
        request.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: request) { data, response, error in
            DispatchQueue.main.async {
                if self.stopping { return }
                if let error = error as? URLError, error.code == .cannotConnectToHost {
                    self.startWorker()
                } else if let bytes = data, let payload = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                          payload["service"] as? String == "LaserLab" {
                    self.markReady(existing: true)
                    NSWorkspace.shared.open(self.home)
                } else {
                    self.fail("Port 4288 is already in use or unavailable. Close the other service and try again.")
                }
            }
        }.resume()
    }

    private func startWorker() {
        guard let root = workspace, let script = Bundle.main.url(forResource: packaged ? "install" : "setup", withExtension: "sh") else {
            fail("The launcher is incomplete. Extract a fresh download and try again.")
            return
        }
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        task.arguments = [script.path]
        task.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        for key in ["BASH_ENV", "ENV", "LASERLAB_PORT", "LASERLAB_TEST", "LASERLAB_HEADLESS"] {
            env.removeValue(forKey: key)
        }
        task.environment = env
        task.standardInput = FileHandle.nullDevice
        let output = Pipe()
        task.standardOutput = output
        task.standardError = output
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/LaserLab")
        let url = dir.appendingPathComponent("Launcher.log")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if FileManager.default.createFile(atPath: url.path, contents: nil, attributes: [.posixPermissions: 0o600]) {
            logURL = url
            log = try? FileHandle(forWritingTo: url)
        }
        do {
            try task.run()
            worker = task
            secondary.isEnabled = log != nil
        } catch {
            fail("Couldn’t start the setup helper. Re-extract the ZIP and check access to this folder.")
            return
        }
        // Read complete lines in order, even when a process splits a progress update across writes.
        DispatchQueue.global(qos: .utility).async {
            var buffer = Data()
            let pipe = output.fileHandleForReading
            while true {
                let chunk = pipe.availableData
                if chunk.isEmpty { break }
                buffer.append(chunk)
                while let n = buffer.firstIndex(of: 10) {
                    let line = String(decoding: buffer[..<n], as: UTF8.self)
                    buffer.removeSubrange(...n)
                    DispatchQueue.main.async { self.receive(line) }
                }
            }
            task.waitUntilExit()
            let lastLine = String(decoding: buffer, as: UTF8.self)
            DispatchQueue.main.async {
                if !lastLine.isEmpty { self.receive(lastLine) }
                self.worker = nil
                try? self.log?.close()
                self.log = nil
                if self.stopping { NSApp.terminate(nil); return }
                if task.terminationStatus == 0 && self.ready {
                    self.markReady(existing: true)
                } else {
                    self.fail(self.failure ?? "LaserLab stopped. Check your connection and available disk space, then try again. The local log has details.")
                }
            }
        }
    }

    private func receive(_ line: String) {
        guard !stopping else { return }
        if !ready { try? log?.write(contentsOf: Data((line + "\n").utf8)) }
        if line.hasPrefix("LL_STEP ") { title.stringValue = String(line.dropFirst(8)) }
        if line.hasPrefix("LL_ERROR ") { failure = String(line.dropFirst(9)) }
        if line.hasPrefix("Installing locked dependencies") { title.stringValue = "Installing packages…" }
        if line.hasPrefix("Building LaserLab") { title.stringValue = "Building LaserLab…" }
        if line.hasPrefix("LaserLab is available at ") { markReady(existing: false) }
        if line == "LaserLab is already running." { markReady(existing: true) }
    }

    private func markReady(existing: Bool) {
        ready = true
        title.stringValue = "LaserLab is running"
        detail.stringValue = existing
            ? "Another LaserLab session is running. You can open its workspace here. Quitting this launcher will leave that session running."
            : "Your workspace opens in the browser. Keep LaserLab running while you work. You can minimize this window and reopen it from the Dock."
        progress.stopAnimation(nil)
        progress.isHidden = true
        primary.title = "Open Workspace"
        primary.isEnabled = true
        secondary.title = "Quit LaserLab"
        secondary.isEnabled = true
    }

    private func fail(_ message: String) {
        ready = false
        title.stringValue = "Couldn’t start LaserLab"
        detail.stringValue = message
        progress.stopAnimation(nil)
        progress.isHidden = true
        primary.title = "Try Again"
        primary.isEnabled = true
        secondary.title = "View Log"
        secondary.isEnabled = logURL != nil
    }

    @objc private func action() {
        if ready { NSWorkspace.shared.open(home) } else { launch() }
    }

    @objc private func showLog() {
        if ready { NSApp.terminate(nil) }
        else if let url = logURL { NSWorkspace.shared.open(url) }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        if ready { NSWorkspace.shared.open(home) }
        return true
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        NSApp.terminate(nil)
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let task = worker, task.isRunning else { return .terminateNow }
        if !stopping {
            let prompt = NSAlert()
            prompt.messageText = ready ? "Stop LaserLab?" : "Stop setup?"
            prompt.informativeText = ready
                ? "Running jobs may be interrupted. Finish any work you want to keep before quitting."
                : "Double-click LaserLab again to resume setup."
            prompt.addButton(withTitle: "Keep Running")
            prompt.addButton(withTitle: "Stop and Quit")
            if prompt.runModal() != .alertSecondButtonReturn { return .terminateCancel }
        }
        stopping = true
        if !task.isRunning { return .terminateNow }
        title.stringValue = "Stopping LaserLab…"
        detail.stringValue = "Waiting for the local workspace to close."
        primary.isEnabled = false
        secondary.isEnabled = false
        try? log?.write(contentsOf: Data("Stopping the local worker.\n".utf8))
        let pid = task.processIdentifier
        if getpgid(pid) == pid && pid != getpgrp() {
            killpg(pid, SIGTERM)
        } else {
            task.terminate()
        }
        // Stay in the regular event loop while the output reader and Process
        // deliver the exit. A nested modal termination loop can block both.
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
            guard self.stopping else { return }
            if task.isRunning {
                try? self.log?.write(contentsOf: Data("Requesting an interrupt.\n".utf8))
                task.interrupt()
            } else {
                NSApp.terminate(nil)
            }
        }
        return .terminateCancel
    }
}

let app = NSApplication.shared
let launcher = Launcher()
app.setActivationPolicy(.regular)
app.delegate = launcher
app.run()
