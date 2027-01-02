const { app, BrowserWindow, Tray, Menu, nativeImage, session, shell, dialog } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let mainWindow = null;
let tray = null;
let httpServer = null;
let isQuitting = false;
let actualPort = 3456;

// P1-C6: Prevent launching two instances of My Smart Store simultaneously
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (!mainWindow.isVisible()) mainWindow.show();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

async function startBackend() {
  const userDataDir = path.join(app.getPath('userData'), 'data');
  process.env.WASITA_DATA_DIR = userDataDir;

  const serverEntry = pathToFileURL(path.join(__dirname, '..', 'server', 'index.mjs')).href;
  const { startServer } = await import(serverEntry);

  const bindHost = process.env.WASITA_HOST || '127.0.0.1';
  try {
    return await startServer(3456, bindHost);
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      return await startServer(0, '127.0.0.1');
    }
    throw err;
  }
}

function showMainWindow() {
  if (!mainWindow) return;
  if (!mainWindow.isVisible()) mainWindow.show();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

function setupSystemTray() {
  if (tray) return;
  try {
    const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
    const icon = nativeImage.createFromPath(iconPath);
    tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
    tray.setToolTip('متجري الذكي — يعمل في الخلفية');

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'فتح متجري الذكي',
        click: () => showMainWindow(),
      },
      { type: 'separator' },
      {
        label: 'خروج نهائي وإيقاف المتجر',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(contextMenu);
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  } catch (err) {
    console.warn('[Electron] Tray initialization skipped:', err && err.message ? err.message : err);
  }
}

async function createWindow() {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (['media', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission)) {
      return callback(true);
    }
    callback(false);
  });

  try {
    const started = await startBackend();
    httpServer = started.server;
    actualPort = started.port;
  } catch (err) {
    dialog.showErrorBox('خطأ في تشغيل متجري الذكي', String(err && err.message ? err.message : err));
    isQuitting = true;
    app.quit();
    return;
  }

  setupSystemTray();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    title: 'متجري الذكي',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  await mainWindow.loadURL(`http://127.0.0.1:${actualPort}`);

  // Minimize to System Tray instead of killing the WhatsApp connection when clicking X
  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

if (gotSingleInstanceLock) {
  app.whenReady().then(createWindow);
}

app.on('before-quit', () => {
  isQuitting = true;
  if (httpServer) {
    try {
      httpServer.close();
    } catch {
      // ignore
    }
  }
});

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') {
    app.quit();
  }
});
