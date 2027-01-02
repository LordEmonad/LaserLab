import Foundation
import Security

// Only the worker we launch has the other end of this pipe. There is no
// command-line reader, clipboard bridge, or webview access to Keychain.
enum Fortytwo {
    private static let queue = DispatchQueue(label: "lol.emonad.laserlab.keychain")
    private static let service = "lol.emonad.laserlab.fortytwo"

    static func handle(_ line: String, reply: FileHandle) {
        queue.async {
            guard line.hasPrefix("LL_VAULT "), line.utf8.count < 4096,
                  let fields = try? JSONSerialization.jsonObject(with: Data(line.dropFirst(9).utf8)) as? [String:String],
                  let workspace = fields["workspace"], UUID(uuidString: workspace) != nil,
                  let id = fields["id"], UUID(uuidString: id) != nil else { return }
            var result = [ "id": id, "status": "error" ]
            var query: [String:Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: workspace
            ]
            switch fields["action"] {
            case "read":
                query[kSecReturnData as String] = true
                query[kSecMatchLimit as String] = kSecMatchLimitOne
                var item: CFTypeRef?
                let status = SecItemCopyMatching(query as CFDictionary, &item)
                if status == errSecItemNotFound {
                    result["status"] = "empty"
                } else if status == errSecSuccess, let data = item as? Data,
                          let key = String(data: data, encoding: .utf8), data.count <= 1024 {
                    result["status"] = "ok"
                    result["key"] = key
                }
            case "save":
                if let key = fields["key"], (20...1024).contains(key.utf8.count) {
                    let data = Data(key.utf8)
                    let update = [kSecValueData as String: data]
                    var status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
                    if status == errSecItemNotFound {
                        query[kSecValueData as String] = data
                        query[kSecAttrLabel as String] = "LaserLab · Fortytwo API key"
                        status = SecItemAdd(query as CFDictionary, nil)
                    }
                    if status == errSecSuccess { result["status"] = "ok" }
                }
            case "remove":
                let status = SecItemDelete(query as CFDictionary)
                if status == errSecSuccess || status == errSecItemNotFound { result["status"] = "ok" }
            default: break
            }
            guard var bytes = try? JSONSerialization.data(withJSONObject: result) else { return }
            bytes.append(10)
            try? reply.write(contentsOf: bytes)
        }
    }
}
