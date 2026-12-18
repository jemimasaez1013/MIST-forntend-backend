/**
 * server/createServer.js
 * Developer test mode only (`npm run dev` / `node server.js`): puts MIST's core
 * (server/mistCore.js) behind a local Express server so it can be opened in a browser and
 * tested. The desktop app does NOT use this file and opens no port; it answers the same
 * requests inside Electron (electron/main.cjs).
 *
 *   Static app:      /, /index.html, /css, /js, selected /node_modules packages
 *   JSON Library:    /api/library/...        (files in <dataDir>/library)
 *   SQLite backup:   /api/backup/...         (<dataDir>/mist.db)
 */

import express from "express";
import { createMistCore, SECURITY_HEADERS, MAP_TILE_HOSTS, PROJECT_ROOT } from "./mistCore.js";

export { MAP_TILE_HOSTS };

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function isLoopbackAddress(addr = "") {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function isLoopbackBind(host) {
  return LOOPBACK_HOSTNAMES.has(String(host || "").toLowerCase());
}

function hostnameOf(hostHeader = "") {
  const h = String(hostHeader).toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.split(":")[0];
}

/**
 * Creates the Express app around the MIST core.
 * @param {object} opts
 * @param {string} [opts.rootDir]  folder holding index.html, css/, js/, node_modules/
 * @param {string} [opts.dataDir]  writable folder for library/ and mist.db
 * @param {string} [opts.host]     bind host (used for the Host-header guard)
 */
export async function createMistApp({ rootDir = PROJECT_ROOT, dataDir, host = "127.0.0.1", logger = console, seed = true } = {}) {
  const core = await createMistCore({ rootDir, dataDir, logger, seed });

  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    next();
  });

  // ---------- API ----------
  const api = express.Router();
  const loopbackOnlyBind = isLoopbackBind(host);

  // Request guards: block other websites (Origin check, CSRF) and DNS-rebinding (Host check).
  api.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (loopbackOnlyBind && !LOOPBACK_HOSTNAMES.has(hostnameOf(req.headers.host))) {
      return res.status(403).json({ ok: false, error: "Host not allowed." });
    }
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) {
      return res.status(403).json({ ok: false, error: "Cross-origin requests are not allowed." });
    }
    next();
  });
  api.use(express.raw({ type: () => true, limit: "512mb" }));
  api.use(async (req, res) => {
    const result = await core.handleApi({
      method: req.method,
      path: req.url.split("?")[0],
      contentType: req.headers["content-type"] || "",
      body: Buffer.isBuffer(req.body) ? req.body : undefined,
      isLocal: isLoopbackAddress(req.socket.remoteAddress),
    });
    res.status(result.status).json(result.json);
  });
  // Oversized bodies from express.raw()
  api.use((err, _req, res, _next) => {
    const status = err.status || err.statusCode || 400;
    res.status(status).json({ ok: false, error: status === 413 ? "Request body is too large." : "Bad request." });
  });
  app.use("/api", api);

  // ---------- Static app ----------
  app.use(async (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const file = await core.serveStatic(req.path);
    if (file.status !== 200) return next();
    res.type(file.type).send(file.body);
  });

  return { app, ...core };
}

/** Creates the app and starts listening. Resolves with { server, url, port, close, ... }. */
export async function startMistServer({
  port = Number(process.env.PORT) || 3000,
  host = process.env.HOST || "127.0.0.1",
  ...opts
} = {}) {
  const ctx = await createMistApp({ host, ...opts });
  const server = await new Promise((resolve, reject) => {
    const s = ctx.app.listen(port, host, () => resolve(s));
    s.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address !== "object") {
    server.close();
    throw new Error(`Could not listen on ${host}:${port}.`);
  }
  const actualPort = address.port;
  const displayHost = host.includes(":") ? `[${host}]` : host;
  return {
    ...ctx,
    server,
    port: actualPort,
    url: `http://${displayHost === "0.0.0.0" ? "127.0.0.1" : displayHost}:${actualPort}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          ctx.backup.close();
          resolve();
        });
        server.closeAllConnections?.();
      }),
  };
}
