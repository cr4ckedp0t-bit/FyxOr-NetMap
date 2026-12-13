const { app, BrowserWindow, session } = require('electron');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

let mainWindow = null;
let backendProcess = null;

function waitForServer(url, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      http
        .get(url, (res) => {
          res.resume();
          resolve();
        })
        .on('error', () => {
          if (Date.now() - started > timeoutMs) {
            reject(new Error('Timed out waiting for local FyxOr NetMap backend.'));
            return;
          }
          setTimeout(attempt, 200);
        });
    };
    attempt();
  });
}

async function startLocalServer(port) {
  const rootDir = path.resolve(__dirname, '..');
  const serverEntry = path.join(rootDir, 'server.ts');
  const [major, minor] = process.versions.node.split('.').map(Number);
  const nodeArgs = major === 22 && minor >= 6 && minor < 18 ? ['--experimental-strip-types', serverEntry] : [serverEntry];

  backendProcess = spawn(process.execPath, nodeArgs, {
    cwd: rootDir,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      ELECTRON_RUN_AS_NODE: '1',
    },
    stdio: 'ignore',
  });

  await waitForServer(`http://127.0.0.1:${port}/api/health`);
}

async function createWindow() {
  const parsedPort = Number(process.env.FYXOR_PORT || 34710);
  const port = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535 ? parsedPort : 34710;
  const appOrigin = `http://127.0.0.1:${port}`;
  await startLocalServer(port);

  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'FyxOr NetMap',
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    icon: path.resolve(__dirname, '../public/pwa-512x512.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      allowRunningInsecureContent: false,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const parsed = new URL(targetUrl);
      if (parsed.origin !== appOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  await mainWindow.loadURL(appOrigin);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.setName('FyxOr NetMap');

app.whenReady().then(createWindow).catch((err) => {
  console.error('Failed to launch FyxOr NetMap desktop:', err);
  app.quit();
});

app.on('window-all-closed', () => {
  if (backendProcess) {
    backendProcess.kill();
    backendProcess = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (backendProcess) {
    backendProcess.kill();
    backendProcess = null;
  }
});
