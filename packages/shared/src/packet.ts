import { MAX_OPUS_PAYLOAD_BYTES } from './constants';

/**
 * Binary audio packet (big-endian):
 *  u8  type          (1 = Opus)
 *  u32 streamId
 *  u32 sequence
 *  f64 captureTime   (server clock, ms)
 *  u32 sampleRate
 *  u8  channels
 *  ... opus payload
 */
export const PACKET_TYPE_OPUS = 1;
export const PACKET_HEADER_BYTES = 22;

export interface AudioPacketHeader {
  type: number;
  streamId: number;
  sequence: number;
  captureTime: number;
  sampleRate: number;
  channels: number;
}

export function encodeAudioPacket(h: AudioPacketHeader, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(PACKET_HEADER_BYTES + payload.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, h.type);
  dv.setUint32(1, h.streamId >>> 0);
  dv.setUint32(5, h.sequence >>> 0);
  dv.setFloat64(9, h.captureTime);
  dv.setUint32(17, h.sampleRate >>> 0);
  dv.setUint8(21, h.channels);
  out.set(payload, PACKET_HEADER_BYTES);
  return out;
}

/** Reads and validates the header only (the relay never touches the payload). */
export function peekPacketHeader(buf: Uint8Array): AudioPacketHeader | null {
  if (buf.byteLength <= PACKET_HEADER_BYTES) return null;
  if (buf.byteLength - PACKET_HEADER_BYTES > MAX_OPUS_PAYLOAD_BYTES) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const header: AudioPacketHeader = {
    type: dv.getUint8(0),
    streamId: dv.getUint32(1),
    sequence: dv.getUint32(5),
    captureTime: dv.getFloat64(9),
    sampleRate: dv.getUint32(17),
    channels: dv.getUint8(21),
  };
  if (header.type !== PACKET_TYPE_OPUS) return null;
  if (!Number.isFinite(header.captureTime)) return null;
  if (header.channels < 1 || header.channels > 2) return null;
  if (header.sampleRate < 8000 || header.sampleRate > 96000) return null;
  return header;
}

export function decodeAudioPacket(
  buf: Uint8Array,
): { header: AudioPacketHeader; payload: Uint8Array } | null {
  const header = peekPacketHeader(buf);
  if (!header) return null;
  return { header, payload: buf.subarray(PACKET_HEADER_BYTES) };
}
