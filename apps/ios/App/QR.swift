import AVFoundation
import CoreImage.CIFilterBuiltins
import SwiftUI
import SyncWaveKit

/// A crisp QR code (black on white) for `content`.
struct QRImage: View {
    let content: String
    var size: CGFloat = 170

    var body: some View {
        Group {
            if let img = Self.make(content) {
                Image(uiImage: img).interpolation(.none).resizable().scaledToFit()
            } else {
                Color.white
            }
        }
        .frame(width: size, height: size)
        .padding(10)
        .background(Color.white)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityLabel("QR code to join this room")
    }

    private static func make(_ s: String) -> UIImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(s.utf8)
        f.correctionLevel = "M"
        guard let out = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)),
              let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

/// Full-screen camera that reports the first QR code it sees.
struct QRScannerView: UIViewControllerRepresentable {
    let onScan: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerController {
        let c = ScannerController()
        c.onScan = onScan
        return c
    }
    func updateUIViewController(_ vc: ScannerController, context: Context) {}

    final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var onScan: ((String) -> Void)?
        private let session = AVCaptureSession()
        private var preview: AVCaptureVideoPreviewLayer?
        private var done = false

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            guard let dev = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: dev), session.canAddInput(input) else { return }
            session.addInput(input)
            let out = AVCaptureMetadataOutput()
            guard session.canAddOutput(out) else { return }
            session.addOutput(out)
            out.setMetadataObjectsDelegate(self, queue: .main)
            out.metadataObjectTypes = [.qr]
            let layer = AVCaptureVideoPreviewLayer(session: session)
            layer.videoGravity = .resizeAspectFill
            layer.frame = view.bounds
            view.layer.addSublayer(layer)
            preview = layer
        }
        override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); preview?.frame = view.bounds }
        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            DispatchQueue.global(qos: .userInitiated).async { [session] in if !session.isRunning { session.startRunning() } }
        }
        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            session.stopRunning()
        }
        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
            guard !done, let s = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue, JoinLink.parse(s) != nil else { return }
            done = true
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            onScan?(s)
        }
    }
}

/// Sheet wrapper with a title, a framing guide and a Cancel button.
struct QRScanSheet: View {
    let onScan: (String) -> Void
    @Environment(\.presentationMode) private var presentation

    var body: some View {
        ZStack {
            QRScannerView { code in
                presentation.wrappedValue.dismiss()
                onScan(code)
            }
            .ignoresSafeArea()
            RoundedRectangle(cornerRadius: 28, style: .continuous).stroke(SW.aqua, lineWidth: 4).frame(width: 240, height: 240)
            VStack {
                Text("Scan the host's QR code").font(.headline).foregroundColor(.white)
                    .padding(.horizontal, 16).padding(.vertical, 10).background(Capsule().fill(Color.black.opacity(0.55))).padding(.top, 24)
                Spacer()
                Button("Cancel") { presentation.wrappedValue.dismiss() }
                    .buttonStyle(OutlineButtonStyle(color: .white)).padding(.horizontal, 40).padding(.bottom, 30)
            }
        }
    }
}
