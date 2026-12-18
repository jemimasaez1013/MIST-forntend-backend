/**
 * js/ui/libraryUI.js
 * "Library and backups" modal (#libraryModal).
 *   Scenarios / Rubrics / Charts: list, upload, load into MIST, replace (update), download,
 *   save the current one, delete (to trash).
 *   Trash: restore deleted items.
 *   Backups: storage status, JSON export/import of all sessions, server SQLite backups.
 * Applying items to the app goes through callbacks supplied by js/app.js.
 */

import { escapeHtml } from "../state.js";
import { downloadTextFileUI } from "./assessmentUI.js";
import { LIBRARY_KIND_LABELS, LIBRARY_MAX_BYTES } from "../libraryValidation.js";

const TABS = ["scenarios", "rubrics", "charts", "trash", "backups"];

// Attempt status as instructors read it in Backups
const STATUS_LABEL = {
  idle: "Not started",
  in_progress: "In progress",
  submitted: "Submitted",
  expired_submitted: "Submitted (time up)",
};

let activeTab = "scenarios";
let callbacks = {};
let uploadMode = { kind: null, replaceId: null };

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------

async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("The MIST server is not reachable. Start it with npm start (or open the desktop app).");
  }
  let json = {};
  try {
    json = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok || json.ok === false) {
    throw new Error(json.error || json.reason || `Request failed (HTTP ${res.status}).`);
  }
  return json;
}

export const libraryApi = {
  list: (kind) => api(`/library/${kind}`).then((j) => j.items),
  get: (kind, id) => api(`/library/${kind}/${encodeURIComponent(id)}`).then((j) => j.item),
  create: (kind, content, fileName) => api(`/library/${kind}`, { method: "POST", body: { content, fileName } }).then((j) => j.item),
  update: (kind, id, content, fileName) =>
    api(`/library/${kind}/${encodeURIComponent(id)}`, { method: "PUT", body: { content, fileName } }).then((j) => j.item),
  remove: (kind, id) => api(`/library/${kind}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  trash: () => api("/library-trash").then((j) => j.items),
  restore: (trashId) => api(`/library-trash/${encodeURIComponent(trashId)}/restore`, { method: "POST" }).then((j) => j.item),
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmtDate(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

function fmtSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fileSafe(name) {
  return String(name || "item").replace(/[^a-z0-9._-]+/gi, "_").slice(0, 80);
}

function setStatus(message, type = "") {
  const el = document.getElementById("libraryStatus");
  if (!el) return;
  el.className = `upload-feedback ${type}`;
  el.textContent = message || "";
}

function toast(msg, type = "info", ms = 3200) {
  if (typeof callbacks.toast === "function") callbacks.toast(msg, type, ms);
}

function readFileAsJson(file) {
  return new Promise((resolve, reject) => {
    if (file.size > LIBRARY_MAX_BYTES) {
      reject(new Error(`"${file.name}" is larger than the ${Math.round(LIBRARY_MAX_BYTES / 1024 / 1024)} MB limit.`));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        resolve(JSON.parse(reader.result));
      } catch (err) {
        reject(new Error(`"${file.name}" is not valid JSON: ${err.message}`));
      }
    };
    reader.onerror = () => reject(new Error(`Could not read "${file.name}".`));
    reader.readAsText(file);
  });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderToolbar() {
  const bar = document.getElementById("libraryToolbar");
  if (!bar) return;
  if (!LIBRARY_KIND_LABELS[activeTab]) {
    bar.innerHTML = "";
    return;
  }
  const label = LIBRARY_KIND_LABELS[activeTab];
  const uploadLabel = activeTab === "charts" ? "Upload chart (ENC .000 / .zip or .geojson)" : `Upload ${label.toLowerCase()} file`;
  const uploadTitle = activeTab === "charts"
    ? "A GeoJSON chart, or an official S-57 ENC: the .000 cell or the .zip as downloaded (e.g. free NOAA ENCs from charts.noaa.gov)"
    : "";
  bar.innerHTML = `
    <button type="button" class="btn btn-primary btn-sm" data-lib-action="upload" title="${escapeHtml(uploadTitle)}">${escapeHtml(uploadLabel)}</button>
    <button type="button" class="btn btn-sm" data-lib-action="save-current">Save current ${escapeHtml(label.toLowerCase())} to library</button>
    <button type="button" class="btn btn-sm" data-lib-action="refresh">Refresh</button>
  `;
}

function rowHtml(item, { trash = false } = {}) {
  const badge = item.valid
    ? `<span class="inspector-obj-badge">${escapeHtml(LIBRARY_KIND_LABELS[item.kind] || item.kind)}</span>`
    : `<span class="inspector-obj-badge danger">INVALID</span>`;
  const meta = trash
    ? `Deleted ${escapeHtml(fmtDate(item.deletedAtMs))} · ${escapeHtml(fmtSize(item.sizeBytes))}`
    : `Updated ${escapeHtml(fmtDate(item.updatedAtMs))} · ${escapeHtml(fmtSize(item.sizeBytes))}`;
  const actions = trash
    ? `<button type="button" class="btn btn-sm" data-lib-action="restore" data-trash-id="${escapeHtml(item.trashId)}">Restore</button>`
    : `${item.valid ? `<button type="button" class="btn btn-primary btn-sm" data-lib-action="load" data-id="${escapeHtml(item.id)}">Load</button>` : ""}
       <details class="library-more">
         <summary class="btn btn-sm" title="More: replace, download or delete" aria-label="More actions">⋯</summary>
         <div class="library-more-menu" role="menu">
           <button type="button" role="menuitem" data-lib-action="replace" data-id="${escapeHtml(item.id)}" title="Replace it with a new file. The old version is kept.">Replace with a new file…</button>
           <button type="button" role="menuitem" data-lib-action="download" data-id="${escapeHtml(item.id)}">Download</button>
           <button type="button" role="menuitem" class="is-danger" data-lib-action="delete" data-id="${escapeHtml(item.id)}">Delete</button>
         </div>
       </details>`;
  return `
    <div class="inspector-obj-row library-row">
      <div style="min-width:0; flex:1;">
        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
          ${badge}
          <strong style="font-size:13px; color:var(--text-primary);">${escapeHtml(item.title)}</strong>
        </div>
        <div style="font-size:12px; color:var(--text-secondary); margin-top:3px;">${escapeHtml(item.valid ? item.summary : item.error)}</div>
        <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${meta}</div>
      </div>
      <div class="library-row-actions">${actions}</div>
    </div>`;
}

async function renderList() {
  const list = document.getElementById("libraryList");
  if (!list) return;
  list.innerHTML = `<div class="library-empty">Loading…</div>`;
  try {
    const items = activeTab === "trash" ? await libraryApi.trash() : await libraryApi.list(activeTab);
    list.innerHTML = items.length
      ? items.map((it) => rowHtml(it, { trash: activeTab === "trash" })).join("")
      : `<div class="library-empty">${
          activeTab === "trash" ? "Trash is empty." : `No ${escapeHtml(activeTab)} yet. Upload a file to add one.`
        }</div>`;
  } catch (err) {
    list.innerHTML = `<div class="library-empty" style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
  }
}

async function renderBackups() {
  const list = document.getElementById("libraryList");
  if (!list) return;
  const local = typeof callbacks.getLocalStorageSummary === "function" ? callbacks.getLocalStorageSummary() : null;
  const bridge = typeof callbacks.getBackupStatus === "function" ? callbacks.getBackupStatus() : null;
  let server = null;
  let serverItems = [];
  let serverError = "";
  try {
    server = await api("/backup/status");
    serverItems = (await api("/backup/sessions")).items || [];
  } catch (err) {
    serverError = err.message;
  }

  const rows = serverItems
    .slice(0, 50)
    .map(
      (it) => `
      <tr>
        <td class="font-mono">${escapeHtml(it.scenarioId)}</td>
        <td>${escapeHtml(it.traineeName || "—")}${it.studentId ? ` <span class="font-mono" style="color:var(--text-muted);">(${escapeHtml(it.studentId)})</span>` : ""}</td>
        <td>${escapeHtml(STATUS_LABEL[it.status] || it.status)}</td>
        <td class="font-mono">${escapeHtml(fmtDate(it.savedAtMs))}</td>
        <td><button type="button" class="btn btn-sm" data-lib-action="download-backup" data-key="${escapeHtml(it.key)}">Download</button></td>
      </tr>`
    )
    .join("");

  list.innerHTML = `
    <div class="library-backup-card">
      <div class="scenario-section-title">Attempts saved on this PC</div>
      <div style="font-size:11px; color:var(--text-secondary);">
        ${local ? `${escapeHtml(String(local.records))} saved attempt(s)${local.mode === "IndexedDB" ? "" : ` · <strong>${escapeHtml(local.mode)}</strong>`}${
          local.note ? ` · ${escapeHtml(local.note)}` : ""
        }` : "Unavailable"}
      </div>
      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; align-items:center;">
        <button type="button" class="btn btn-primary btn-sm" data-lib-action="export-sessions">Save all attempts to a file</button>
        <button type="button" class="btn btn-sm" data-lib-action="import-sessions">Load attempts from a file</button>
        <label style="font-size:10.5px; color:var(--text-secondary); display:flex; gap:4px; align-items:center;">
          <input type="checkbox" id="libraryImportOverwrite" /> also replace unfinished attempts on this PC
        </label>
      </div>
    </div>
    <div class="library-backup-card">
      <div class="scenario-section-title">Backup copy (data/mist.db)</div>
      <div style="font-size:11px; color:var(--text-secondary);">
        ${
          serverError
            ? `<span style="color:var(--danger);">${escapeHtml(serverError)}</span>`
            : server?.enabled
              ? `${escapeHtml(String(server.sessions))} attempt(s), ${escapeHtml(String(server.historyEntries))} earlier version(s) kept`
              : `<span style="color:var(--warning);">Backup is off: ${escapeHtml(server?.reason || "unknown reason")}</span>`
        }
        ${
          bridge
            ? ` · last backup: ${escapeHtml(fmtDate(bridge.lastSavedAtMs))}${bridge.pendingCount ? ` · ${escapeHtml(String(bridge.pendingCount))} waiting` : ""}${
                bridge.lastError ? ` · <span style="color:var(--warning);">${escapeHtml(bridge.lastError)}</span>` : ""
              }`
            : ""
        }
      </div>
      ${
        rows
          ? `<div style="overflow:auto; max-height:220px; margin-top:8px;">
              <table class="library-table">
                <thead><tr><th>Exercise</th><th>Trainee</th><th>Status</th><th>Saved</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>`
          : serverError ? "" : `<div class="library-empty">No backups yet. They appear after a trainee starts an exercise.</div>`
      }
    </div>`;
}

function render() {
  document.querySelectorAll("#libraryTabControl button").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === activeTab);
  });
  renderToolbar();
  setStatus("");
  if (activeTab === "backups") renderBackups();
  else renderList();
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function pickFile(kind, replaceId = null) {
  uploadMode = { kind, replaceId };
  const input = document.getElementById("libraryFileInput");
  if (!input) return;
  // Charts also take an official S-57 ENC: the .000 cell or the .zip as downloaded (e.g. from NOAA)
  input.accept = kind === "charts" ? ".json,.geojson,.000,.zip" : ".json";
  input.click();
}

const ENC_MAX_BYTES = 60 * 1024 * 1024;

/** Converts an ENC upload (.000 / .zip) to MIST charts and adds each one to the library. */
async function importEncCharts(file, replaceId) {
  if (file.size > ENC_MAX_BYTES) throw new Error(`"${file.name}" is larger than ${ENC_MAX_BYTES / 1024 / 1024} MB.`);
  setStatus(`Reading the ENC chart "${file.name}"…`, "info");
  const { encFileToMistCharts } = await import("../enc/s57Reader.js");
  const results = await encFileToMistCharts(await file.arrayBuffer(), file.name);
  if (replaceId && results.length !== 1) throw new Error(`"${file.name}" holds ${results.length} chart cells; replace needs exactly one.`);
  const added = [];
  for (const { chart, summary } of results) {
    const size = new Blob([JSON.stringify(chart)]).size;
    if (size > LIBRARY_MAX_BYTES) {
      throw new Error(`${chart.name} is ${(size / 1024 / 1024).toFixed(1)} MB after conversion, over the ${LIBRARY_MAX_BYTES / 1024 / 1024} MB limit. Use a larger-scale (smaller area) cell.`);
    }
    const label = `${chart.name}.geojson`;
    const item = replaceId
      ? await libraryApi.update("charts", replaceId, chart, label)
      : await libraryApi.create("charts", chart, label);
    const n = (k) => summary[k] || 0;
    added.push(
      `"${item.title}": ${n("DEPARE")} depth areas, ${n("DEPCNT")} contours, ${n("SOUNDG")} soundings, ` +
      `${n("UWTROC") + n("WRECKS") + n("OBSTRN")} dangers, ${n("TSSLPT")} traffic lanes`
    );
  }
  setStatus(`Added ${added.join("; ")}. Base edition only (NOAA updates not applied). For training, not navigation.`, "success");
  toast(results.length === 1 ? `Added ENC chart "${results[0].chart.name}" to the library.` : `Added ${results.length} ENC charts to the library.`, "success");
}

async function handleFileChosen(file) {
  const { kind, replaceId } = uploadMode;
  uploadMode = { kind: null, replaceId: null };
  if (!file) return;
  try {
    if (kind === "charts" && /\.(000|zip)$/i.test(file.name)) {
      if (replaceId && !window.confirm(`Replace "${replaceId}" with the chart in "${file.name}"? The previous version is kept in data/library/.versions.`)) return;
      await importEncCharts(file, replaceId);
      await renderList();
      return;
    }
    const content = await readFileAsJson(file);
    if (kind === "__sessions__") {
      const overwrite = Boolean(document.getElementById("libraryImportOverwrite")?.checked);
      const res = callbacks.importSessionBackup?.(content, { overwriteInProgress: overwrite });
      if (res) {
        setStatus(
          `Loaded ${res.imported} attempt(s)${res.skipped.length ? `. ${res.skipped.length} skipped (already here, newer here, or not a valid MIST attempt)` : ""}.`,
          res.imported ? "success" : "error"
        );
      }
      renderBackups();
      return;
    }
    if (replaceId) {
      if (!window.confirm(`Replace "${replaceId}" with "${file.name}"? The previous version is kept in data/library/.versions.`)) return;
      const item = await libraryApi.update(kind, replaceId, content, file.name);
      toast(`Updated "${item.title}" in the library.`, "success");
    } else {
      const item = await libraryApi.create(kind, content, file.name);
      toast(`Added "${item.title}" to the library.`, "success");
    }
    await renderList();
  } catch (err) {
    setStatus(err.message, "error");
  }
}

async function handleAction(btn) {
  const action = btn.dataset.libAction;
  const id = btn.dataset.id;
  const kind = activeTab;
  try {
    switch (action) {
      case "upload":
        pickFile(kind);
        break;
      case "replace":
        pickFile(kind, id);
        break;
      case "refresh":
        await renderList();
        break;
      case "save-current": {
        const current = callbacks.getCurrent?.(kind);
        if (!current || !current.content) {
          setStatus(current?.reason || `There is no current ${LIBRARY_KIND_LABELS[kind].toLowerCase()} to save.`, "error");
          return;
        }
        const item = await libraryApi.create(kind, current.content, current.fileName || "");
        toast(`Saved "${item.title}" to the library.`, "success");
        await renderList();
        break;
      }
      case "load": {
        const item = await libraryApi.get(kind, id);
        const ok = callbacks.onLoad?.(kind, item.content, item.title);
        if (ok !== false) closeLibraryModal();
        break;
      }
      case "download": {
        const item = await libraryApi.get(kind, id);
        downloadTextFileUI(
          JSON.stringify(item.content, null, 2),
          "application/json",
          `${fileSafe(item.id)}.${kind === "charts" ? "geojson" : "json"}`
        );
        break;
      }
      case "delete": {
        if (!window.confirm("Move this to the Trash? You can restore it from the Trash tab.")) return;
        const res = await libraryApi.remove(kind, id);
        toast(`Moved "${res.title}" to trash.`, "info");
        await renderList();
        break;
      }
      case "restore": {
        const item = await libraryApi.restore(btn.dataset.trashId);
        toast(`Restored "${item.title}" to ${LIBRARY_KIND_LABELS[item.kind] || item.kind}s.`, "success");
        await renderList();
        break;
      }
      case "export-sessions": {
        const doc = callbacks.buildSessionBackup?.();
        if (!doc) return;
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        downloadTextFileUI(JSON.stringify(doc, null, 2), "application/json", `mist-sessions-backup-${stamp}.json`);
        setStatus(`Saved ${doc.records.length} attempt(s) to a file.`, "success");
        break;
      }
      case "import-sessions":
        pickFile("__sessions__");
        break;
      case "download-backup": {
        const json = await api(`/backup/sessions/${encodeURIComponent(btn.dataset.key)}`);
        downloadTextFileUI(
          JSON.stringify({ format: "mist-session-backup", formatVersion: 1, records: [json.record] }, null, 2),
          "application/json",
          `mist-backup-${fileSafe(btn.dataset.key)}.json`
        );
        break;
      }
      default:
        break;
    }
  } catch (err) {
    setStatus(err.message, "error");
  }
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

/**
 * Instructors only: refused unless callbacks.canOpen() says the instructor password was entered (rubrics are
 * answer keys and Backups holds every trainee's attempts). `aboveWelcome` stacks it over the welcome
 * screen, where Manage opens it.
 */
export function openLibraryModal(tab = null, { aboveWelcome = false } = {}) {
  const modal = document.getElementById("libraryModal");
  if (!modal) return false;
  if (typeof callbacks.canOpen === "function" && !callbacks.canOpen()) return false;
  if (tab && TABS.includes(tab)) activeTab = tab;
  modal.classList.toggle("above-welcome", Boolean(aboveWelcome));
  modal.classList.add("active");
  render();
  return true;
}

export function closeLibraryModal() {
  const modal = document.getElementById("libraryModal");
  if (!modal?.classList.contains("active")) return;
  modal.classList.remove("active", "above-welcome");
  callbacks.onClose?.();
}

export function isLibraryOpen() {
  return Boolean(document.getElementById("libraryModal")?.classList.contains("active"));
}

/**
 * @param {object} cbs
 *   canOpen() -> boolean                      instructor password entered (the library is instructor-only)
 *   onClose()                                 the modal was closed
 *   onLoad(kind, content, title) -> boolean   apply an item to the app
 *   getCurrent(kind) -> { content, fileName } | { reason }
 *   buildSessionBackup() -> backup document
 *   importSessionBackup(doc, opts) -> { imported, skipped }
 *   getLocalStorageSummary() -> { mode, records, note }
 *   getBackupStatus() -> bridge status
 *   toast(msg, type, ms)
 */
export function wireLibraryEvents(cbs = {}) {
  callbacks = cbs;
  const modal = document.getElementById("libraryModal");
  if (!modal) return;
  document.getElementById("libraryCloseBtn")?.addEventListener("click", closeLibraryModal);
  document.getElementById("libraryDoneBtn")?.addEventListener("click", closeLibraryModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeLibraryModal();
  });
  document.querySelectorAll("#libraryTabControl button").forEach((b) => {
    b.addEventListener("click", () => {
      activeTab = b.dataset.tab;
      render();
    });
  });
  modal.addEventListener("click", (e) => {
    // one ⋯ menu open at a time; a click anywhere else closes it
    modal.querySelectorAll("details.library-more[open]").forEach((d) => {
      if (!d.contains(e.target) || e.target.closest("[data-lib-action]")) d.open = false;
    });
    const btn = e.target.closest("[data-lib-action]");
    if (btn && modal.contains(btn)) handleAction(btn);
  });
  const input = document.getElementById("libraryFileInput");
  input?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    handleFileChosen(file);
  });
}
