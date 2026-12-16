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
    @StateObject private var account = Account()
    private let server = SW.relayURL
    @State private var room: (code: String, adminKey: String)?
    @State private var saved: [SavedRoom] = []
    @State private var busy = false
    @State private var error = ""
    @State private var email = ""
    @State private var password = ""
    @State private var displayName = ""
    @State private var registering = false
    @State private var newName = ""

    var body: some View {
        SwScreen {
            BrandHeader(subtitle: "Host from this iPhone")
            if let room { roomView(room) } else { chooser }
            if !error.isEmpty { Notice(text: error) }
        }
        .onAppear { Task { await reload() } }
        .onChange(of: account.name) { _ in Task { await reload() } }
    }

    // MARK: choose / create a room

    private var chooser: some View {
        Group {
            if account.name == nil {
                SwCard {
                    SectionLabel(registering ? "Create an account" : "Sign in to save rooms")
                    Text("A saved room keeps the same code every time, so you just open it and start streaming.")
                        .font(.subheadline).foregroundColor(SW.dim).padding(.bottom, 14)
                    if registering { SwField(title: "Your name", text: $displayName, capitalization: .words).padding(.bottom, 12) }
                    SwField(title: "Email", text: $email, keyboard: .emailAddress)
                    SwField(title: "Password", text: $password, secure: true).padding(.top, 12)
                    Button(busy ? "Please wait…" : (registering ? "Create account" : "Sign in")) {
                        run { try await account.signIn(email: email, password: password, displayName: registering ? displayName : nil); password = "" }
                    }
                    .buttonStyle(GradientButtonStyle())
                    .disabled(busy || email.isEmpty || password.count < 8 || (registering && displayName.isEmpty))
                    .padding(.top, 18)
                    Button { registering.toggle(); error = "" } label: {
                        Text(registering ? "Already have an account? Sign in" : "New here? Create an account")
                            .font(.subheadline.weight(.medium)).foregroundColor(SW.aqua)
                    }
                    .padding(.top, 14)
                }
            } else {
                SwCard {
                    HStack {
                        SectionLabel("Saved rooms")
                        Spacer()
                        Button("Sign out") { Task { await account.signOut() } }.font(.footnote).foregroundColor(SW.dim).padding(.bottom, 10)
                    }
                    if saved.isEmpty { Text("No saved rooms yet. Create one below.").font(.subheadline).foregroundColor(SW.dim) }
                    ForEach(saved) { r in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(r.name).font(.headline).foregroundColor(SW.text)
                                Text(r.code + (r.hasPin ? " · PIN" : "")).font(.system(.footnote, design: .monospaced)).foregroundColor(SW.dim)
                            }
                            Spacer()
                            Button("Delete") { run { try await account.deleteSaved(r.id); await reload() } }
                                .font(.footnote).foregroundColor(SW.danger).padding(.trailing, 8)
                            Button("Start") { run { let o = try await account.open(r.id); setRoom(o) } }
                                .font(.subheadline.weight(.semibold)).foregroundColor(.white)
                                .padding(.horizontal, 18).padding(.vertical, 10)
                                .background(Capsule().fill(SW.primary)).disabled(busy)
                        }
                        .padding(.vertical, 6)
                    }
                    SwField(title: "New saved room name", text: $newName, capitalization: .words).padding(.top, 14)
                    Button(busy ? "Please wait…" : "Save a new room") {
                        if newName.trimmingCharacters(in: .whitespaces).isEmpty { error = "Give the room a name."; return }
                        run { try await account.createSaved(name: newName); newName = ""; await reload() }
                    }
                    .buttonStyle(OutlineButtonStyle(color: SW.aqua)).padding(.top, 12)
                }
            }
            SwCard {
                SectionLabel("Quick room")
                Text("One-off room with a new code. It disappears when everyone leaves.").font(.subheadline).foregroundColor(SW.dim)
                Button(busy ? "Creating…" : "Create a quick room") { run { try await quick() } }
                    .buttonStyle(OutlineButtonStyle(color: SW.aqua)).disabled(busy).padding(.top, 16)
            }
        }
    }

    // MARK: a room is open

    private func roomView(_ room: (code: String, adminKey: String)) -> some View {
        Group {
            SwCard {
                HStack { Spacer(); WaveOrb(active: false); Spacer() }
                Text("ROOM CODE").font(.caption).tracking(2).foregroundColor(SW.dim).frame(maxWidth: .infinity).padding(.top, 12)
                RoomCodeText(code: room.code)
                HStack { Spacer(); QRImage(content: SW.webURL + "/room/" + room.code); Spacer() }.padding(.top, 16)
                Text("Scan this in SyncWave (or any camera) to join.")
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
            Button("Back") { self.room = nil }.buttonStyle(OutlineButtonStyle(color: SW.aqua))
        }
    }

    // MARK: actions

    private func run(_ work: @escaping () async throws -> Void) {
        error = ""
        busy = true
        Task {
            do { try await work() } catch { self.error = error.localizedDescription }
            busy = false
        }
    }

    private func reload() async {
        guard account.name != nil else { saved = []; return }
        saved = (try? await account.savedRooms()) ?? saved
    }

    private func setRoom(_ r: (code: String, adminKey: String)) {
        SharedConfig(server: server, code: r.code, adminKey: r.adminKey, deviceName: UIDevice.current.name).save()
        room = r
    }

    private func quick() async throws {
        guard let url = URL(string: server) else { throw Account.Failure(message: "Invalid relay URL.") }
        let r = try await RelayHost.createRoom(base: url)
        setRoom((r.code, r.adminKey))
    }
}
