// opus-decoder bundles an optional Web-Worker variant that imports `@eshaz/web-worker`
// (a Node-only dynamic import Turbopack can't analyse). We only use the main-thread decoder.
export default class UnusedWorker {
  constructor() {
    throw new Error('Worker-based Opus decoding is not used by SyncWave');
  }
}
