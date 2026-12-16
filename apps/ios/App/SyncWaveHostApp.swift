import ReplayKit
import SwiftUI
import SyncWaveKit

@main
struct SyncWaveHostApp: App {
    init() {
        let bar = UITabBarAppearance()
        bar.configureWithOpaqueBackground()
        bar.backgroundColor = UIColor(SW.card)
        bar.shadowColor = UIColor(SW.outline.opacity(0.5))
        let dim = UIColor(SW.dim), on = UIColor(SW.aqua)
        for item in [bar.stackedLayoutAppearance, bar.inlineLayoutAppearance, bar.compactInlineLayoutAppearance] {
            item.normal.iconColor = dim
            item.normal.titleTextAttributes = [.foregroundColor: dim]
            item.selected.iconColor = on
            item.selected.titleTextAttributes = [.foregroundColor: on]
        }
        UITabBar.appearance().standardAppearance = bar
        UITabBar.appearance().scrollEdgeAppearance = bar
    }

    var body: some Scene {
        WindowGroup {
            TabView {
                ListenView().tabItem { Label("Listen", systemImage: "headphones") }
                ContentView().tabItem { Label("Host", systemImage: "dot.radiowaves.left.and.right") }
            }
            .accentColor(SW.aqua)
            .preferredColorScheme(.dark)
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
    private let server = SW.relayURL
    @State private var code = ""
    @State private var busy = false
    @State private var error = ""

    var body: some View {
        SwScreen {
            BrandHeader(subtitle: "Host from this iPhone")
            if code.isEmpty {
                SwCard {
                    SectionLabel("New room")
                    Text("Create a room, then share this iPhone's audio to every phone that joins.")
                        .font(.subheadline).foregroundColor(SW.dim)
                    Button(busy ? "Creating…" : "Create a room") { Task { await create() } }
                        .buttonStyle(GradientButtonStyle()).disabled(busy).padding(.top, 20)
                }
            } else {
                SwCard {
                    HStack { Spacer(); WaveOrb(active: false); Spacer() }
                    Text("ROOM CODE").font(.caption).tracking(2).foregroundColor(SW.dim).frame(maxWidth: .infinity).padding(.top, 12)
                    RoomCodeText(code: code)
                    Text("Open SyncWave on another phone and enter this code.")
                        .font(.footnote).foregroundColor(SW.dim).multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.top, 8)
                }
                SwCard {
                    SectionLabel("Share this iPhone's audio")
                    HStack(spacing: 16) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Tap, then “Start Broadcast”").font(.headline).foregroundColor(SW.text)
                            Text("Everything this iPhone plays (except apps that block capture) streams to the room until you stop the broadcast from the red status bar.")
                                .font(.footnote).foregroundColor(SW.dim)
                        }
                        Spacer(minLength: 0)
                        BroadcastPicker().frame(width: 64, height: 64)
                            .background(Circle().fill(SW.primary))
                            .clipShape(Circle())
                    }
                }
            }
            if !error.isEmpty { Notice(text: error) }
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
            code = room.code
        } catch {
            self.error = "Could not create a room: \(error)"
        }
    }
}
