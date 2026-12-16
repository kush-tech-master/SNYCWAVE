'use strict';
const { app, BrowserWindow, ipcMain, shell, clipboard, Menu } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const QRCode = require('qrcode');

const WEB_PORT = Number(process.env.WEB_PORT) || 3000;
const RELAY_PORT = Number(process.env.RELAY_PORT) || 4000;
const SMOKE = process.env.SYNCWAVE_SMOKE === '1';

const buildDir = app.isPackaged ? path.join(process.resourcesPath, 'app-build') : path.join(__dirname, 'build');
/** @type {import('node:child_process').ChildProcess[]} */
const children = [];
let win = null;
let state = { status: 'starting', error: '', ips: [], webPort: WEB_PORT };

const lanIps = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);

const portFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '0.0.0.0');
  });

const get = (url) =>
  new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => (req.destroy(), resolve(false)));
  });

async function waitFor(url, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await get(url)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function run(name, script, env, cwd) {
  // ELECTRON_RUN_AS_NODE makes the Electron binary behave as plain Node: no separate Node install needed
  const p = spawn(process.execPath, [script], {
    cwd,
    env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  p.on('exit', (code) => {
    if (state.status !== 'stopping') setState({ status: 'error', error: `${name} stopped unexpectedly (exit ${code}).` });
  });
  children.push(p);
}

function setState(patch) {
  state = { ...state, ...patch };
  win?.webContents.send('state', state);
}

async function startServices() {
  for (const [label, port] of [['Relay', RELAY_PORT], ['Web UI', WEB_PORT]]) {
    if (!(await portFree(port))) {
      return setState({ status: 'error', error: `Port ${port} is already in use (${label}). Close the other program (or another SyncWave) and restart.` });
    }
  }
  const relayEnv = {
    PORT: String(RELAY_PORT),
    STORE: 'memory', // local mode: no Redis, no database, nothing leaves this computer
    LAN_DISCOVERY: '1',
    NODE_ENV: 'development', // reflect origins so phones on LAN IPs can connect
    LOG_LEVEL: 'warn',
    MONGODB_URI: '',
  };
  run('Relay', path.join(buildDir, 'server.cjs'), relayEnv, buildDir);
  const webDir = path.join(buildDir, 'web/apps/web');
  run('Web UI', path.join(webDir, 'server.js'), { PORT: String(WEB_PORT), HOSTNAME: '0.0.0.0', NODE_ENV: 'production', SYNCWAVE_SERVER_URL: '' }, webDir);

  const [relayOk, webOk] = await Promise.all([waitFor(`http://127.0.0.1:${RELAY_PORT}/healthz`), waitFor(`http://127.0.0.1:${WEB_PORT}/`)]);
  if (!relayOk || !webOk) {
    return setState({ status: 'error', error: `${!relayOk ? 'The relay' : 'The web UI'} did not start in time.` });
  }
  setState({ status: 'ready', ips: lanIps() });
  if (SMOKE) {
    console.log(JSON.stringify({ smoke: 'ready', relay: relayOk, web: webOk, ips: lanIps() }));
    stopAll();
    app.quit();
  }
}

function stopAll() {
  state.status = 'stopping';
  for (const c of children) {
    try {
      c.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 520,
    height: 700,
    minWidth: 420,
    backgroundColor: '#0a0c14',
    title: 'SyncWave Local',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.loadFile(path.join(__dirname, 'renderer/index.html'));
}

ipcMain.handle('get-state', async () => {
  const urls = state.ips.map((ip) => `http://${ip}:${WEB_PORT}`);
  const qrs = await Promise.all(urls.map((u) => QRCode.toDataURL(u, { margin: 1, width: 220, color: { dark: '#0a0c14', light: '#ffffff' } })));
  return { ...state, hostUrl: `http://localhost:${WEB_PORT}`, urls, qrs };
});
ipcMain.handle('open-host', () => shell.openExternal(`http://localhost:${WEB_PORT}`));
ipcMain.handle('copy', (_e, text) => {
  if (typeof text === 'string' && /^http:\/\/[\d.]+:\d+$/.test(text)) clipboard.writeText(text);
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  if (!SMOKE) createWindow();
  void startServices();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && !SMOKE && createWindow());
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', stopAll);
