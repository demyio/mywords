import Capacitor
import Network
import SafariServices
import UIKit

@objc(MyWordsChatGPTPlugin)
final class MyWordsChatGPTPlugin: CAPPlugin, CAPBridgedPlugin, SFSafariViewControllerDelegate {
    let identifier = "MyWordsChatGPTPlugin"
    let jsName = "MyWordsChatGPT"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)!,
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise)!,
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise)!,
        CAPPluginMethod(name: "translate", returnType: CAPPluginReturnPromise)!,
    ]

    @MainActor private lazy var subscription = ChatGPTSubscription()
    @MainActor private var signInCall: CAPPluginCall?
    @MainActor private var signInTimeout: Task<Void, Never>?
    @MainActor private var listener: ChatGPTCallbackListener?
    @MainActor private weak var browser: SFSafariViewController?
    @MainActor private var refresh: Task<ChatGPTCredentials, Error>?
    @MainActor private var disconnecting = false
    @MainActor private var generation = UUID()

    @objc func status(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                let credentials = try ChatGPTKeychain.read()?.credentials
                let usable = credentials.map { $0.expiresAt > Date() || $0.refreshToken != nil } ?? false
                call.resolve(["connected": !disconnecting && usable])
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func signIn(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard signInCall == nil, !disconnecting, refresh == nil else { return reject(call, ChatGPTError.busy) }
            do {
                let connection = try ChatGPTKeychain.read()
                let hostID = installationHostID()
                let listener = try ChatGPTCallbackListener()
                signInCall = call
                self.listener = listener
                startSignInTimeout()
                observe(listener, hostID: hostID, connection: connection)
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard !disconnecting else { return reject(call, ChatGPTError.busy) }
            disconnecting = true
            defer { disconnecting = false }
            if signInCall != nil { finishSignIn(error: ChatGPTError.cancelled) }
            // Let an in-progress refresh persist its rotated token before revoking the session.
            _ = await refresh?.result
            generation = UUID()
            do {
                if var connection = try ChatGPTKeychain.read() {
                    let previous = connection
                    connection.credentials = nil
                    try ChatGPTKeychain.write(connection)
                    do { try await subscription.revoke(previous) }
                    catch { throw ChatGPTError.revocation }
                }
                call.resolve()
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func translate(_ call: CAPPluginCall) {
        Task { @MainActor in
            let english = call.getString("english")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !english.isEmpty, english.utf8.count <= 2_000 else { return reject(call, ChatGPTError.invalidInput) }
            guard !disconnecting, signInCall == nil else { return reject(call, ChatGPTError.busy) }
            let sessionGeneration = generation
            do {
                let credentials = try await activeCredentials()
                guard !disconnecting, generation == sessionGeneration else { throw ChatGPTError.signInRequired }
                let options: [String]
                do {
                    options = try await subscription.translate(english, credentials: credentials)
                } catch ChatGPTError.signInRequired {
                    guard !disconnecting, generation == sessionGeneration else { throw ChatGPTError.signInRequired }
                    let renewed = try await activeCredentials(replacing: credentials.accessToken)
                    guard !disconnecting, generation == sessionGeneration else { throw ChatGPTError.signInRequired }
                    options = try await subscription.translate(english, credentials: renewed)
                }
                guard !disconnecting, generation == sessionGeneration else { throw ChatGPTError.signInRequired }
                call.resolve(["options": options])
            } catch {
                if case ChatGPTError.signInRequired = error, !disconnecting, generation == sessionGeneration,
                   var connection = try? ChatGPTKeychain.read() {
                    connection.credentials = nil
                    do { try ChatGPTKeychain.write(connection) }
                    catch { return reject(call, error) }
                }
                reject(call, error)
            }
        }
    }

    func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
        Task { @MainActor in
            if browser === controller { finishSignIn(error: ChatGPTError.cancelled, dismissBrowser: false) }
        }
    }

    @MainActor
    private func startSignInTimeout() {
        signInTimeout = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(600))
            if !Task.isCancelled { self?.finishSignIn(error: ChatGPTError.timeout) }
        }
    }

    @MainActor
    private func observe(_ listener: ChatGPTCallbackListener, hostID: String, connection: ChatGPTConnection?) {
        listener.start { [weak self, weak listener] result in
            Task { @MainActor in
                guard let self, let listener, self.listener === listener, self.signInCall != nil else { return }
                do {
                    let port = try result.get()
                    let attempt = try ChatGPTAuthorization(port: port, hostID: hostID, connection: connection)
                    try self.presentBrowser(attempt, listener: listener)
                } catch {
                    self.finishSignIn(error: error)
                }
            }
        }
    }

    @MainActor
    private func presentBrowser(_ attempt: ChatGPTAuthorization, listener: ChatGPTCallbackListener) throws {
        guard let presenter = bridge?.viewController, presenter.viewIfLoaded?.window != nil,
              presenter.presentedViewController == nil else { throw ChatGPTError.callback }

        listener.accept(attempt: attempt) { [weak self, weak listener] items in
            Task { @MainActor in
                guard let self, let listener, self.listener === listener, self.signInCall != nil else { return }
                self.listener?.stop()
                self.browser?.delegate = nil
                self.browser?.dismiss(animated: true)
                self.browser = nil
                do {
                    let connection = try await self.subscription.exchange(items, authorization: attempt)
                    guard self.listener === listener, self.signInCall != nil else { return }
                    try ChatGPTKeychain.write(connection)
                    self.generation = UUID()
                    self.finishSignIn()
                } catch {
                    if self.listener === listener { self.finishSignIn(error: error) }
                }
            }
        }
        let browser = SFSafariViewController(url: attempt.url)
        browser.delegate = self
        browser.modalPresentationStyle = .fullScreen
        self.browser = browser
        presenter.present(browser, animated: true)
    }

    @MainActor
    private func finishSignIn(error: Error? = nil, dismissBrowser: Bool = true) {
        guard let call = signInCall else { return }
        signInCall = nil
        signInTimeout?.cancel()
        signInTimeout = nil
        listener?.stop()
        listener = nil
        browser?.delegate = nil
        if dismissBrowser { browser?.dismiss(animated: true) }
        browser = nil
        if let error { reject(call, error) } else { call.resolve() }
    }

    @MainActor
    private func activeCredentials(replacing accessToken: String? = nil) async throws -> ChatGPTCredentials {
        if let refresh { return try await refresh.value }
        guard let connection = try ChatGPTKeychain.read(), let credentials = connection.credentials else {
            throw ChatGPTError.signInRequired
        }
        if credentials.accessToken != accessToken,
           credentials.expiresAt.timeIntervalSinceNow > (credentials.refreshToken == nil ? 0 : 60) {
            return credentials
        }
        let renewal = Task { @MainActor in
            defer { refresh = nil }
            let renewed = try await subscription.refresh(connection, credentials: credentials)
            guard let updated = renewed.credentials else { throw ChatGPTError.signInRequired }
            try ChatGPTKeychain.write(renewed)
            return updated
        }
        refresh = renewal
        return try await renewal.value
    }

    private func installationHostID() -> String {
        let key = "chatgpt.installation-host-id"
        if let existing = UserDefaults.standard.string(forKey: key) { return existing }
        let created = "urn:uuid:" + UUID().uuidString.lowercased()
        UserDefaults.standard.set(created, forKey: key)
        return created
    }

    private func reject(_ call: CAPPluginCall, _ error: Error) {
        let safeError = error as? ChatGPTError ?? .callback
        call.reject(safeError.localizedDescription, safeError.bridgeCode)
    }
}

private final class ChatGPTCallbackListener {
    private let queue = DispatchQueue(label: "MyWords.ChatGPTCallback")
    private let listener: NWListener
    private var onCallback: (([URLQueryItem]) -> Void)?
    private var attempt: ChatGPTAuthorization?
    private var connections = [ObjectIdentifier: NWConnection]()

    init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }

    func start(_ ready: @escaping (Result<UInt16, Error>) -> Void) {
        listener.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                if let port = self?.listener.port?.rawValue { ready(.success(port)) }
                else { ready(.failure(ChatGPTError.callback)) }
            case .failed, .waiting:
                ready(.failure(ChatGPTError.callback))
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in self?.handle(connection) }
        listener.start(queue: queue)
    }

    func accept(attempt: ChatGPTAuthorization, callback: @escaping ([URLQueryItem]) -> Void) {
        queue.async {
            self.attempt = attempt
            self.onCallback = callback
        }
    }

    func stop() {
        queue.async {
            self.listener.cancel()
            self.listener.stateUpdateHandler = nil
            self.listener.newConnectionHandler = nil
            for connection in self.connections.values { connection.cancel() }
            self.connections.removeAll()
            self.onCallback = nil
            self.attempt = nil
        }
    }

    private func handle(_ connection: NWConnection) {
        guard connections.count < 8 else { connection.cancel(); return }
        let id = ObjectIdentifier(connection)
        connections[id] = connection
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 5) { [weak self, weak connection] in
            if let connection { self?.close(connection) }
        }
        receive(connection, previous: Data())
    }

    private func receive(_ connection: NWConnection, previous: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 4_096) { [weak self] bytes, _, complete, error in
            guard let self, self.connections[ObjectIdentifier(connection)] != nil else { return }
            let data = previous + (bytes ?? Data())
            guard error == nil, data.count <= 16_384 else { self.close(connection); return }
            if let end = data.range(of: Data("\r\n\r\n".utf8)) {
                self.respond(connection, head: Data(data[..<end.lowerBound]))
            } else if complete {
                self.close(connection)
            } else {
                self.receive(connection, previous: data)
            }
        }
    }

    private func respond(_ connection: NWConnection, head: Data) {
        var callback: (() -> Void)?
        if let port = listener.port?.rawValue, let attempt, let onCallback,
           let request = String(data: head, encoding: .utf8) {
            let lines = request.components(separatedBy: "\r\n")
            let requestLine = lines.first?.split(separator: " ") ?? []
            let hosts = lines.dropFirst().compactMap { line -> String? in
                let parts = line.split(separator: ":", maxSplits: 1)
                guard parts.count == 2, parts[0].lowercased() == "host" else { return nil }
                return parts[1].trimmingCharacters(in: .whitespaces)
            }
            if requestLine.count == 3, requestLine[0] == "GET", requestLine[2] == "HTTP/1.1",
               hosts == ["127.0.0.1:\(port)"], requestLine[1].hasPrefix("/auth/callback?"),
               let url = URLComponents(string: String(requestLine[1])),
               url.percentEncodedPath == "/auth/callback", url.fragment == nil,
               let items = url.queryItems, attempt.matches(items) {
                self.attempt = nil
                self.onCallback = nil
                callback = { onCallback(items) }
            }
        }
        let status = callback == nil ? "400 Bad Request" : "200 OK"
        let body = callback == nil ? "No matching sign-in attempt." : "Return to MyWords to complete sign-in."
        let response = [
            "HTTP/1.1 \(status)", "Content-Type: text/plain; charset=utf-8", "Content-Length: \(body.utf8.count)",
            "Connection: close", "Cache-Control: no-store", "Referrer-Policy: no-referrer",
            "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'", "", body,
        ].joined(separator: "\r\n")
        connection.send(content: Data(response.utf8), completion: .contentProcessed { [weak self] _ in
            self?.close(connection)
            callback?()
        })
    }

    private func close(_ connection: NWConnection) {
        connections.removeValue(forKey: ObjectIdentifier(connection))
        connection.cancel()
    }
}
