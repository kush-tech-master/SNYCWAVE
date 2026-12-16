import Foundation
import Security

struct SavedRoom: Identifiable, Hashable {
    let id: String
    let name: String
    let code: String
    let hasPin: Bool
}

/// Sign-in and saved rooms against the relay's account API (bearer tokens, `x-client: native`).
@MainActor
final class Account: ObservableObject {
    @Published private(set) var name: String?
    private let base = URL(string: SW.relayURL)!

    init() { name = Keychain.get("refresh") != nil ? UserDefaults.standard.string(forKey: "sw.accountName") : nil }

    struct Failure: LocalizedError { let message: String; var errorDescription: String? { message } }

    private func call(_ path: String, method: String = "GET", body: [String: Any]? = nil, token: String? = nil) async throws -> (Int, Data) {
        var req = URLRequest(url: base.appendingPathComponent(path))
        req.httpMethod = method
        req.setValue("native", forHTTPHeaderField: "x-client")
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        if method != "GET" { req.httpBody = try JSONSerialization.data(withJSONObject: body ?? [:]) }
        let (data, res) = try await URLSession.shared.data(for: req)
        return ((res as? HTTPURLResponse)?.statusCode ?? 0, data)
    }

    private func check(_ r: (Int, Data)) throws -> Data {
        guard (200..<300).contains(r.0) else {
            let msg = ((try? JSONSerialization.jsonObject(with: r.1)) as? [String: Any])?["error"] as? String
            throw Failure(message: msg ?? "Relay returned HTTP \(r.0)")
        }
        return r.1
    }

    private func store(_ data: Data) throws {
        guard let j = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let at = j["accessToken"] as? String, let rt = j["refreshToken"] as? String else { throw Failure(message: "Unexpected reply from the relay.") }
        Keychain.set("access", at)
        Keychain.set("refresh", rt)
        let n = (j["user"] as? [String: Any])?["displayName"] as? String ?? ""
        UserDefaults.standard.set(n, forKey: "sw.accountName")
        name = n
    }

    func signIn(email: String, password: String, displayName: String?) async throws {
        var body: [String: Any] = ["email": email.trimmingCharacters(in: .whitespaces), "password": password]
        if let displayName { body["displayName"] = displayName.trimmingCharacters(in: .whitespaces) }
        try store(check(await call(displayName == nil ? "api/auth/login" : "api/auth/register", method: "POST", body: body)))
    }

    func signOut() async {
        if let rt = Keychain.get("refresh") { _ = try? await call("api/auth/logout", method: "POST", body: ["refreshToken": rt]) }
        Keychain.delete("access"); Keychain.delete("refresh")
        name = nil
    }

    /// Authenticated call; refreshes the tokens once on 401.
    private func authed(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> Data {
        var r = try await call(path, method: method, body: body, token: Keychain.get("access"))
        if r.0 == 401, let rt = Keychain.get("refresh") {
            let rr = try await call("api/auth/refresh", method: "POST", body: ["refreshToken": rt])
            if rr.0 == 200 {
                try store(rr.1)
                r = try await call(path, method: method, body: body, token: Keychain.get("access"))
            }
            if r.0 == 401 { Keychain.delete("access"); Keychain.delete("refresh"); name = nil; throw Failure(message: "Please sign in again.") }
        }
        return try check(r)
    }

    func savedRooms() async throws -> [SavedRoom] {
        let data = try await authed("api/saved-rooms")
        let rooms = ((try JSONSerialization.jsonObject(with: data)) as? [String: Any])?["rooms"] as? [[String: Any]] ?? []
        return rooms.compactMap { r in
            guard let id = r["id"] as? String, let n = r["name"] as? String, let c = r["code"] as? String else { return nil }
            return SavedRoom(id: id, name: n, code: c, hasPin: r["hasPin"] as? Bool ?? false)
        }
    }

    func createSaved(name: String) async throws { _ = try await authed("api/saved-rooms", method: "POST", body: ["name": name.trimmingCharacters(in: .whitespaces)]) }
    func deleteSaved(_ id: String) async throws { _ = try await authed("api/saved-rooms/\(id)", method: "DELETE") }

    func open(_ id: String) async throws -> (code: String, adminKey: String) {
        let data = try await authed("api/saved-rooms/\(id)/open", method: "POST")
        guard let j = try JSONSerialization.jsonObject(with: data) as? [String: Any], let c = j["code"] as? String, let k = j["adminKey"] as? String else {
            throw Failure(message: "Unexpected reply from the relay.")
        }
        return (c, k)
    }
}

/// Minimal Keychain string store for the session tokens.
enum Keychain {
    private static func query(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.syncwave.host", kSecAttrAccount as String: key]
    }
    static func set(_ key: String, _ value: String) {
        delete(key)
        var q = query(key)
        q[kSecValueData as String] = Data(value.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(q as CFDictionary, nil)
    }
    static func get(_ key: String) -> String? {
        var q = query(key)
        q[kSecReturnData as String] = true
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
    static func delete(_ key: String) { SecItemDelete(query(key) as CFDictionary) }
}
