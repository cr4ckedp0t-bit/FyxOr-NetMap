const { app, BrowserWindow, dialog, session } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

let mainWindow = null;
let backendProcess = null;
let ownsBackend = false;

function shouldDisableLinuxSandbox() {
  if (process.platform !== 'linux') return false;
  if (process.env.FYXOR_NO_SANDBOX === '1') return true;
  const sandboxHelper = path.join(path.dirname(process.execPath), 'chrome-sandbox');
  try {
    const st = fs.statSync(sandboxHelper);
    const hasRootSuid = st.uid === 0 && (st.mode & 0o4000) !== 0;
    if (!hasRootSuid) return true;
  } catch {
    return true;
  }
  try {
    const usernsRestrict = fs
      .readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8')
      .trim();
    if (usernsRestrict === '1') return true;
  } catch {
    // Kernel without apparmor_restrict_unprivileged_userns
  }
  return false;
}

if (shouldDisableLinuxSandbox()) {
  app.commandLine.appendSwitch('no-sandbox');
}

function probeHealthOnce(url, timeoutMs = 600) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(Boolean(res.statusCode && res.statusCode >= 200 && res.statusCode < 400));
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function waitForServer(url, childProc, getExitError, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };

    if (childProc) {
      childProc.once('error', (err) => {
        finish(new Error(`Backend process error: ${err.message}`));
      });
      childProc.once('exit', (code, signal) => {
        const extra = getExitError ? getExitError() : '';
        finish(
          new Error(
            `Local backend exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'none'}).${
              extra ? `\n${extra}` : ''
            }`
          )
        );
      });
    }

    const attempt = () => {
      if (settled) return;
      http
        .get(url, (res) => {
          res.resume();
          finish();
        })
        .on('error', () => {
          if (settled) return;
          if (Date.now() - started > timeoutMs) {
            const extra = getExitError ? getExitError() : '';
            finish(
              new Error(
                `Timed out waiting for local FyxOr NetMap backend.${extra ? `\n${extra}` : ''}`
              )
            );
            return;
          }
          setTimeout(attempt, 200);
        });
    };
    attempt();
  });
}

function openServerLogFile() {
  try {
    const stateDir = path.join(
      process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'),
      'fyxor-netmap'
    );
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const logPath = path.join(stateDir, 'desktop-server.log');
    const fd = fs.openSync(logPath, 'w', 0o600);
    return { fd, logPath };
  } catch {
    return null;
  }
}

async function startLocalServer(port) {
  const healthUrl = `http://127.0.0.1:${port}/api/health`;
  if (await probeHealthOnce(healthUrl)) {
    ownsBackend = false;
    return null;
  }

  const rootDir = path.resolve(__dirname, '..');
  const compiledServer = path.join(rootDir, 'dist', 'server.mjs');
  const tsServer = path.join(rootDir, 'server.ts');

  let spawnCmd = process.execPath;
  let spawnArgs = [];
  const spawnEnv = {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    FYXOR_ALLOW_LOCAL_SCAN: '1',
    FYXOR_HTTPS_CERT: '',
    FYXOR_HTTPS_KEY: '',
    FYXOR_HTTPS_CA: '',
    FYXOR_HTTPS_REDIRECT_PORT: '',
  };

  if (fs.existsSync(compiledServer)) {
    spawnArgs = [compiledServer];
    spawnEnv.ELECTRON_RUN_AS_NODE = '1';
  } else if (fs.existsSync(tsServer)) {
    // Electron binary disables TypeScript strip-types under ELECTRON_RUN_AS_NODE,
    // so fall back to system Node.js when dist/server.mjs is absent.
    spawnCmd = 'node';
    spawnArgs = [tsServer];
  } else {
    throw new Error(`Missing backend entrypoint (${compiledServer} or ${tsServer}).`);
  }

  const logHandle = openServerLogFile();
  let stderrTail = '';

  backendProcess = spawn(spawnCmd, spawnArgs, {
    cwd: rootDir,
    env: spawnEnv,
    stdio: ['ignore', logHandle ? logHandle.fd : 'ignore', 'pipe'],
  });
  ownsBackend = true;

  if (backendProcess.stderr) {
    backendProcess.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderrTail = (stderrTail + text).slice(-1200);
      if (logHandle) {
        try {
          fs.writeSync(logHandle.fd, chunk);
        } catch {
          // ignore log write failure
        }
      }
    });
  }

  if (logHandle) {
    backendProcess.once('close', () => {
      try {
        fs.closeSync(logHandle.fd);
      } catch {
        // ignore close failure
      }
    });
  }

  await waitForServer(healthUrl, backendProcess, () => {
    const trimmed = stderrTail.trim();
    if (logHandle) {
      return `${trimmed ? `${trimmed}\n` : ''}Log: ${logHandle.logPath}`;
    }
    return trimmed;
  });

  return logHandle ? logHandle.logPath : null;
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
  const msg = err instanceof Error ? err.message : String(err);
  console.error('Failed to launch FyxOr NetMap desktop:', msg);
  try {
    dialog.showErrorBox('FyxOr NetMap Failed to Start', msg);
  } catch {
    // Ignore if dialog cannot initialize
  }
  app.quit();
});

app.on('window-all-closed', () => {
  if (backendProcess && ownsBackend) {
    backendProcess.kill();
    backendProcess = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (backendProcess && ownsBackend) {
    backendProcess.kill();
    backendProcess = null;
  }
});
