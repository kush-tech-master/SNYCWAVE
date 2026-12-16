import SwiftUI
import SyncWaveKit

/// Join a room hosted from the web, a laptop, another phone or the desktop app, and keep it playing in the background.
struct ListenView: View {
    @StateObject private var session = ListenSession()
    private let server = SW.relayURL
    @State private var code = ""
    @State private var pin = ""
    @State private var scanning = false
    @State private var name = UserDefaults.standard.string(forKey: "sw.name") ?? ListenSession.defaultName
    var body: some View {
        SwScreen {
            BrandHeader(subtitle: session.active ? "Connected to a room" : "Every speaker. One moment.")
            if session.active { playing } else { joinForm }
        }
        .sheet(isPresented: $scanning) {
            QRScanSheet { scanned in
                code = scanned
                UserDefaults.standard.set(name, forKey: "sw.name")
                Task { await session.join(server: server, input: scanned, pin: pin, name: name) }
            }
        }
    }

    private var joinForm: some View {
        Group {
            SwCard {
                SectionLabel("Join a room")
                SwField(title: "Room code or link", text: $code, prompt: "ABCDE", capitalization: .characters, big: true)
                if session.info?.hasPin == true {
                    SwField(title: "Room PIN", text: $pin, secure: true, keyboard: .numberPad).padding(.top, 12)
                }
                SwField(title: "Your device name", text: $name, capitalization: .words).padding(.top, 12)
                Button(session.busy ? "Joining…" : "Join & turn on sound") {
                    UserDefaults.standard.set(name, forKey: "sw.name")
                    Task { await session.join(server: server, input: code, pin: pin, name: name) }
                }
                .buttonStyle(GradientButtonStyle())
                .disabled(session.busy || code.isEmpty)
                .padding(.top, 20)
                Button { scanning = true } label: {
                    Label("Scan QR code", systemImage: "qrcode.viewfinder")
                }
                .buttonStyle(OutlineButtonStyle(color: SW.aqua)).padding(.top, 12)
            }
            if !session.errorText.isEmpty { Notice(text: session.errorText) }
        }
    }

    private var playing: some View {
        let s = session.snapshot
        let live = s.playing && !session.localMuted
        return Group {
            SwCard {
                HStack { Spacer(); WaveOrb(active: live); Spacer() }
                Text("ROOM").font(.caption).tracking(2).foregroundColor(SW.dim).frame(maxWidth: .infinity).padding(.top, 12)
                RoomCodeText(code: s.room.code)
                HStack { Spacer(); StatusPill(text: status(s), live: live); Spacer() }.padding(.top, 14)
            }
            SwCard {
                SectionLabel("This device")
                Toggle(isOn: Binding(get: { session.localMuted }, set: { session.setLocalMuted($0) })) {
                    Text("Pause on this device").foregroundColor(SW.text)
                }
                .toggleStyle(SwitchToggleStyle(tint: SW.violet))
                HStack {
                    Text("Timing nudge").foregroundColor(SW.text)
                    Spacer()
                    Text("\(Int(s.me.offsetMs)) ms").foregroundColor(SW.aqua).fontWeight(.semibold)
                }
                .padding(.top, 20)
                Slider(value: Binding(get: { s.me.offsetMs }, set: { session.setOffset($0) }), in: -500...500, step: 1)
                    .accentColor(SW.violet)
                Text("Move it if this speaker (a Bluetooth one, say) is a little early or late. The host can also calibrate it automatically.")
                    .font(.footnote).foregroundColor(SW.dim)
            }
            HStack(spacing: 12) {
                Stat(label: "Round trip", value: "\(Int(s.rttMs)) ms")
                Stat(label: "Output latency", value: "\(Int(session.latencyMs)) ms")
                Stat(label: "Sync error", value: String(format: "%.1f ms", s.syncErrMs))
            }
            Button("Leave room") { session.leave() }.buttonStyle(OutlineButtonStyle())
            Text("Sound keeps playing with the screen locked or the app in the background.")
                .font(.footnote).foregroundColor(SW.dim).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func status(_ s: ListenerSnapshot) -> String {
        if s.pending { return "Waiting for the host to let you in…" }
        if session.localMuted { return "Paused on this device" }
        if s.conn == .reconnecting { return "Reconnecting…" }
        if !s.joined { return "Connecting…" }
        if !s.room.streamActive { return s.room.adminOnline ? "Waiting for the host to start sharing" : "Waiting for the host" }
        return s.playing ? "Playing in sync" : "Buffering…"
    }
}
