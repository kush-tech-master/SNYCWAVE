import { MongoClient, type Collection, type Db } from 'mongodb';
import type { AuditDoc, SavedRoomDoc, SessionDoc, UserDoc } from './models';

/** Typed access to the collections + idempotent index creation. */
export class Database {
  private constructor(
    private readonly client: MongoClient,
    readonly db: Db,
  ) {}

  static async connect(uri: string, dbName: string): Promise<Database> {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 20 });
    await client.connect();
    const database = new Database(client, client.db(dbName));
    await database.ensureIndexes();
    return database;
  }

  get users(): Collection<UserDoc> {
    return this.db.collection<UserDoc>('users');
  }
  get sessions(): Collection<SessionDoc> {
    return this.db.collection<SessionDoc>('sessions');
  }
  get savedRooms(): Collection<SavedRoomDoc> {
    return this.db.collection<SavedRoomDoc>('savedRooms');
  }
  get audit(): Collection<AuditDoc> {
    return this.db.collection<AuditDoc>('auditLog');
  }

  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.users.createIndex({ email: 1 }, { unique: true }),
      this.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      this.sessions.createIndex({ userId: 1 }),
      this.sessions.createIndex({ tokenHash: 1 }),
      this.sessions.createIndex({ prevHashes: 1 }),
      this.savedRooms.createIndex({ code: 1 }, { unique: true }),
      this.savedRooms.createIndex({ ownerId: 1, lastUsedAt: -1 }),
      this.audit.createIndex({ at: 1 }, { expireAfterSeconds: 90 * 24 * 3600 }),
      this.audit.createIndex({ userId: 1, at: -1 }),
    ]);
  }

  async ping(): Promise<boolean> {
    try {
      await this.db.command({ ping: 1 });
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
