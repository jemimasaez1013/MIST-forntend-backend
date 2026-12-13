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
 *   portable .exe / "MIST Data":    <folder of MIST.exe>/MIST Data
 *   installed app:                  %APPDATA%/MIST/data
 * In portable mode the app's browser storage (sessions, settings, PIN) is kept in
 * <data folder>/profile too, so the work travels with MIST to any PC (see "Portable data").
 *
 * Start-up: a small splash window (electron/splash.html) appears at once and stays for at least
 * SPLASH_MIN_MS (long enough for its full intro animation) while the server starts and the app
 * window loads behind it.
 *
 * Printing: the page's "Print to PDF" calls window.mistDesktop.printReport() (electron/preload.cjs).
 * The report is rendered to a PDF with the page's print styles and opened in a preview window
 * (Chromium's PDF viewer: page through, print, save), like a browser's print preview.
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const DESKTOP_PORT = Number(process.env.MIST_DESKTOP_PORT) || 47821;
const ROOT_DIR = path.join(__dirname, "..");

const SPLASH_MIN_MS = 10000; // the splash stays at least this long (its full animation runs ~9.9 s)
const MAIN_WINDOW_TIMEOUT_MS = 20000; // show the app anyway if it never reports ready

let mainWindow = null;
let splashWindow = null;
let splashShownAt = 0;
let serverHandle = null;
let quitting = false;

// The chart (MapLibre) needs WebGL2. On Linux, including WSL, Chromium's GPU blocklist often
// switches WebGL2 off ("WebGL2 blocklisted"), which leaves the map blank. Ignoring the
// blocklist there lets WebGL2 run, through the GPU or Mesa's software renderer.
// Windows and macOS keep Chromium's defaults.
if (process.platform === "linux") {
  app.commandLine.appendSwitch("ignore-gpu-blocklist");
}

// Only one MIST window at a time. A second launch must stop here: app.quit() is asynchronous,
// so without the early exit below it would still run startup, try to start a second server on
// the same port, and show a misleading "MIST could not start" error. Instead the running
// instance receives "second-instance" and brings its window to the front.
// ---- Portable data: everything MIST saves travels with the MIST folder ----------------------
// MIST is carried from PC to PC (USB drive, shared folder). Its saved work lives in two places:
// the data folder (JSON library, SQLite backup) and the app's browser storage (sessions, results,
// settings, instructor PIN). Chromium keeps the browser storage in %APPDATA%\<app> on each PC,
// so on a new PC MIST used to start like a fresh install. In portable mode both are kept in the
// MIST folder instead, so every PC sees the same trainees, results and PIN.
//
// Portable mode is on when MIST runs from its project folder (npm run desktop), from an
// electron-builder "portable" .exe, or from an unpacked build that has a "MIST Data" folder
// beside MIST.exe. An installed copy keeps using %APPDATA%\MIST, as before.
const PC_PROFILE_DIR = app.getPath("userData"); // this PC's own browser storage (before the switch)

function portableDataDirectory() {
  if (process.env.MIST_DATA_DIR) return path.resolve(process.env.MIST_DATA_DIR);
  if (!app.isPackaged) return path.join(ROOT_DIR, "data");
  if (process.env.PORTABLE_EXECUTABLE_DIR) return path.join(process.env.PORTABLE_EXECUTABLE_DIR, "MIST Data");
  const beside = path.join(path.dirname(process.execPath), "MIST Data");
  return fs.existsSync(beside) ? beside : null;
}

const PORTABLE_DATA_DIR = portableDataDirectory();
let DATA_DIR = PORTABLE_DATA_DIR || path.join(PC_PROFILE_DIR, "data");
// The browser storage folder inside the data folder ("profile")
const PORTABLE_PROFILE_DIR = PORTABLE_DATA_DIR ? path.join(PORTABLE_DATA_DIR, "profile") : null;

// The browser-storage folders that hold MIST's saved work (the rest is cache and is rebuilt)
const PROFILE_PARTS = ["IndexedDB", "Local Storage"];

/**
 * First portable start on a PC that already has MIST work saved the old way: copy that PC's
 * browser storage into the MIST folder once, so nothing saved before this version is lost.
 * Only when the MIST folder has none yet; afterwards the MIST folder's copy is the one used.
 */
function adoptThisPcProfile() {
  if (!PORTABLE_PROFILE_DIR || PORTABLE_PROFILE_DIR === PC_PROFILE_DIR) return;
  if (PROFILE_PARTS.some((p) => fs.existsSync(path.join(PORTABLE_PROFILE_DIR, p)))) return;
  for (const part of PROFILE_PARTS) {
    const from = path.join(PC_PROFILE_DIR, part);
    if (!fs.existsSync(from)) continue;
    try {
      fs.cpSync(from, path.join(PORTABLE_PROFILE_DIR, part), { recursive: true, errorOnExist: false });
      console.log(`[MIST] Copied this PC's saved ${part} into ${PORTABLE_PROFILE_DIR}`);
    } catch (err) {
      console.warn(`[MIST] Could not copy this PC's ${part}:`, err?.message || err);
    }
  }
}

if (PORTABLE_PROFILE_DIR) {
  try {
    fs.mkdirSync(PORTABLE_PROFILE_DIR, { recursive: true });
    adoptThisPcProfile();
    // must run before the app is ready (and before the single-instance lock, which lives there)
    app.setPath("userData", PORTABLE_PROFILE_DIR);
  } catch (err) {
    // read-only drive or similar: fall back to this PC's storage rather than not starting
    console.warn("[MIST] Portable data folder not writable, using this PC's storage:", err?.message || err);
    DATA_DIR = path.join(PC_PROFILE_DIR, "data");
  }
}

const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) {
  app.exit(0);
}

function dataDirectory() {
  return DATA_DIR;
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

function createSplash() {
  splashShownAt = Date.now();
  splashWindow = new BrowserWindow({
    width: 660, // 1.5x the original 440 x 340 design; splash.html zooms its content to match
    height: 510,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    center: true,
    show: false,
    title: "MIST",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  splashWindow.once("ready-to-show", () => {
    splashShownAt = Date.now();
    splashWindow?.show();
  });
  splashWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  splashWindow.webContents.on("will-navigate", (event) => event.preventDefault());
  splashWindow.on("closed", () => {
    splashWindow = null;
  });
  splashWindow.loadFile(path.join(__dirname, "splash.html"));
}

function closeSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.destroy();
  splashWindow = null;
}

const SPLASH_FADE_OUT_MS = 350; // splash fades away...
const MAIN_FADE_IN_MS = 450; // ...then the app window fades in (window opacity: Windows/macOS; instant on Linux)

/** Animates a window's opacity from `from` to `to`, then calls `done`. Stops quietly if the window closes. */
function fadeWindow(win, from, to, ms, done) {
  const start = Date.now();
  const step = () => {
    if (!win || win.isDestroyed()) return done?.();
    const t = Math.min(1, (Date.now() - start) / ms);
    const eased = 1 - Math.pow(1 - t, 3); // ease-out
    win.setOpacity(from + (to - from) * eased);
    if (t < 1) setTimeout(step, 16);
    else done?.();
  };
  step();
}

/** Shows the app window once it is ready and the splash has been up for SPLASH_MIN_MS: the splash
 *  fades out, then the app window fades in, instead of one window replacing the other at once. */
function revealMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isVisible()) return;
  const wait = Math.max(0, SPLASH_MIN_MS - (Date.now() - splashShownAt));
  setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const showMain = () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      closeSplash();
      mainWindow.setOpacity(0);
      mainWindow.maximize(); // open filling the screen (F11 / View > Toggle Full Screen for full screen)
      mainWindow.show();
      mainWindow.focus();
      fadeWindow(mainWindow, 0, 1, MAIN_FADE_IN_MS);
    };
    if (splashWindow && !splashWindow.isDestroyed()) fadeWindow(splashWindow, 1, 0, SPLASH_FADE_OUT_MS, showMain);
    else showMain();
  }, wait);
}

function createWindow() {
  const appOrigin = new URL(serverHandle.url).origin;

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: "MIST — Maritime Interactive Simulation Training",
    backgroundColor: "#f1ede4",
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  mainWindow.once("ready-to-show", revealMainWindow);
  setTimeout(revealMainWindow, MAIN_WINDOW_TIMEOUT_MS);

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

// ---------------------------------------------------------------------------
// Passage plan print preview
// ---------------------------------------------------------------------------

let previewWindow = null;
let previewFile = null;

function removePreviewFile() {
  if (previewFile) fs.rm(previewFile, { force: true }, () => {});
  previewFile = null;
}

/** File name for the PDF: "MIST passage plan - <exercise> - <date>.pdf", safe on Windows. */
function previewFileName(title) {
  const clean = String(title || "")
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  const day = new Date().toISOString().slice(0, 10);
  return `MIST passage plan${clean ? ` - ${clean}` : ""} - ${day}.pdf`;
}

/** Renders the open report to a PDF (print styles, A4) and shows it in the preview window. */
async function printReportPreview(event, options = {}) {
  if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, error: "Not allowed" };
  const pdf = await mainWindow.webContents.printToPDF({
    printBackground: true,
    preferCSSPageSize: true,
    pageSize: "A4",
    displayHeaderFooter: false,
  });

  const dir = path.join(app.getPath("temp"), "MIST");
  fs.mkdirSync(dir, { recursive: true });
  removePreviewFile();
  previewFile = path.join(dir, previewFileName(options.title));
  fs.writeFileSync(previewFile, pdf);

  if (!previewWindow || previewWindow.isDestroyed()) {
    previewWindow = new BrowserWindow({
      width: 980,
      height: 940,
      minWidth: 640,
      minHeight: 480,
      parent: mainWindow,
      title: "Passage plan — print preview",
      backgroundColor: "#525659",
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        plugins: true, // Chromium's built-in PDF viewer (zoom, page through, print, save)
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
      },
    });
    previewWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    previewWindow.once("ready-to-show", () => previewWindow?.show());
    previewWindow.on("closed", () => {
      previewWindow = null;
      removePreviewFile();
    });
  }
  await previewWindow.loadURL(pathToFileURL(previewFile).href);
  previewWindow.setTitle(`Passage plan — print preview (${path.basename(previewFile)})`);
  previewWindow.show();
  previewWindow.focus();
  return { ok: true };
}

if (hasInstanceLock) registerAppLifecycle();

function registerAppLifecycle() {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isVisible()) {
      splashWindow?.focus(); // still starting up
    } else if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // MIST needs no camera, microphone, location, notifications, etc.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    createSplash();

    try {
      serverHandle = await startServer();
    } catch (err) {
      closeSplash();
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

    ipcMain.handle("mist:print-report", (event, options) =>
      printReportPreview(event, options).catch((err) => ({ ok: false, error: String(err?.message || err) }))
    );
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
