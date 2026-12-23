/// Whether the server is reachable. A failed request asks; while it is not, this keeps asking.
import Foundation
import Observation

@MainActor @Observable
public final class Connectivity {
    /// False in the offline mode as well.
    public private(set) var online = true
    /// The user wants this device to use no network.
    public private(set) var offlineMode = false
    @ObservationIgnored private let probe: @Sendable () async -> Bool
    @ObservationIgnored private let retry: Duration
    @ObservationIgnored private var listeners: [@MainActor (Bool) -> Void] = []
    @ObservationIgnored private var running: Task<Bool, Never>?
    @ObservationIgnored private var retrying: Task<Void, Never>?

    public init(retry: Duration = .seconds(5), probe: @escaping @Sendable () async -> Bool) {
        self.retry = retry
        self.probe = probe
    }

    public convenience init(api: API, offlineMode: Bool = false) {
        self.init {
            var request = api.request("GET", "/api/health")
            request.timeoutInterval = 5
            return await api.answers(request)
        }
        self.offlineMode = offlineMode
        online = !offlineMode
    }

    /// Off, the next probe says whether the server is there.
    public func setOfflineMode(_ on: Bool) {
        guard on != offlineMode else { return }
        offlineMode = on
        guard on else {
            Task { await check() }
            return
        }
        retrying?.cancel()
        retrying = nil
        tell(false)
    }

    public func onChange(_ listener: @escaping @MainActor (Bool) -> Void) {
        listeners.append(listener)
    }

    @discardableResult
    public func check() async -> Bool {
        if offlineMode { return false }
        if let running { return await running.value }
        let task = Task { await probe() }
        running = task
        let result = await task.value
        running = nil
        // The mode may have come on meanwhile.
        if offlineMode { return false }
        set(result)
        return result
    }

    private func set(_ value: Bool) {
        if !value && retrying == nil {
            retrying = Task { [weak self, retry] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: retry)
                    guard let self, !Task.isCancelled else { return }
                    if await self.check() { return }
                }
            }
        }
        if value {
            retrying?.cancel()
            retrying = nil
        }
        tell(value)
    }

    private func tell(_ value: Bool) {
        guard value != online else { return }
        online = value
        for listener in listeners { listener(value) }
    }

    public func stop() {
        retrying?.cancel()
        retrying = nil
        listeners = []
    }
}
