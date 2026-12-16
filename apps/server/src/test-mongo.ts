import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Starts a throwaway mongod (needs `mongod` on PATH) or uses TEST_MONGODB_URI. Null when neither is available. */
export async function startTestMongo(): Promise<{ uri: string; stop: () => Promise<void> } | null> {
  // CI provides a Mongo service container; locally we spawn our own mongod.
  if (process.env.TEST_MONGODB_URI) return { uri: process.env.TEST_MONGODB_URI, stop: async () => undefined };
  const port = await new Promise<number>((res) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
  const dir = mkdtempSync(join(tmpdir(), 'sw-mongo-'));
  let proc: ChildProcess;
  try {
    proc = spawn('mongod', ['--dbpath', dir, '--port', String(port), '--bind_ip', '127.0.0.1', '--nounixsocket'], { stdio: 'ignore' });
  } catch {
    return null;
  }
  let failed = false;
  proc.on('error', () => (failed = true));
  const start = Date.now();
  for (;;) {
    if (failed) return null;
    const ok = await new Promise<boolean>((res) => {
      const c = connect(port, '127.0.0.1');
      c.once('connect', () => (c.destroy(), res(true)));
      c.once('error', () => res(false));
    });
    if (ok) break;
    if (Date.now() - start > 20_000) {
      proc.kill();
      return null;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return {
    uri: `mongodb://127.0.0.1:${port}`,
    stop: async () => {
      proc.kill('SIGTERM');
      await new Promise((r) => proc.once('exit', r));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
