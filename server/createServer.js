/**
 * server/createServer.js
 * Builds and starts the MIST HTTP server. Used by `node server.js` (browser mode) and by
 * the Electron desktop app (electron/main.cjs), so both run exactly the same server.
 *
 *   Static app:      /, /index.html, /css, /js, selected /node_modules packages
 *   JSON Library:    /api/library/...        (files in <dataDir>/library)
 *   SQLite backup:   /api/backup/...         (<dataDir>/mist.db)
 */

import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLibraryStore, LibraryError } from "./libraryStore.js";
import { createBackupStore, readSessionsFromDbBytes } from "./backupStore.js";
import { LIBRARY_KINDS, LIBRARY_MAX_BYTES } from "../js/libraryValidation.js";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Remote hosts the map needs at runtime (vector tiles, TileJSON, glyphs).
// Keep in sync with the style sources in js/chartEngine.js initMap().
export const MAP_TILE_HOSTS = [
  "https://tiles.openfreemap.org",
  "https://demotiles.maplibre.org",
  "https://tiles.openseamap.org", // Free plotting seamark overlay (refreshFreePlotWorldDetail)
];

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  // MapLibre 6 loads its worker from /node_modules ('self'); blob: kept for worker/image URLs.
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  // index.html and the JS modules use inline style attributes extensively.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' ${MAP_TILE_HOSTS.join(" ")}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

// Fail loudly if client dependencies were never installed. Without them the page
// requests /node_modules/maplibre-gl/... and gets a 404 HTML page back, which the
// browser reports as "Refused to execute script ... MIME type 'text/html'".
const REQUIRED_CLIENT_FILES = [
  "node_modules/maplibre-gl/dist/maplibre-gl.mjs",
  "node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs",
  "node_modules/maplibre-gl/dist/maplibre-gl.css",
  "node_modules/@turf/turf/turf.min.js",
];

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

/** Seeds an empty library with the built-in practice scenario and rubrics (first run only). */
async function seedLibrary(library, logger) {
  try {
    const data = await import("../js/data/staticChartData.js");
    const { buildLocalScenarioPackage } = await import("../js/scenarioManager.js");
    library.ensureDirs();
    library.create(
      "scenarios",
      buildLocalScenarioPackage(
        data.ESTI_MAR_0065_TEMPLATE_SCENARIO,
        data.ESTI_MAR_0065_RUBRIC,
        data.GIBRALTAR_CHART_GEOJSON
      ),
      "esti-mar-0065-practice.json"
    );
    library.create(
      "charts",
      { ...data.MARINDUQUE_BASE_CHART_GEOJSON, name: "Marinduque / Tayabas Bay base chart" },
      "marinduque-base-chart.geojson"
    );
    library.create(
      "charts",
      { ...data.GIBRALTAR_CHART_GEOJSON, name: "Strait of Gibraltar chart" },
      "gibraltar-chart.geojson"
    );
    library.create("rubrics", data.STCW_DEFAULT_RUBRIC, "stcw-default-rubric.json");
    library.create("rubrics", data.ESTI_MAR_0065_RUBRIC, "esti-mar-0065-rubric.json");
  } catch (err) {
    logger.warn?.(`MIST: could not seed the JSON library: ${err.message}`);
  }
}

/**
 * Creates the Express app plus its stores.
 * @param {object} opts
 * @param {string} [opts.rootDir]  folder holding index.html, css/, js/, node_modules/
 * @param {string} [opts.dataDir]  writable folder for library/ and mist.db
 * @param {string} [opts.host]     bind host (used for the Host-header guard)
 */
export async function createMistApp({
  rootDir = PROJECT_ROOT,
  dataDir = process.env.MIST_DATA_DIR || path.join(PROJECT_ROOT, "data"),
  host = "127.0.0.1",
  logger = console,
  seed = true,
} = {}) {
  const missing = REQUIRED_CLIENT_FILES.filter((f) => !fs.existsSync(path.join(rootDir, f)));
  if (missing.length > 0) {
    logger.error?.("\nMIST: required client files are missing:");
    missing.forEach((f) => logger.error?.("  - " + f));
    logger.error?.('Run "npm install" in this folder, then start the server again.\n');
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const library = createLibraryStore(dataDir);
  if (seed && library.isUninitialized()) await seedLibrary(library, logger);
  library.ensureDirs();
  const backup = createBackupStore(dataDir, { logger });

  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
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
  api.use(express.json({ limit: LIBRARY_MAX_BYTES + 64 * 1024 }));

  // Library changes are only allowed from this computer, even when serving a classroom LAN.
  const requireLocalWriter = (req, res, next) => {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      return res
        .status(403)
        .json({ ok: false, error: "Library changes are only allowed on the host computer." });
    }
    next();
  };

  const wrap = (fn) => (req, res) => {
    try {
      fn(req, res);
    } catch (err) {
      if (err instanceof LibraryError) {
        res.status(err.status).json({ ok: false, code: err.code, error: err.message });
      } else {
        logger.error?.(err);
        res.status(500).json({ ok: false, error: "Internal server error." });
      }
    }
  };

  const readBodyContent = (req) => {
    const body = req.body;
    if (!body || typeof body !== "object" || !("content" in body)) {
      throw new LibraryError(400, "BAD_BODY", 'Expected a JSON body { "content": ..., "fileName"?: ... }.');
    }
    return { content: body.content, fileName: typeof body.fileName === "string" ? body.fileName : "" };
  };

  api.get("/health", (_req, res) => res.json({ ok: true, backup: backup.status() }));

  api.get("/library", wrap((_req, res) => {
    const kinds = {};
    for (const kind of LIBRARY_KINDS) kinds[kind] = library.list(kind);
    res.json({ ok: true, kinds });
  }));
  api.get("/library-trash", wrap((_req, res) => res.json({ ok: true, items: library.listTrash() })));
  api.post("/library-trash/:trashId/restore", requireLocalWriter, wrap((req, res) => {
    res.json({ ok: true, item: library.restore(req.params.trashId) });
  }));
  api.get("/library/:kind", wrap((req, res) => res.json({ ok: true, items: library.list(req.params.kind) })));
  api.get("/library/:kind/:id", wrap((req, res) => res.json({ ok: true, item: library.get(req.params.kind, req.params.id) })));
  api.post("/library/:kind", requireLocalWriter, wrap((req, res) => {
    const { content, fileName } = readBodyContent(req);
    res.status(201).json({ ok: true, item: library.create(req.params.kind, content, fileName) });
  }));
  api.put("/library/:kind/:id", requireLocalWriter, wrap((req, res) => {
    const { content, fileName } = readBodyContent(req);
    res.json({ ok: true, item: library.update(req.params.kind, req.params.id, content, fileName) });
  }));
  api.delete("/library/:kind/:id", requireLocalWriter, wrap((req, res) => {
    res.json({ ok: true, ...library.remove(req.params.kind, req.params.id) });
  }));

  api.get("/backup/status", (_req, res) => res.json({ ok: true, ...backup.status() }));
  api.get("/backup/sessions", (_req, res) => res.json({ ok: true, items: backup.list() }));
  api.get("/backup/sessions/:key", (req, res) => {
    const record = backup.get(req.params.key);
    if (!record) return res.status(404).json({ ok: false, error: "Backup not found." });
    res.json({ ok: true, record });
  });
  api.post("/backup/sessions", wrap((req, res) => {
    const result = backup.save(req.body?.record);
    res.status(result.status).json(result);
  }));

  // Instructor: gather results from another PC. The body is that PC's mist.db file; its valid
  // records are added to this PC's backup and returned so the app can add them to its own store.
  api.post(
    "/backup/import",
    requireLocalWriter,
    express.raw({ type: "application/octet-stream", limit: "512mb" }),
    (req, res) => {
      let parsed;
      try {
        parsed = readSessionsFromDbBytes(req.body);
      } catch (err) {
        const status = err?.code === "BACKUP_DISABLED" ? 503 : 422;
        return res.status(status).json({ ok: false, code: err?.code || "IMPORT_FAILED", error: err?.message || "Import failed." });
      }
      let savedToBackup = 0;
      for (const rec of parsed.records) {
        try {
          const r = backup.save(rec);
          if (r.ok && !r.stale && !r.unchanged) savedToBackup += 1;
        } catch (err) {
          logger.warn?.("MIST import: could not back up a record:", err?.message || err);
        }
      }
      res.json({ ok: true, found: parsed.found, invalid: parsed.invalid, savedToBackup, records: parsed.records });
    }
  );

  // Malformed JSON / oversized bodies from express.json()
  api.use((err, _req, res, _next) => {
    const status = err.status || err.statusCode || 400;
    res.status(status).json({
      ok: false,
      error: status === 413 ? "Request body is too large." : "Malformed JSON request body.",
    });
  });
  api.use((_req, res) => res.status(404).json({ ok: false, error: "Unknown API endpoint." }));
  app.use("/api", api);

  // ---------- Static app ----------
  app.use("/css", express.static(path.join(rootDir, "css")));
  app.use("/js", express.static(path.join(rootDir, "js")));
  for (const pkg of ["@fontsource", "maplibre-gl", "@turf"]) {
    app.use(`/node_modules/${pkg}`, express.static(path.join(rootDir, "node_modules", pkg)));
  }
  const sendIndex = (_req, res) => res.sendFile(path.join(rootDir, "index.html"));
  app.get("/", sendIndex);
  app.get("/index.html", sendIndex);

  return { app, library, backup, dataDir };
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
