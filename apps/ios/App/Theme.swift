import SwiftUI

/// SyncWave brand palette: deep indigo night, electric violet, aqua accent (matches the app icon).
enum SW {
    /// Relay baked in at build time (Info.plist key SyncWaveRelayURL), so users never type a URL.
    static let relayURL: String = {
        let v = (Bundle.main.object(forInfoDictionaryKey: "SyncWaveRelayURL") as? String) ?? ""
        return v.hasPrefix("http") ? v : "https://syncwave-relay.onrender.com"
    }()

    /// The website; room QR codes encode <web>/room/CODE so any camera opens the site and this app reads the code.
    static let webURL: String = {
        let v = (Bundle.main.object(forInfoDictionaryKey: "SyncWaveWebURL") as? String) ?? ""
        return (v.hasPrefix("http") ? v : "https://synccwave.vercel.app").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }()
    static let night = Color(red: 0.043, green: 0.027, blue: 0.125)
    static let card = Color(red: 0.082, green: 0.063, blue: 0.200)
    static let cardHi = Color(red: 0.118, green: 0.090, blue: 0.278)
    static let outline = Color(red: 0.231, green: 0.196, blue: 0.439)
    static let violet = Color(red: 0.486, green: 0.361, blue: 1.0)
    static let violetDeep = Color(red: 0.294, green: 0.169, blue: 0.839)
    static let aqua = Color(red: 0.361, green: 0.949, blue: 0.878)
    static let text = Color(red: 0.953, green: 0.941, blue: 1.0)
    static let dim = Color(red: 0.702, green: 0.667, blue: 0.859)
    static let danger = Color(red: 1.0, green: 0.42, blue: 0.506)
    static let good = Color(red: 0.361, green: 0.949, blue: 0.627)

    static let primary = LinearGradient(colors: [Color(red: 0.427, green: 0.298, blue: 1.0), Color(red: 0.608, green: 0.302, blue: 0.961)], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let screen = LinearGradient(colors: [Color(red: 0.106, green: 0.063, blue: 0.345), night, night], startPoint: .top, endPoint: .bottom)
}

struct ScreenBackground: View {
    var body: some View { SW.screen.ignoresSafeArea() }
}

/// Scrolling screen scaffold: gradient background, padded column, tap outside to dismiss the keyboard.
struct SwScreen<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        ZStack {
            ScreenBackground()
            ScrollView {
                VStack(spacing: 16) { content }
                    .padding(.horizontal, 20)
                    .padding(.top, 16)
                    .padding(.bottom, 32)
                    .frame(maxWidth: 560)
                    .frame(maxWidth: .infinity)
            }
        }
        .onTapGesture { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
    }
}

struct BrandHeader: View {
    let subtitle: String
    var body: some View {
        HStack(spacing: 14) {
            Image("Logo")
                .resizable().scaledToFit().frame(width: 54, height: 54)
                .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
                .shadow(color: SW.violet.opacity(0.5), radius: 12, y: 4)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("SyncWave").font(.system(size: 28, weight: .bold, design: .rounded)).foregroundColor(SW.text)
                Text(subtitle).font(.subheadline).foregroundColor(SW.dim)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, 4)
    }
}

struct SwCard<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(SW.card))
            .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).stroke(SW.outline.opacity(0.55), lineWidth: 1))
    }
}

struct SectionLabel: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text.uppercased()).font(.caption.weight(.semibold)).tracking(1.2).foregroundColor(SW.aqua).padding(.bottom, 10)
    }
}

struct SwField: View {
    let title: String
    @Binding var text: String
    var prompt: String = ""
    var secure = false
    var keyboard: UIKeyboardType = .default
    var capitalization: TextInputAutocapitalization = .never
    var big = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.footnote.weight(.medium)).foregroundColor(SW.dim)
            Group {
                if secure {
                    SecureField("", text: $text, prompt: Text(prompt).foregroundColor(SW.dim.opacity(0.5)))
                } else {
                    TextField("", text: $text, prompt: Text(prompt).foregroundColor(SW.dim.opacity(0.5)))
                }
            }
            .keyboardType(keyboard)
            .textInputAutocapitalization(capitalization)
            .autocorrectionDisabled()
            .font(big ? .system(size: 22, weight: .bold, design: .monospaced) : .body)
            .multilineTextAlignment(big ? .center : .leading)
            .foregroundColor(SW.text)
            .accentColor(SW.aqua)
            .padding(.horizontal, 16)
            .frame(height: 54)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(SW.cardHi))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(SW.outline, lineWidth: 1))
        }
    }
}

struct GradientButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 17, weight: .semibold))
            .foregroundColor(enabled ? .white : SW.dim.opacity(0.6))
            .frame(maxWidth: .infinity).frame(height: 56)
            .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(enabled ? AnyShapeStyle(SW.primary) : AnyShapeStyle(SW.cardHi)))
            .opacity(configuration.isPressed ? 0.85 : 1)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
    }
}

struct OutlineButtonStyle: ButtonStyle {
    var color: Color = SW.danger
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .semibold))
            .foregroundColor(color)
            .frame(maxWidth: .infinity).frame(height: 54)
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(color.opacity(0.7), lineWidth: 1.5))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

struct Notice: View {
    let text: String
    var color: Color = SW.danger
    var body: some View {
        Text(text).font(.subheadline).foregroundColor(color)
            .frame(maxWidth: .infinity, alignment: .leading).padding(14)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(color.opacity(0.12)))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(color.opacity(0.4), lineWidth: 1))
    }
}

struct StatusPill: View {
    let text: String
    let live: Bool
    var body: some View {
        let c = live ? SW.good : SW.dim
        HStack(spacing: 8) {
            Circle().fill(c).frame(width: 8, height: 8)
            Text(text).font(.subheadline.weight(.medium)).foregroundColor(live ? SW.good : SW.text)
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(Capsule().fill(c.opacity(0.14)))
    }
}

struct Stat: View {
    let label: String
    let value: String
    var body: some View {
        VStack(spacing: 2) {
            Text(value).font(.system(size: 20, weight: .bold, design: .rounded)).foregroundColor(SW.text)
            Text(label).font(.caption).foregroundColor(SW.dim)
        }
        .frame(maxWidth: .infinity).padding(14)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(SW.cardHi))
    }
}

struct RoomCodeText: View {
    let code: String
    @State private var copied = false
    var body: some View {
        VStack(spacing: 8) {
            Text(code)
                .font(.system(size: 50, weight: .heavy, design: .monospaced)).tracking(8)
                .foregroundColor(SW.text).lineLimit(1).minimumScaleFactor(0.5)
                .frame(maxWidth: .infinity)
            Button {
                UIPasteboard.general.string = code
                copied = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) { copied = false }
            } label: {
                Label(copied ? "Copied" : "Copy code", systemImage: copied ? "checkmark" : "doc.on.doc")
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(copied ? SW.good : SW.aqua)
                    .padding(.horizontal, 18).padding(.vertical, 9)
                    .background(Capsule().fill(SW.cardHi))
            }
        }
    }
}

/// Concentric waves from the logo; they ripple outwards while sound is playing.
struct WaveOrb: View {
    let active: Bool
    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: !active)) { tl in
            let phase = active ? tl.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2.4) / 2.4 : 0
            Canvas { ctx, size in
                let c = CGPoint(x: size.width / 2, y: size.height / 2)
                let maxR = min(size.width, size.height) / 2
                for i in 0..<3 {
                    let p = active ? (phase + Double(i) / 3).truncatingRemainder(dividingBy: 1) : Double(i + 1) / 4
                    let r = maxR * (0.32 + 0.68 * p)
                    let a = active ? (1 - p) * 0.75 : 0.22
                    ctx.stroke(Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2)), with: .color(SW.aqua.opacity(a)), lineWidth: 3)
                }
                let core = maxR * 0.34
                ctx.fill(Path(ellipseIn: CGRect(x: c.x - core, y: c.y - core, width: core * 2, height: core * 2)),
                         with: .radialGradient(Gradient(colors: [SW.violet, SW.violetDeep]), center: c, startRadius: 0, endRadius: core))
                let dot = maxR * 0.12
                ctx.fill(Path(ellipseIn: CGRect(x: c.x - dot, y: c.y - dot, width: dot * 2, height: dot * 2)), with: .color(.white))
            }
        }
        .frame(width: 150, height: 150)
        .accessibilityHidden(true)
    }
}
