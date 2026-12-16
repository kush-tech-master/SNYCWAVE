/** 32-char alphabet without look-alikes (no 0/O/1/I). 32^5 ≈ 33.5M codes. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_LENGTH = 5;

export const SAMPLE_RATE = 48000;
export const CHANNELS = 2;
export const FRAME_MS = 20;
export const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 960
export const OPUS_BITRATE = 128_000;

export const DELAY_MIN_MS = 100;
export const DELAY_MAX_MS = 5000;
export const DELAY_DEFAULT_MS = 600;
export const DELAY_LOW_MS = 150;
export const DELAY_STABLE_MS = 1500;

export const OFFSET_MIN_MS = -1000;
export const OFFSET_MAX_MS = 1000;

export const MAX_DEVICES = 50;
export const MAX_NAME_LENGTH = 32;
/** Drop (never queue) audio for sockets whose send buffer exceeds this. */
export const MAX_SEND_QUEUE_BYTES = 256 * 1024;
export const MAX_OPUS_PAYLOAD_BYTES = 2000;

export const TIMING = {
  /** Admin keeps the room alive this long after disconnecting. */
  adminGraceMs: 10 * 60_000,
  /** Listener stays in the device list (greyed out) this long after disconnecting. */
  listenerGraceMs: 60_000,
  /** A room with no connected sockets is deleted after this. */
  emptyRoomMs: 30 * 60_000,
  /** Max one device-list broadcast per interval. */
  deviceListThrottleMs: 1000,
} as const;

export const SYNC = {
  /** Offsets bigger than this are corrected by jumping instead of rate-slewing. */
  jumpMs: 40,
  /** Max playback-rate deviation used for drift correction (±0.4%). */
  maxRate: 0.004,
  /** Admin re-aligns capture timestamps when the audio clock drifts this far. */
  captureRealignMs: 15,
  /** Clock sync: quick pings on join, then steady-state interval. */
  initialPings: 10,
  initialPingGapMs: 120,
  pingIntervalMs: 2000,
  bestSamples: 5,
} as const;

export const WS_CLOSE = {
  replaced: 4009,
  kicked: 4003,
  closed: 4004,
  badRequest: 4000,
  wrongNode: 4010,
  rateLimited: 4029,
} as const;
