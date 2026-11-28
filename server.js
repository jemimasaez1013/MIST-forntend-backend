/**
 * server.js: browser-mode entry point (`npm start`).
 * Local-only by default so the training app is not reachable from the LAN.
 * To serve a classroom network deliberately, start with HOST=0.0.0.0.
 * Data (JSON library + SQLite backup) lives in ./data unless MIST_DATA_DIR is set.
 */
import { startMistServer } from "./server/createServer.js";

try {
  const { url, dataDir, backup } = await startMistServer();
  console.log(`MIST Voyage Planning System listening on ${url}`);
  console.log(`MIST data folder: ${dataDir} (SQLite backup ${backup.enabled ? "on" : "OFF"})`);
} catch (err) {
  console.error(`MIST: could not start the server: ${err.message}`);
  process.exit(1);
}
