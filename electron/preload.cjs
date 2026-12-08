/**
 * electron/preload.cjs: the small, fixed bridge between the MIST page and the desktop app.
 *
 * Exposes window.mistDesktop with one call: printReport() turns the open passage plan report
 * into a PDF and shows it in a preview window (page through, print, save), the way a browser's
 * print preview does. The page cannot reach anything else in Electron or Node.
 */

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("mistDesktop", {
  printReport: (options = {}) =>
    ipcRenderer.invoke("mist:print-report", {
      title: typeof options.title === "string" ? options.title.slice(0, 120) : "",
    }),
});
