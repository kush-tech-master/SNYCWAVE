/** Durable data only. Live room state (sockets, leases, counters) stays in Redis / memory. */

export interface UserDoc {
  _id: string;
  email: string; // lowercased, unique
  passwordHash: string;
  displayName: string;
  plan: 'free' | 'pro';
  createdAt: Date;
  lastLoginAt: Date | null;
}

/** One document per login ("token family"); the refresh token rotates inside it. */
export interface SessionDoc {
  _id: string;
  userId: string;
  tokenHash: string;
  /** Recently rotated-out token hashes: presenting one of these means the token was stolen. */
  prevHashes: string[];
  userAgent: string;
  ip: string;
  createdAt: Date;
  rotatedAt: Date;
  expiresAt: Date;
}

export interface SavedRoomDoc {
  _id: string;
  ownerId: string;
  name: string;
  /** Reserved 5-character code; never handed out to anonymous rooms. */
  code: string;
  /** Same format as the live room's pinHash so it can be copied across on open. */
  pinHash: string | null;
  hasPin: boolean;
  delayMs: number;
  requireApproval: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface AuditDoc {
  _id: string;
  userId: string | null;
  action: string;
  roomCode: string | null;
  ip: string;
  at: Date;
}
