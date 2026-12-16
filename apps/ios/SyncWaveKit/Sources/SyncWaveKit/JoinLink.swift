import Foundation

/// Understands what people paste or scan into the "join" box: a bare code (`k7m2q`), or the full link the web host
/// shows (`https://relay.example.com/room/K7M2Q`, also `http://192.168.1.20:3000/room/K7M2Q` on a LAN).
public enum JoinLink {
    public struct Parsed: Equatable { public let code: String; public let server: URL? }

    public static func parse(_ input: String) -> Parsed? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if let url = URL(string: text), let host = url.host, !host.isEmpty {
            let parts = url.pathComponents.filter { $0 != "/" }
            if let i = parts.firstIndex(where: { $0 == "room" || $0 == "r" || $0 == "join" }), i + 1 < parts.count {
                let code = RoomCode.normalize(parts[i + 1])
                if RoomCode.isValid(code) {
                    var c = URLComponents()
                    c.scheme = url.scheme
                    c.host = host
                    c.port = url.port
                    return Parsed(code: code, server: c.url)
                }
            }
            return nil
        }
        let code = RoomCode.normalize(text)
        return RoomCode.isValid(code) ? Parsed(code: code, server: nil) : nil
    }
}
