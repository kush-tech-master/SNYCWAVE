import { z } from 'zod';
import {
  DELAY_MAX_MS,
  DELAY_MIN_MS,
  MAX_NAME_LENGTH,
  OFFSET_MAX_MS,
  OFFSET_MIN_MS,
} from './constants';

export type Role = 'admin' | 'listener';
export type ChannelMode = 'stereo' | 'left' | 'right' | 'mono';
export type PlayState = 'idle' | 'playing' | 'buffering';
export type DeviceStatus = 'online' | 'offline' | 'pending';
export type Quality = 'good' | 'fair' | 'poor' | 'unknown';

export interface StreamInfo {
  active: boolean;
  streamId: number;
  sampleRate: number;
  channels: number;
}

export interface RoomState {
  code: string;
  delayMs: number;
  stream: StreamInfo;
  adminOnline: boolean;
  hasPin: boolean;
  requireApproval: boolean;
}

/** Per-device settings the device itself must apply. */
export interface SelfConfig {
  muted: boolean;
  /** 0..1 */
  volume: number;
  offsetMs: number;
  channel: ChannelMode;
}

export interface DeviceInfo extends SelfConfig {
  id: string;
  name: string;
  role: Role;
  status: DeviceStatus;
  playState: PlayState;
  rttMs: number | null;
  syncErrMs: number | null;
  quality: Quality;
}

export type ErrorCode =
  | 'not_found'
  | 'bad_pin'
  | 'bad_key'
  | 'room_full'
  | 'kicked'
  | 'forbidden'
  | 'rate_limited'
  | 'invalid'
  | 'wrong_node'
  | 'already_joined'
  | 'not_joined'
  | 'unknown_device';

export type ServerMessage =
  | {
      t: 'joined';
      you: SelfConfig & { deviceId: string; role: Role; name: string };
      room: RoomState;
      serverTime: number;
    }
  | { t: 'pending' }
  | { t: 'pong'; c: number; s: number }
  | { t: 'room'; room: RoomState }
  | { t: 'devices'; devices: DeviceInfo[] }
  | { t: 'config'; config: SelfConfig }
  | { t: 'kicked' }
  | { t: 'closed'; reason: 'ended' | 'admin_left' | 'idle' }
  | { t: 'error'; code: ErrorCode; message: string; nodeUrl?: string }
  | { t: 'beep'; runId: string; playAt: number }
  | { t: 'adminKey'; adminKey: string }
  | { t: 'demoted' };

// ---------- client → server (validated with zod) ----------

const deviceId = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
const deviceName = z.string().trim().min(1).max(MAX_NAME_LENGTH);
const channel = z.enum(['stereo', 'left', 'right', 'mono']);
const volume = z.number().min(0).max(1);
const offsetMs = z.number().min(OFFSET_MIN_MS).max(OFFSET_MAX_MS);
const pin = z.string().regex(/^\d{4,8}$/);

export const clientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('join'),
    code: z.string().min(3).max(12),
    deviceId,
    name: deviceName,
    role: z.enum(['admin', 'listener']),
    adminKey: z.string().max(128).optional(),
    pin: z.string().max(16).optional(),
  }),
  z.object({ t: z.literal('ping'), c: z.number().finite() }),
  z.object({
    t: z.literal('report'),
    state: z.enum(['idle', 'playing', 'buffering']),
    rttMs: z.number().min(0).max(60_000).optional(),
    syncErrMs: z.number().min(-10_000).max(10_000).optional(),
  }),
  z.object({ t: z.literal('setSelf'), offsetMs: offsetMs }),
  // ----- admin only -----
  z.object({ t: z.literal('mute'), deviceId, muted: z.boolean() }),
  z.object({ t: z.literal('muteAll'), muted: z.boolean() }),
  z.object({
    t: z.literal('setDelay'),
    delayMs: z.number().min(DELAY_MIN_MS).max(DELAY_MAX_MS),
  }),
  z.object({
    t: z.literal('stream'),
    active: z.boolean(),
    streamId: z.number().int().min(0).max(0xffffffff),
    sampleRate: z.number().int().min(8000).max(96000),
    channels: z.number().int().min(1).max(2),
  }),
  z.object({ t: z.literal('kick'), deviceId }),
  z.object({ t: z.literal('approve'), deviceId, allow: z.boolean() }),
  z.object({
    t: z.literal('setDevice'),
    deviceId,
    volume: volume.optional(),
    offsetMs: offsetMs.optional(),
    channel: channel.optional(),
  }),
  z.object({
    t: z.literal('setRoom'),
    pin: pin.nullable().optional(),
    requireApproval: z.boolean().optional(),
  }),
  z.object({ t: z.literal('transfer'), deviceId }),
  z.object({
    t: z.literal('beep'),
    deviceId,
    runId: z.string().max(32),
    playAt: z.number().finite(),
  }),
  z.object({ t: z.literal('endRoom') }),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;

export const createRoomSchema = z.object({
  pin: pin.optional(),
  requireApproval: z.boolean().optional(),
  delayMs: z.number().min(DELAY_MIN_MS).max(DELAY_MAX_MS).optional(),
});
export type CreateRoomRequest = z.infer<typeof createRoomSchema>;

export interface CreateRoomResponse {
  code: string;
  adminKey: string;
  delayMs: number;
}

export interface RoomInfoResponse {
  code: string;
  hasPin: boolean;
  requireApproval: boolean;
  adminOnline: boolean;
  streaming: boolean;
  full: boolean;
}

/** Server clock in ms (sub-millisecond). Used on both ends; offsets absorb the origin difference. */
export const hiresNow = (): number => performance.timeOrigin + performance.now();
