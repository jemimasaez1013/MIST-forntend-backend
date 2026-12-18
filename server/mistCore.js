/**
 * server/mistCore.js
 * MIST's file serving, JSON Library and SQLite backup, with no web server attached.
 *
 *   Desktop app (electron/main.cjs): answers the MIST window's requests directly inside
 *   Electron. No port is opened and no server runs.
 *   Developer test mode (`npm run dev`, server/createServer.js): the same core behind Express,
 *   so tests and browser checks run exactly the same code.
 *
 * handleApi(): /api/... requests -> { status, json }
 * serveStatic(): index.html, css/, js/ and the needed node_modules packages -> { status, body, type }
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLibraryStore, LibraryError } from "./libraryStore.js";
import { createBackupStore, readSessionsFromDbBytes } from "./backupStore.js";
import { LIBRARY_KINDS, LIBRARY_MAX_BYTES } from "../js/libraryValidation.js";

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

/** Headers sent with every response (page, files and API). */
export const SECURITY_HEADERS = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

// Fail loudly if client dependencies were never installed.
const REQUIRED_CLIENT_FILES = [
  "node_modules/maplibre-gl/dist/maplibre-gl.mjs",
  "node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs",
  "node_modules/maplibre-gl/dist/maplibre-gl.css",
  "node_modules/@turf/turf/turf.min.js",
];

/** Folders the page may load files from (URL prefix -> folder under rootDir). */
const STATIC_FOLDERS = [
  "css",
  "js",
  "node_modules/@fontsource",
  "node_modules/maplibre-gl",
  "node_modules/@turf",
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".geojson": "application/geo+json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

const JSON_BODY_LIMIT = LIBRARY_MAX_BYTES + 64 * 1024;
const IMPORT_BODY_LIMIT = 512 * 1024 * 1024;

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

class BodyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBodyContent(body) {
  if (!body || typeof body !== "object" || !("content" in body)) {
    throw new LibraryError(400, "BAD_BODY", 'Expected a JSON body { "content": ..., "fileName"?: ... }.');
  }
  return { content: body.content, fileName: typeof body.fileName === "string" ? body.fileName : "" };
}

/**
 * Builds the core: stores plus request handlers.
 * @param {object} opts
 * @param {string} [opts.rootDir]  folder holding index.html, css/, js/, node_modules/
 * @param {string} [opts.dataDir]  writable folder for library/ and mist.db
 */
export async function createMistCore({
  rootDir = PROJECT_ROOT,
  dataDir = process.env.MIST_DATA_DIR || path.join(PROJECT_ROOT, "data"),
  logger = console,
  seed = true,
} = {}) {
  const missing = REQUIRED_CLIENT_FILES.filter((f) => !fs.existsSync(path.join(rootDir, f)));
  if (missing.length > 0) {
    logger.error?.("\nMIST: required client files are missing:");
    missing.forEach((f) => logger.error?.("  - " + f));
    logger.error?.('Run "npm install" in this folder, then start MIST again.\n');
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const library = createLibraryStore(dataDir);
  if (seed && library.isUninitialized()) await seedLibrary(library, logger);
  library.ensureDirs();
  const backup = createBackupStore(dataDir, { logger });

  const jsonBody = (contentType, raw) => {
    if (!/^application\/json\b/i.test(contentType || "")) return undefined;
    if (!raw || raw.length === 0) return {};
    if (raw.length > JSON_BODY_LIMIT) throw new BodyError(413, "Request body is too large.");
    let parsed;
    try {
      parsed = JSON.parse(Buffer.from(raw).toString("utf8"));
    } catch {
      throw new BodyError(400, "Malformed JSON request body.");
    }
    if (!parsed || typeof parsed !== "object") throw new BodyError(400, "Malformed JSON request body.");
    return parsed;
  };

  // Each route: [method, pattern, handler, { localOnly }]. ":name" segments are URL-decoded.
  const routes = [
    ["GET", "/health", () => ({ status: 200, json: { ok: true, backup: backup.status() } })],
    ["GET", "/library", () => {
      const kinds = {};
      for (const kind of LIBRARY_KINDS) kinds[kind] = library.list(kind);
      return { status: 200, json: { ok: true, kinds } };
    }],
    ["GET", "/library-trash", () => ({ status: 200, json: { ok: true, items: library.listTrash() } })],
    ["POST", "/library-trash/:trashId/restore", ({ params }) =>
      ({ status: 200, json: { ok: true, item: library.restore(params.trashId) } }), { localOnly: true }],
    ["GET", "/library/:kind", ({ params }) => ({ status: 200, json: { ok: true, items: library.list(params.kind) } })],
    ["GET", "/library/:kind/:id", ({ params }) =>
      ({ status: 200, json: { ok: true, item: library.get(params.kind, params.id) } })],
    ["POST", "/library/:kind", ({ params, req }) => {
      const { content, fileName } = readBodyContent(jsonBody(req.contentType, req.body));
      return { status: 201, json: { ok: true, item: library.create(params.kind, content, fileName) } };
    }, { localOnly: true }],
    ["PUT", "/library/:kind/:id", ({ params, req }) => {
      const { content, fileName } = readBodyContent(jsonBody(req.contentType, req.body));
      return { status: 200, json: { ok: true, item: library.update(params.kind, params.id, content, fileName) } };
    }, { localOnly: true }],
    ["DELETE", "/library/:kind/:id", ({ params }) =>
      ({ status: 200, json: { ok: true, ...library.remove(params.kind, params.id) } }), { localOnly: true }],

    ["GET", "/backup/status", () => ({ status: 200, json: { ok: true, ...backup.status() } })],
    ["GET", "/backup/sessions", () => ({ status: 200, json: { ok: true, items: backup.list() } })],
    ["GET", "/backup/sessions/:key", ({ params }) => {
      const record = backup.get(params.key);
      if (!record) return { status: 404, json: { ok: false, error: "Backup not found." } };
      return { status: 200, json: { ok: true, record } };
    }],
    ["POST", "/backup/sessions", ({ req }) => {
      const result = backup.save(jsonBody(req.contentType, req.body)?.record);
      return { status: result.status, json: result };
    }],

    // Instructor: gather results from another PC. The body is that PC's mist.db file; its valid
    // records are added to this PC's backup and returned so the app can add them to its own store.
    ["POST", "/backup/import", ({ req }) => {
      const raw = /^application\/octet-stream\b/i.test(req.contentType || "") ? req.body : undefined;
      if (raw && raw.length > IMPORT_BODY_LIMIT) throw new BodyError(413, "Request body is too large.");
      let parsed;
      try {
        parsed = readSessionsFromDbBytes(raw ? Buffer.from(raw) : undefined);
      } catch (err) {
        const status = err?.code === "BACKUP_DISABLED" ? 503 : 422;
        return { status, json: { ok: false, code: err?.code || "IMPORT_FAILED", error: err?.message || "Import failed." } };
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
      return { status: 200, json: { ok: true, found: parsed.found, invalid: parsed.invalid, savedToBackup, records: parsed.records } };
    }, { localOnly: true }],
  ].map(([method, pattern, handler, opts = {}]) => ({
    method,
    parts: pattern.split("/").filter(Boolean),
    handler,
    localOnly: !!opts.localOnly,
  }));

  function matchRoute(method, apiPath) {
    const parts = apiPath.split("/").filter(Boolean);
    for (const route of routes) {
      if (route.method !== method || route.parts.length !== parts.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < parts.length; i += 1) {
        const want = route.parts[i];
        if (want.startsWith(":")) params[want.slice(1)] = parts[i];
        else if (want !== parts[i]) { ok = false; break; }
      }
      if (ok) return { route, params };
    }
    return null;
  }

  /**
   * Answers one /api request.
   * @param {object} req
   * @param {string} req.method
   * @param {string} req.path         path after "/api", still URL-encoded, e.g. "/library/rubrics/x"
   * @param {string} [req.contentType]
   * @param {Uint8Array} [req.body]
   * @param {boolean} [req.isLocal]   false for requests from another computer (dev server on a LAN)
   * @returns {Promise<{status:number, json:object}>}
   */
  async function handleApi(req) {
    const found = matchRoute(String(req.method || "GET").toUpperCase(), String(req.path || "/"));
    if (!found) return { status: 404, json: { ok: false, error: "Unknown API endpoint." } };
    if (found.route.localOnly && req.isLocal === false) {
      return { status: 403, json: { ok: false, error: "Library changes are only allowed on the host computer." } };
    }
    try {
      const params = {};
      for (const [k, v] of Object.entries(found.params)) {
        try {
          params[k] = decodeURIComponent(v);
        } catch {
          return { status: 400, json: { ok: false, error: "Malformed URL." } };
        }
      }
      return await found.route.handler({ params, req });
    } catch (err) {
      if (err instanceof BodyError) return { status: err.status, json: { ok: false, error: err.message } };
      if (err instanceof LibraryError) return { status: err.status, json: { ok: false, code: err.code, error: err.message } };
      logger.error?.(err);
      return { status: 500, json: { ok: false, error: "Internal error." } };
    }
  }

  const staticRoots = STATIC_FOLDERS.map((f) => ({ prefix: `/${f}/`, dir: path.join(rootDir, f) }));

  /**
   * Reads one app file for a URL path ("/", "/js/app.js", ...).
   * @returns {Promise<{status:number, body?:Buffer, type?:string}>}
   */
  async function serveStatic(urlPath) {
    let p;
    try {
      p = decodeURIComponent(String(urlPath || "/"));
    } catch {
      return { status: 400 };
    }
    let file = null;
    if (p === "/" || p === "/index.html") {
      file = path.join(rootDir, "index.html");
    } else {
      const root = staticRoots.find((r) => p.startsWith(r.prefix));
      if (root) {
        const resolved = path.resolve(root.dir, "." + p.slice(root.prefix.length - 1));
        if (resolved.startsWith(root.dir + path.sep)) file = resolved;
      }
    }
    if (!file) return { status: 404 };
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile()) return { status: 404 };
      const body = await fs.promises.readFile(file);
      return { status: 200, body, type: MIME_TYPES[path.extname(file).toLowerCase()] || "application/octet-stream" };
    } catch {
      return { status: 404 };
    }
  }

  return { library, backup, dataDir, rootDir, handleApi, serveStatic, close: () => backup.close() };
}
