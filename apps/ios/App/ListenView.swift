import SwiftUI
import SyncWaveKit

/// Join a room hosted from the web, a laptop, another phone or the desktop app, and keep it playing in the background.
struct ListenView: View {
    @StateObject private var session = ListenSession()
    @State private var server = UserDefaults.standard.string(forKey: "sw.server") ?? "https://"
    @State private var code = ""
    @State private var pin = ""
    @State private var name = UserDefaults.standard.string(forKey: "sw.name") ?? ListenSession.defaultName

    var body: some View {
        NavigationView {
            Form {
                if session.active { playing } else { joinForm }
            }
            .navigationTitle("SyncWave")
        }
        .navigationViewStyle(.stack)
    }

    private var joinForm: some View {
        Group {
            Section("Join a room") {
                TextField("Room code or link", text: $code)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                if session.info?.hasPin == true {
                    SecureField("Room PIN", text: $pin).keyboardType(.numberPad)
                }
                TextField("Your device name", text: $name)
            }
            Section("Relay") {
                TextField("https://relay.example.com", text: $server)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    .autocorrectionDisabled()
                Text("Not needed when you paste the room link. On the same Wi-Fi as a laptop running SyncWave, use http://its-ip:4000.")
                    .font(.footnote)
                    .foregroundColor(.secondary)
            }
            Section {
                Button(session.busy ? "Joining…" : "Join & turn on sound") {
                    UserDefaults.standard.set(name, forKey: "sw.name")
                    Task { await session.join(server: server, input: code, pin: pin, name: name) }
                }
                .disabled(session.busy || code.isEmpty)
                if !session.errorText.isEmpty { Text(session.errorText).foregroundColor(.red) }
            }
        }
    }

    private var playing: some View {
        let s = session.snapshot
        return Group {
            Section {
                Text(s.room.code).font(.system(size: 40, weight: .heavy, design: .monospaced))
                Label(status(s), systemImage: s.playing ? "speaker.wave.2.fill" : "hourglass")
                    .foregroundColor(s.playing ? .green : .secondary)
                if s.pending { Text("Waiting for the host to let you in…") }
            }
            Section("This device") {
                Toggle("Pause on this device", isOn: Binding(get: { session.localMuted }, set: { session.setLocalMuted($0) }))
                VStack(alignment: .leading) {
                    Text("Timing nudge: \(Int(s.me.offsetMs)) ms")
                    Slider(value: Binding(get: { s.me.offsetMs }, set: { session.setOffset($0) }), in: -500...500, step: 1)
                    Text("Move it if this speaker (a Bluetooth one, say) is a little early or late. The host can also calibrate it automatically.")
                        .font(.footnote).foregroundColor(.secondary)
                }
            }
            Section("Details") {
                row("Round trip to relay", "\(Int(s.rttMs)) ms")
                row("Output latency", "\(Int(session.latencyMs)) ms")
                row("Sync error", String(format: "%.1f ms", s.syncErrMs))
            }
            Section {
                Button("Leave room", role: .destructive) { session.leave() }
                Text("Sound keeps playing with the screen locked or the app in the background.")
                    .font(.footnote).foregroundColor(.secondary)
            }
        }
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack { Text(k); Spacer(); Text(v).foregroundColor(.secondary) }
    }

    private func status(_ s: ListenerSnapshot) -> String {
        if s.conn == .reconnecting { return "Reconnecting…" }
        if !s.joined { return "Connecting…" }
        if !s.room.streamActive { return s.room.adminOnline ? "Waiting for the host to start sharing" : "Waiting for the host" }
        return s.playing ? "Playing in sync" : "Buffering…"
    }
}
