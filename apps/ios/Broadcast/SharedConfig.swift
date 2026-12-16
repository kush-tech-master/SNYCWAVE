import Foundation

/// Credentials handed from the app to the broadcast extension through the App Group container.
public struct SharedConfig: Codable {
    public static let group = "group.com.syncwave.host"
    private static let key = "room-config"

    public var server: String
    public var code: String
    public var adminKey: String
    public var deviceName: String

    public func save() {
        guard let d = UserDefaults(suiteName: Self.group), let data = try? JSONEncoder().encode(self) else { return }
        d.set(data, forKey: Self.key)
    }

    public static func load() -> SharedConfig? {
        guard let d = UserDefaults(suiteName: group), let data = d.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(SharedConfig.self, from: data)
    }
}
