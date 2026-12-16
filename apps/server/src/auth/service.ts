import { randomUUID } from 'node:crypto';
import { MongoServerError } from 'mongodb';
import type { Database } from '../db/mongo';
import type { SessionDoc, UserDoc } from '../db/models';
import { fakeVerify, hashPassword, verifyPassword } from './passwords';
import { REFRESH_TTL_S, TokenSigner, hashToken, newRefreshToken } from './tokens';

export class AuthError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  plan: 'free' | 'pro';
}

export interface IssuedSession {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

interface Ctx {
  ip: string;
  userAgent: string;
}

const MAX_PREV = 5;

export const toPublic = (u: UserDoc): PublicUser => ({ id: u._id, email: u.email, displayName: u.displayName, plan: u.plan });

export class AuthService {
  constructor(
    private readonly db: Database,
    private readonly signer: TokenSigner,
  ) {}

  async register(email: string, password: string, displayName: string, ctx: Ctx): Promise<IssuedSession> {
    const doc: UserDoc = {
      _id: randomUUID(),
      email: email.toLowerCase(),
      passwordHash: await hashPassword(password),
      displayName,
      plan: 'free',
      createdAt: new Date(),
      lastLoginAt: new Date(),
    };
    try {
      await this.db.users.insertOne(doc);
    } catch (e) {
      if (e instanceof MongoServerError && e.code === 11000) throw new AuthError(409, 'An account with this email already exists');
      throw e;
    }
    return this.issue(doc, ctx);
  }

  async login(email: string, password: string, ctx: Ctx): Promise<IssuedSession> {
    const user = await this.db.users.findOne({ email: email.toLowerCase() });
    if (!user) {
      await fakeVerify(password);
      throw new AuthError(401, 'Wrong email or password');
    }
    if (!(await verifyPassword(password, user.passwordHash))) throw new AuthError(401, 'Wrong email or password');
    await this.db.users.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
    return this.issue(user, ctx);
  }

  private async issue(user: UserDoc, ctx: Ctx): Promise<IssuedSession> {
    const refreshToken = newRefreshToken();
    const now = new Date();
    const session: SessionDoc = {
      _id: randomUUID(),
      userId: user._id,
      tokenHash: hashToken(refreshToken),
      prevHashes: [],
      userAgent: ctx.userAgent.slice(0, 200),
      ip: ctx.ip,
      createdAt: now,
      rotatedAt: now,
      expiresAt: new Date(now.getTime() + REFRESH_TTL_S * 1000),
    };
    await this.db.sessions.insertOne(session);
    const accessToken = await this.signer.signAccess({ userId: user._id, sessionId: session._id });
    return { user: toPublic(user), accessToken, refreshToken };
  }

  /** Rotates the refresh token. Presenting an already-rotated token kills the whole session. */
  async refresh(token: string): Promise<IssuedSession> {
    const h = hashToken(token);
    const session = await this.db.sessions.findOne({ tokenHash: h });
    if (!session) {
      const stolen = await this.db.sessions.findOne({ prevHashes: h });
      if (stolen) await this.db.sessions.deleteOne({ _id: stolen._id });
      throw new AuthError(401, 'Session expired, please sign in again');
    }
    if (session.expiresAt.getTime() < Date.now()) {
      await this.db.sessions.deleteOne({ _id: session._id });
      throw new AuthError(401, 'Session expired, please sign in again');
    }
    const user = await this.db.users.findOne({ _id: session.userId });
    if (!user) throw new AuthError(401, 'Session expired, please sign in again');
    const next = newRefreshToken();
    const res = await this.db.sessions.updateOne(
      { _id: session._id, tokenHash: h }, // compare-and-swap: two parallel refreshes cannot both win
      {
        $set: { tokenHash: hashToken(next), rotatedAt: new Date(), expiresAt: new Date(Date.now() + REFRESH_TTL_S * 1000) },
        $push: { prevHashes: { $each: [h], $slice: -MAX_PREV } },
      },
    );
    if (res.modifiedCount !== 1) throw new AuthError(401, 'Session expired, please sign in again');
    const accessToken = await this.signer.signAccess({ userId: user._id, sessionId: session._id });
    return { user: toPublic(user), accessToken, refreshToken: next };
  }

  async logout(sessionId: string): Promise<void> {
    await this.db.sessions.deleteOne({ _id: sessionId });
  }

  async logoutByRefresh(token: string): Promise<void> {
    await this.db.sessions.deleteOne({ tokenHash: hashToken(token) });
  }

  /** Verifies the access token AND that its session still exists (so logout is immediate). */
  async authenticate(accessToken: string): Promise<{ user: UserDoc; sessionId: string } | null> {
    const claims = await this.signer.verifyAccess(accessToken);
    if (!claims) return null;
    const [user, session] = await Promise.all([
      this.db.users.findOne({ _id: claims.userId }),
      this.db.sessions.findOne({ _id: claims.sessionId, userId: claims.userId }, { projection: { _id: 1 } }),
    ]);
    if (!user || !session) return null;
    return { user, sessionId: claims.sessionId };
  }

  async deleteAccount(userId: string): Promise<void> {
    await Promise.all([
      this.db.sessions.deleteMany({ userId }),
      this.db.savedRooms.deleteMany({ ownerId: userId }),
      this.db.audit.deleteMany({ userId }),
    ]);
    await this.db.users.deleteOne({ _id: userId });
  }

  async exportData(userId: string): Promise<unknown> {
    const [user, rooms, audit] = await Promise.all([
      this.db.users.findOne({ _id: userId }, { projection: { passwordHash: 0 } }),
      this.db.savedRooms.find({ ownerId: userId }, { projection: { pinHash: 0 } }).toArray(),
      this.db.audit.find({ userId }).sort({ at: -1 }).limit(1000).toArray(),
    ]);
    return { user, savedRooms: rooms, audit };
  }
}
