import { CaptureTimeQueue } from './time-queue';

export type PcmHandler = (captureTimeMs: number, channels: Float32Array[], sampleRate: number) => void;

export interface PacketDecoder {
  readonly kind: 'webcodecs' | 'wasm';
  decode(payload: Uint8Array, sequence: number, captureTimeMs: number): void;
  close(): void;
}

class WebCodecsDecoder implements PacketDecoder {
  readonly kind = 'webcodecs' as const;
  private dec: AudioDecoder;
  private times = new CaptureTimeQueue();

  constructor(
    private readonly sampleRate: number,
    private readonly channels: number,
    private readonly onPcm: PcmHandler,
  ) {
    this.dec = new AudioDecoder({
      output: (data) => {
        const capture = this.times.take(data.timestamp);
        try {
          if (capture !== undefined) {
            const chans: Float32Array[] = [];
            for (let c = 0; c < data.numberOfChannels; c++) {
              const arr = new Float32Array(data.numberOfFrames);
              data.copyTo(arr, { planeIndex: c, format: 'f32-planar' });
              chans.push(arr);
            }
            this.onPcm(capture, chans, data.sampleRate);
          }
        } finally {
          data.close();
        }
      },
      error: () => {
        /* a corrupt packet puts the decoder in 'closed' state; the owner recreates it on next packet */
      },
    });
    this.dec.configure({ codec: 'opus', sampleRate, numberOfChannels: channels });
  }

  get alive(): boolean {
    return this.dec.state === 'configured';
  }

  decode(payload: Uint8Array, sequence: number, captureTimeMs: number): void {
    if (this.dec.state !== 'configured') return;
    if (this.dec.decodeQueueSize > 20) return; // never let decode lag add delay
    this.times.push(sequence * 20_000, captureTimeMs);
    this.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: sequence * 20_000, duration: 20_000, data: payload }));
  }

  close(): void {
    if (this.dec.state !== 'closed') this.dec.close();
  }
}

class WasmDecoder implements PacketDecoder {
  readonly kind = 'wasm' as const;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private dec: any;
  constructor(
    dec: unknown,
    private readonly onPcm: PcmHandler,
  ) {
    this.dec = dec;
  }
  decode(payload: Uint8Array, _sequence: number, captureTimeMs: number): void {
    const out = this.dec.decodeFrame(payload);
    if (out && out.samplesDecoded > 0) this.onPcm(captureTimeMs, out.channelData, out.sampleRate);
  }
  close(): void {
    try {
      this.dec.free();
    } catch {
      /* ignore */
    }
  }
}

async function webCodecsSupported(sampleRate: number, channels: number): Promise<boolean> {
  if (typeof AudioDecoder === 'undefined' || typeof EncodedAudioChunk === 'undefined') return false;
  try {
    const r = await AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate, numberOfChannels: channels });
    return !!r.supported;
  } catch {
    return false;
  }
}

/**
 * WebCodecs when available (needs HTTPS / localhost), otherwise an Opus WASM decoder.
 * The fallback is what lets phones on plain-HTTP LAN addresses and older Safari play.
 */
export async function createDecoder(
  sampleRate: number,
  channels: number,
  onPcm: PcmHandler,
  forceWasm = false,
): Promise<PacketDecoder> {
  if (!forceWasm && (await webCodecsSupported(sampleRate, channels))) {
    return new WebCodecsDecoder(sampleRate, channels, onPcm);
  }
  const { OpusDecoder } = await import('opus-decoder');
  const dec = new OpusDecoder({ channels, sampleRate: 48000 } as ConstructorParameters<typeof OpusDecoder>[0]);
  await dec.ready;
  return new WasmDecoder(dec, onPcm);
}
