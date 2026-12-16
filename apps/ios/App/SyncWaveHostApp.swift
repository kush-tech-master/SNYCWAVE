import ReplayKit
import SwiftUI
import SyncWaveKit

@main
struct SyncWaveHostApp: App {
    var body: some Scene {
        WindowGroup {
            TabView {
                ListenView().tabItem { Label("Listen", systemImage: "speaker.wave.2") }
                ContentView().tabItem { Label("Host", systemImage: "dot.radiowaves.left.and.right") }
            }
        }
    }
}

/// Wraps the system broadcast picker (the only way to start a ReplayKit broadcast).
struct BroadcastPicker: UIViewRepresentable {
    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let v = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 64, height: 64))
        v.preferredExtension = "com.syncwave.host.broadcast"
        v.showsMicrophoneButton = false
        return v
    }
    func updateUIView(_ uiView: RPSystemBroadcastPickerView, context: Context) {}
}

struct ContentView: View {
    @State private var server = UserDefaults.standard.string(forKey: "server") ?? "https://"
    @State private var code = ""
    @State private var busy = false
    @State private var error = ""

    var body: some View {
        NavigationView {
            Form {
                Section("Relay") {
                    TextField("https://relay.example.com", text: $server)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        .autocorrectionDisabled()
                }
                Section("Room") {
                    if code.isEmpty {
                        Button(busy ? "Creating…" : "Create a room") { Task { await create() } }.disabled(busy)
                    } else {
                        Text(code).font(.system(size: 40, weight: .heavy, design: .monospaced))
                        Text("Phones join at \(server) with this code.").font(.footnote)
                    }
                }
                if !code.isEmpty {
                    Section("Share this iPhone's audio") {
                        HStack {
                            Text("Tap, then “Start Broadcast”")
                            Spacer()
                            BroadcastPicker().frame(width: 64, height: 64)
                        }
                        Text("Everything this iPhone plays (except apps that block capture) streams to the room until you stop the broadcast from the red status bar.")
                            .font(.footnote)
                    }
                }
                if !error.isEmpty { Text(error).foregroundColor(.red) }
            }
            .navigationTitle("SyncWave Host")
        }
    }

    private func create() async {
        busy = true
        defer { busy = false }
        error = ""
        guard let url = URL(string: server) else { error = "Enter a valid relay URL."; return }
        do {
            let room = try await RelayHost.createRoom(base: url)
            SharedConfig(server: server, code: room.code, adminKey: room.adminKey, deviceName: UIDevice.current.name).save()
            UserDefaults.standard.set(server, forKey: "server")
            code = room.code
        } catch {
            self.error = "Could not create a room: \(error)"
        }
    }
}
