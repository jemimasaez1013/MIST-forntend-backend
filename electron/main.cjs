/**
 * electron/main.cjs: MIST desktop app (Electron main process).
 *
 * Starts the same server as `npm start` (server/createServer.js) inside the app on a fixed
 * loopback port, then opens it in a locked-down window. The port is fixed on purpose:
 * IndexedDB data is tied to the page origin (host + port), so a stable port keeps saved
 * sessions between launches. Override with MIST_DESKTOP_PORT if 47821 is taken.
 *
 * Data folder (override with MIST_DATA_DIR):
 *   development (npm run desktop):  <project>/data   (shared with `npm start`)
 *   installed app:                  %APPDATA%/MIST/data
 */

const { app, BrowserWindow, Menu, dialog, session, shell } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const DESKTOP_PORT = Number(process.env.MIST_DESKTOP_PORT) || 47821;
const ROOT_DIR = path.join(__dirname, "..");

let mainWindow = null;
let serverHandle = null;
let quitting = false;

// Only one MIST window at a time. A second launch must stop here: app.quit() is asynchronous,
// so without the early exit below it would still run startup, try to start a second server on
// the same port, and show a misleading "MIST could not start" error. Instead the running
// instance receives "second-instance" and brings its window to the front.
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) {
  app.exit(0);
}

function dataDirectory() {
  if (process.env.MIST_DATA_DIR) return path.resolve(process.env.MIST_DATA_DIR);
  return app.isPackaged ? path.join(app.getPath("userData"), "data") : path.join(ROOT_DIR, "data");
}

async function startServer() {
  const { startMistServer } = await import(
    pathToFileURL(path.join(ROOT_DIR, "server", "createServer.js")).href
  );
  return startMistServer({
    port: DESKTOP_PORT,
    host: "127.0.0.1",
    rootDir: ROOT_DIR,
    dataDir: dataDirectory(),
  });
}

function buildMenu() {
  const template = [
    {
      label: "File",
      submenu: [
        {
          label: "Open Data Folder",
          click: () => shell.openPath(serverHandle?.dataDir || dataDirectory()),
        },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        ...(app.isPackaged ? [] : [{ type: "separator" }, { role: "toggleDevTools" }]),
      ],
    },
    {
      label: "Help",
      submenu: [
        {
          label: "About MIST",
          click: () =>
            dialog.showMessageBox(mainWindow, {
              type: "info",
              title: "About MIST",
              message: "MIST — Maritime Interactive Simulation Training",
              detail: `Version ${app.getVersion()}\nElectron ${process.versions.electron}\nData: ${
                serverHandle?.dataDir || dataDirectory()
              }`,
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const appOrigin = new URL(serverHandle.url).origin;

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: "MIST Voyage Planning System",
    backgroundColor: "#f1ede4",
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());

  // Never open new windows inside the app; send https links to the system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // Never navigate the app window away from the MIST server.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin !== appOrigin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.loadURL(serverHandle.url);
}

if (hasInstanceLock) registerAppLifecycle();

function registerAppLifecycle() {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // MIST needs no camera, microphone, location, notifications, etc.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

    try {
      serverHandle = await startServer();
    } catch (err) {
      const busy = err && err.code === "EADDRINUSE";
      dialog.showErrorBox(
        "MIST could not start",
        busy
          ? `Port ${DESKTOP_PORT} is already in use on this computer.\nClose the other program, or set MIST_DESKTOP_PORT to a free port.`
          : `The built-in MIST server failed to start:\n${err?.message || err}`
      );
      app.exit(1);
      return;
    }

    buildMenu();
    createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    // Give the page's final backup request (sent on pagehide) a moment to reach the server.
    setTimeout(() => app.quit(), 400);
  });

  app.on("before-quit", (event) => {
    if (quitting || !serverHandle) return;
    quitting = true;
    event.preventDefault();
    serverHandle
      .close()
      .catch(() => {})
      .finally(() => app.quit());
  });
}
