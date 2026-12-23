/// Server-Sent Events over a `URLSession`.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct ServerEvent: Equatable, Sendable {
    public var type: String
    public var data: String
    /// `topic:version` when the event belongs to a topic.
    public var id: String
}

/// Splits the bytes of a stream into events.
public struct EventParser {
    private var line: [UInt8] = []
    private var afterReturn = false
    private var type = ""
    private var data: [String] = []
    private var id = ""

    public init() {}

    public mutating func feed(_ bytes: some Sequence<UInt8>) -> [ServerEvent] {
        var events: [ServerEvent] = []
        for byte in bytes {
            if byte == 0x0A && afterReturn {
                afterReturn = false
                continue
            }
            afterReturn = byte == 0x0D
            if byte != 0x0A && byte != 0x0D {
                line.append(byte)
                continue
            }
            if let event = finish(String(decoding: line, as: UTF8.self)) { events.append(event) }
            line.removeAll(keepingCapacity: true)
        }
        return events
    }

    private mutating func finish(_ line: String) -> ServerEvent? {
        if line.isEmpty {
            defer { (type, data) = ("", []) }
            guard !data.isEmpty else { return nil }
            return ServerEvent(type: type.isEmpty ? "message" : type, data: data.joined(separator: "\n"), id: id)
        }
        let parts = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
        var value = parts.count > 1 ? String(parts[1]) : ""
        if value.hasPrefix(" ") { value.removeFirst() }
        switch parts[0] {
        case "event": type = value
        case "data": data.append(value)
        case "id": id = value
        default: break
        }
        return nil
    }
}

public enum StreamMessage: Sendable {
    case event(ServerEvent)
    /// The connection ended; the status when the server refused it.
    case closed(status: Int?)
}

extension API {
    /// Whether `request` gets an answer that is not an error page.
    func answers(_ request: URLRequest) async -> Bool {
        guard !gate.isClosed, let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
        return ((response as? HTTPURLResponse)?.statusCode ?? 500) < 500
    }

    /// Opens an event stream. It ends with `closed`, or silently when the task that reads it is cancelled.
    public func events(_ path: String) -> AsyncStream<StreamMessage> {
        var request = request("GET", path)
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        // The server pings every 20 s.
        request.timeoutInterval = 60
        return AsyncStream { continuation in
            if gate.isClosed {
                continuation.yield(.closed(status: nil))
                return continuation.finish()
            }
            let reader = StreamReader(continuation)
            let configuration = URLSessionConfiguration.ephemeral
            configuration.urlCache = nil
            let session = URLSession(configuration: configuration, delegate: reader, delegateQueue: nil)
            session.dataTask(with: request).resume()
            continuation.onTermination = { _ in session.invalidateAndCancel() }
        }
    }
}

private final class StreamReader: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let continuation: AsyncStream<StreamMessage>.Continuation
    /// Only used on the serial delegate queue.
    private var parser = EventParser()
    private var refused: Int?

    init(_ continuation: AsyncStream<StreamMessage>.Continuation) {
        self.continuation = continuation
    }

    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status != 200 { refused = status }
        completionHandler(status == 200 ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        for event in parser.feed(data) { continuation.yield(.event(event)) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        continuation.yield(.closed(status: refused))
        continuation.finish()
        session.finishTasksAndInvalidate()
    }
}
