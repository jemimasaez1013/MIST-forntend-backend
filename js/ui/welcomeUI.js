/**
 * js/ui/welcomeUI.js
 * Start-up welcome screen (#welcomeScreen): pick or create the trainee, choose an exercise,
 * and see a live preview of its chart on the map behind the card. Opened again from the
 * MIST logo in the top bar. The app supplies data and actions through callbacks.
 */

import { escapeHtml } from "../state.js";

let cb = {};
let users = [];
let exercises = [];
let selectedUser = null; // { name, id }
let selectedExercise = null; // key
let isNewUser = false;
let usersLoaded = false; // the trainee list has arrived (until then the list reads "Loading…")
let previewToken = 0;
let trainee = null; // { name, id } confirmed in step 1
let canClose = false; // only when a trainee is already signed in (the screen was reopened)

// Manage view state
let manageTab = "results"; // 'results' | 'trainees' | 'scenarios'
let confirming = null; // key of the row waiting for delete confirmation
let manageUnlocked = false; // instructor PIN entered; reset when Manage or the welcome screen closes
let pinMode = "enter"; // 'enter' | 'create'
let results = []; // submitted attempts, for the instructor
let openingResult = false; // hiding the welcome screen to show a result keeps Manage unlocked

const userKey = (u) => `${u.name.toLowerCase()}|${(u.id || "").toLowerCase()}`;

const $ = (id) => document.getElementById(id);

function setError(msg) {
  const el = $("welcomeError");
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || "";
}

function fmtDate(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

/** "ID 848814076 · Last session Nov 29" (either part may be missing). */
/** A steady avatar colour (0–4) per trainee, from their name and ID. */
function avatarTone(u) {
  let h = 0;
  for (const ch of `${u.name}|${u.id || ""}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 5;
}

function traineeDetailParts(u) {
  return [u.id ? `ID ${u.id}` : "", u.savedAtMs ? `Last session ${fmtDate(u.savedAtMs)}` : ""].filter(Boolean);
}

/** Switches step 1 between the "Returning trainee" and "New trainee" tabs. */
function setNewUserOpen(open) {
  for (const [tab, panel, on] of [["welcomeTabReturning", "welcomePanelReturning", !open], ["welcomeTabNew", "welcomePanelNew", open]]) {
    const t = $(tab);
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    $(panel).hidden = !on;
  }
  const next = $("welcomeNextBtn");
  if (next) next.innerHTML = open ? "Create and continue &rarr;" : "Next &rarr;";
  setNewUserNote("");
}

function setNewUserNote(msg) {
  const el = $("welcomeNewUserNote");
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || "";
}

/** The active tab's first box. */
function focusUserStep() {
  if (!isNewUser) return $("welcomeNameInput").focus();
  const name = $("welcomeNewNameInput");
  (name.value.trim() ? $("welcomeIdInput") : name).focus();
}

/** Next is only enabled once there is something to confirm: a name, plus an ID for a new trainee. */
function updateNext() {
  const btn = $("welcomeNextBtn");
  if (!btn) return;
  if (isNewUser) {
    btn.disabled = !$("welcomeNewNameInput")?.value.trim() || !$("welcomeIdInput")?.value.trim();
  } else {
    btn.disabled = !$("welcomeNameInput")?.value.trim() && !selectedUser;
  }
}

function renderUsers(filter = "") {
  const list = $("welcomeUserList");
  if (!list) return;
  const clear = $("welcomeSearchClear");
  if (clear) clear.hidden = !$("welcomeNameInput")?.value;
  const q = filter.trim().toLowerCase();
  const heading = $("welcomeUserListHeading");
  if (heading) heading.textContent = q ? "Matching trainees" : "Recent trainees";
  const shown = users.filter((u) => !q || u.name.toLowerCase().includes(q) || (u.id || "").toLowerCase().includes(q));
  if (!usersLoaded) {
    list.innerHTML = '<li class="welcome-list-empty">Loading…</li>';
    return;
  }
  if (shown.length === 0) {
    list.innerHTML = `<li class="welcome-list-empty">${
      users.length === 0 ? "No trainees yet. Open the New trainee tab to add yourself." : "No trainee with that name or ID. New here? Open the New trainee tab."
    }</li>`;
    return;
  }
  list.innerHTML = shown
    .map((u) => {
      const idx = users.indexOf(u);
      const sel = selectedUser && selectedUser.name === u.name && selectedUser.id === u.id;
      return `<li role="option" tabindex="-1" class="welcome-list-item${sel ? " selected" : ""}" aria-selected="${sel}" data-index="${idx}">
        <span class="welcome-avatar tone-${avatarTone(u)}" aria-hidden="true">${escapeHtml(initials(u.name))}</span>
        <span class="welcome-item-text">
          <span class="welcome-item-main" title="${escapeHtml(u.name)}">${escapeHtml(u.name)}</span>
          <span class="welcome-item-sub">${traineeDetailParts(u).map((p) => `<span>${escapeHtml(p)}</span>`).join('<span class="welcome-sep" aria-hidden="true"> · </span>')}</span>
        </span>
        <span class="welcome-check" aria-hidden="true">&#10003;</span>
      </li>`;
    })
    .join("");
}

function selectUser(u) {
  selectedUser = u ? { name: u.name, id: u.id || "" } : null;
  isNewUser = false;
  setNewUserOpen(false);
  // The box is a search box: picking a trainee clears it; the ✓ on their row shows who is chosen
  if (u) $("welcomeNameInput").value = "";
  // The picked row already shows the ID; the line below the list is only for a trainee not in it.
  const line = $("welcomeIdLine");
  if (line) line.textContent = "";
  setError("");
  renderUsers("");
  updateNext();
}

/** Opens the "New trainee" tab; a name typed in the search that matched nobody carries over. */
function startNewUser({ focus = true } = {}) {
  const typed = $("welcomeNameInput").value.trim();
  isNewUser = true;
  selectedUser = null;
  setNewUserOpen(true);
  $("welcomeIdLine").textContent = "";
  const nameBox = $("welcomeNewNameInput");
  if (!nameBox.value.trim() && typed && !/\d/.test(typed) && !users.some((u) => u.name.toLowerCase().includes(typed.toLowerCase()))) nameBox.value = typed;
  setError("");
  updateNext();
  if (focus) focusUserStep();
}

/** Back to the "Returning trainee" tab (picking from the list). */
function cancelNewUser({ focus = true } = {}) {
  isNewUser = false;
  setNewUserOpen(false);
  setError("");
  renderUsers($("welcomeNameInput").value);
  updateNext();
  if (focus) $("welcomeNameInput").focus();
}

// ---------------------------------------------------------------------------
// Exercises (+ live chart preview on the map behind the card)
// ---------------------------------------------------------------------------

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// ---- Exercise card thumbnails: a small drawing of the chart (land, shallow water) and route ----
const thumbCache = new Map(); // key -> { svg, facts } | null

function bboxOfPoints(pts) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of pts) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

function ringsOf(geometry) {
  if (!geometry) return [];
  if (geometry.type === "Polygon") return geometry.coordinates;
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat();
  return [];
}

/** Builds the thumbnail SVG for an exercise preview { chart, start, dest }. */
function thumbSvg(p) {
  const W = 320, H = 180;
  const polys = (p.chart?.features || []).filter((f) => /Polygon/.test(f?.geometry?.type || ""));
  const route = [p.start, p.dest].filter((pt) => pt && Number.isFinite(pt.lon) && Number.isFinite(pt.lat)).map((pt) => [pt.lon, pt.lat]);
  let box = polys.length ? bboxOfPoints(polys.flatMap((f) => ringsOf(f.geometry).flat())) : null;
  const rbox = bboxOfPoints(route);
  if (rbox) box = box ? [Math.min(box[0], rbox[0]), Math.min(box[1], rbox[1]), Math.max(box[2], rbox[2]), Math.max(box[3], rbox[3])] : rbox;
  if (!box) return "";
  // pad, keep a minimum extent, then fit (equirectangular with cos(lat) correction)
  const cos = Math.cos(((box[1] + box[3]) / 2) * (Math.PI / 180)) || 1;
  let spanX = Math.max((box[2] - box[0]) * cos, 0.15), spanY = Math.max(box[3] - box[1], 0.15);
  spanX *= polys.length ? 1.06 : 1.6; spanY *= polys.length ? 1.06 : 1.6;
  if (spanX / spanY > W / H) spanY = spanX * (H / W); else spanX = spanY * (W / H);
  const cx = ((box[0] + box[2]) / 2) * cos, cy = (box[1] + box[3]) / 2;
  const k = W / spanX;
  const X = (lon) => (lon * cos - cx) * k + W / 2;
  const Y = (lat) => H / 2 - (lat - cy) * k;
  const path = (ring) => {
    const step = Math.max(1, Math.floor(ring.length / 300)); // keep thumbnails light
    let d = "";
    for (let i = 0; i < ring.length; i += step) d += `${i ? "L" : "M"}${X(ring[i][0]).toFixed(1)} ${Y(ring[i][1]).toFixed(1)}`;
    return d + "Z";
  };
  const cls = (f) => String(f.properties?.S57_CLASS || f.properties?.type || "").toUpperCase();
  const shallow = polys.filter((f) => cls(f) === "DEPARE" && Number(f.properties?.DRVAL2 ?? f.properties?.DRVAL1 ?? 99) <= 20);
  const land = polys.filter((f) => cls(f) === "LNDARE");
  const shapes = (list, fill, stroke) =>
    list.length ? `<path d="${list.flatMap((f) => ringsOf(f.geometry).map(path)).join("")}" fill="${fill}" fill-rule="evenodd"${stroke ? ` stroke="${stroke}" stroke-width="0.8"` : ""}/>` : "";
  let routeSvg = "";
  if (route.length === 2) {
    const [a, b] = route.map(([lon, lat]) => [X(lon), Y(lat)]);
    routeSvg = `<path d="M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}" stroke="#0c447c" stroke-width="2.2" stroke-dasharray="6 4" fill="none"/>
      <circle cx="${a[0].toFixed(1)}" cy="${a[1].toFixed(1)}" r="5.5" fill="#2f9e5b" stroke="#fff" stroke-width="2"/>
      <circle cx="${b[0].toFixed(1)}" cy="${b[1].toFixed(1)}" r="5.5" fill="#e24b4a" stroke="#fff" stroke-width="2"/>`;
  }
  const grid = polys.length
    ? ""
    : `<g stroke="#ffffff" stroke-opacity="0.45" stroke-width="1">${[1, 2, 3, 4, 5, 6, 7].map((i) => `<line x1="${i * 40}" y1="0" x2="${i * 40}" y2="${H}"/>`).join("")}${[1, 2, 3].map((i) => `<line x1="0" y1="${i * 45}" x2="${W}" y2="${i * 45}"/>`).join("")}</g>`;
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <rect width="${W}" height="${H}" fill="#b5d4f4"/>${grid}${shapes(shallow, "#d6ebfb")}${shapes(land, "#a2c895", "#7fa873")}${routeSvg}</svg>`;
}

const FREE_THUMB = `<svg viewBox="0 0 320 180" aria-hidden="true"><rect width="320" height="180" fill="#e8eef4"/>
  <g stroke="#c9d6e3" stroke-width="1">${[1, 2, 3, 4, 5, 6, 7].map((i) => `<line x1="${i * 40}" y1="0" x2="${i * 40}" y2="180"/>`).join("")}${[1, 2, 3].map((i) => `<line x1="0" y1="${i * 45}" x2="320" y2="${i * 45}"/>`).join("")}</g>
  <path d="M110 120 L150 80 L190 98 L222 60" stroke="#5f7d99" stroke-width="2.5" fill="none" stroke-dasharray="7 5"/>
  <circle cx="110" cy="120" r="5" fill="#5f7d99"/><circle cx="150" cy="80" r="5" fill="#5f7d99"/><circle cx="190" cy="98" r="5" fill="#5f7d99"/><circle cx="222" cy="60" r="5" fill="#5f7d99"/></svg>`;

function exerciseTag(ex) {
  if (ex.key === "free") return "Practice";
  if (ex.key === "practice") return "Built-in";
  if (ex.key === "current") return "Currently loaded";
  return "Library";
}

function exerciseFacts(ex, info) {
  if (ex.key === "free") return ["No scenario", "No timer"];
  if (!info) return [ex.subtitle?.split(" · ").slice(-1)[0] || ""];
  const facts = [];
  if (info.minutes) facts.push(`${info.minutes} min`);
  if (info.draft) facts.push(`${Number(info.draft).toFixed(1)} m draft`);
  facts.push(info.chart?.features?.some((f) => /Polygon/.test(f?.geometry?.type || "")) ? "Chart" : "Base map");
  return facts;
}

function cardHtml(ex) {
  const sel = ex.key === selectedExercise;
  const info = thumbCache.get(ex.key);
  const thumb = ex.key === "free" ? FREE_THUMB : info?.svg || "";
  return `<li role="option" tabindex="-1" class="welcome-list-item exercise-card${sel ? " selected" : ""}" aria-selected="${sel}" data-key="${escapeHtml(ex.key)}">
    <span class="exercise-thumb">${thumb}</span>
    <span class="exercise-body">
      <span class="exercise-tag">${escapeHtml(exerciseTag(ex))}</span>
      <span class="exercise-title welcome-item-main">${escapeHtml(ex.title)}</span>
      <span class="exercise-facts">${exerciseFacts(ex, info)
        .filter(Boolean)
        .map((f) => `<span>${escapeHtml(f)}</span>`)
        .join("")}</span>
    </span>
  </li>`;
}

async function loadThumb(ex) {
  if (ex.key === "free" || thumbCache.has(ex.key) || typeof cb.getExercisePreview !== "function") return;
  thumbCache.set(ex.key, null); // loading
  try {
    const p = await cb.getExercisePreview(ex.key);
    if (!p) return thumbCache.delete(ex.key);
    thumbCache.set(ex.key, { ...p, svg: thumbSvg(p) });
  } catch {
    thumbCache.delete(ex.key);
    return;
  }
  const li = [...($("welcomeExerciseList")?.children || [])].find((el) => el.dataset.key === ex.key);
  if (li) li.outerHTML = cardHtml(ex);
}

function renderExercises() {
  const list = $("welcomeExerciseList");
  if (!list) return;
  list.innerHTML = exercises.map(cardHtml).join("");
  exercises.forEach(loadThumb);
}

async function selectExercise(key, { preview = true } = {}) {
  if (!exercises.some((e) => e.key === key)) return;
  selectedExercise = key;
  renderExercises();
  const ex = exercises.find((e) => e.key === key);
  const cap = $("welcomePreviewTitle");
  if (cap) cap.textContent = ex?.title || "";
  if (!preview || typeof cb.onPreviewExercise !== "function") return;
  const token = ++previewToken;
  $("welcomeScreen")?.classList.add("is-loading");
  try {
    await cb.onPreviewExercise(key);
  } catch (err) {
    if (token === previewToken) setError(err?.message || "Could not load that exercise.");
  } finally {
    if (token === previewToken) $("welcomeScreen")?.classList.remove("is-loading");
  }
}

// ---------------------------------------------------------------------------
// Manage view: remove trainees / delete scenarios, kept apart from the sign-in lists
// ---------------------------------------------------------------------------

function setManageError(msg) {
  const el = $("manageError");
  el.hidden = !msg;
  el.textContent = msg || "";
}

function fmtDateTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return `${fmtDate(ms)} ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

// Status pill text and colour for an attempt in the Results table
const RESULT_STATUS = {
  passed: { cls: "is-pass", text: (r) => `${r.scoreText} · Passed` },
  failed: { cls: "is-fail", text: (r) => `${r.scoreText} · Not yet` },
  running: { cls: "is-running", text: (r) => (r.minutesLeft ? `In progress · ${r.minutesLeft} min` : "In progress") },
  timeup: { cls: "is-timeup", text: () => "Time up · not submitted" },
};

function attemptsOf(u) {
  const k = userKey(u);
  return results.filter((r) => `${String(r.traineeName).toLowerCase()}|${String(r.traineeId).toLowerCase()}` === k).length;
}

function manageRows() {
  if (manageTab === "results") {
    const filter = $("manageStatusFilter")?.value || "all";
    return results
      .filter((r) => filter === "all" || (filter === "submitted" ? r.submitted : r.status === filter))
      .map((r) => ({
        key: `r:${r.slot}`,
        title: r.traineeName || "No trainee",
        search: [r.traineeName, r.traineeId, r.exerciseTitle].join(" "),
        r,
        question: r.submitted
          ? `Let <strong>${escapeHtml(r.traineeName || "this trainee")}</strong> take ${escapeHtml(r.exerciseCode)} again? This result leaves the list; it stays in Backups.`
          : `Restart <strong>${escapeHtml(r.traineeName || "this trainee")}</strong>'s ${escapeHtml(r.exerciseCode)} attempt? Their route so far is cleared; it stays in Backups.`,
      }));
  }
  if (manageTab === "trainees") {
    return users.map((u) => ({
      key: `u:${userKey(u)}`,
      title: u.name,
      search: `${u.name} ${u.id || ""}`,
      user: u,
      action: "Remove",
      question: `Remove <strong>${escapeHtml(u.name)}</strong> from the sign-in list? Their attempts and results are kept.`,
    }));
  }
  return exercises
    .filter((ex) => ex.key !== "free" && ex.key !== "current")
    .map((ex) => ({
      key: ex.key,
      title: ex.title,
      search: `${ex.title} ${ex.subtitle || ""}`,
      ex,
      deletable: Boolean(ex.deletable),
      action: "Delete",
      question: `Delete <strong>${escapeHtml(ex.title)}</strong>? It goes to the JSON Library trash.`,
    }));
}

const MANAGE_HEADS = {
  results: ["Trainee", "Exercise", "Status", ""],
  trainees: ["Trainee", "Last active", "Attempts", ""],
  scenarios: ["Exercise", "Source", "Details", ""],
};
const MANAGE_PLACEHOLDER = {
  results: "Search name, ID or exercise",
  trainees: "Search name or student ID",
  scenarios: "Search exercises",
};

function confirmRowHtml(r, yesLabel, yesClass = "") {
  return `<li class="welcome-list-item manage-row is-confirming" data-key="${escapeHtml(r.key)}"${r.r ? ` data-slot="${escapeHtml(r.r.slot)}"` : ""}>
    <span class="welcome-confirm-text">${r.question}</span>
    <span class="manage-actions">
      <button type="button" class="manage-act is-primary welcome-confirm-yes ${yesClass}">${escapeHtml(yesLabel)}</button>
      <button type="button" class="manage-act welcome-confirm-no">Cancel</button>
    </span>
  </li>`;
}

const cell = (main, sub = "", title = "") =>
  `<span class="manage-cell"${title ? ` title="${escapeHtml(title)}"` : ""}><span class="manage-main">${escapeHtml(main)}</span>${sub ? `<span class="manage-sub">${escapeHtml(sub)}</span>` : ""}</span>`;

function rowHtml(r) {
  if (manageTab === "results") {
    const x = r.r;
    if (confirming === r.key) return confirmRowHtml(r, x.submitted ? "Let them retry" : "Restart", "manage-retry-yes");
    const st = RESULT_STATUS[x.status] || RESULT_STATUS.running;
    const when = x.submittedAtMs ? `submitted ${fmtDateTime(x.submittedAtMs)}` : x.startedAtMs ? `started ${fmtDateTime(x.startedAtMs)}` : "";
    return `<li class="welcome-list-item manage-row" data-key="${escapeHtml(r.key)}" data-slot="${escapeHtml(x.slot)}">
      ${cell(x.traineeName || "No trainee", x.traineeId)}
      ${cell(x.exerciseCode, when, x.exerciseTitle)}
      <span class="manage-cell"><span class="manage-pill ${st.cls}">${escapeHtml(st.text(x))}</span></span>
      <span class="manage-actions">
        ${x.submitted ? `<button type="button" class="manage-act is-primary manage-open" aria-label="${escapeHtml(`Open results for ${r.title}`)}">Open</button>` : ""}
        <button type="button" class="manage-act manage-retry" aria-label="${escapeHtml(`Let ${r.title} retry`)}">Retry</button>
      </span>
    </li>`;
  }
  if (confirming === r.key) return confirmRowHtml(r, r.action, "is-danger");
  if (manageTab === "trainees") {
    const u = r.user;
    const n = attemptsOf(u);
    return `<li class="welcome-list-item manage-row" data-key="${escapeHtml(r.key)}">
      ${cell(u.name, u.id || "No ID")}
      ${cell(u.savedAtMs ? fmtDateTime(u.savedAtMs) : "—")}
      ${cell(n ? `${n} attempt${n === 1 ? "" : "s"}` : "None")}
      <span class="manage-actions"><button type="button" class="manage-act is-danger manage-delete" aria-label="${escapeHtml(`Remove ${u.name}`)}">Remove</button></span>
    </li>`;
  }
  const ex = r.ex;
  const code = String(ex.title).split(":")[0].trim();
  const name = String(ex.title).includes(":") ? String(ex.title).split(":").slice(1).join(":").trim() : "";
  const parts = String(ex.subtitle || "").split(" · ");
  const source = /library/i.test(parts[0] || "") ? "JSON Library" : "Built-in";
  const details = parts.slice(1).join(" · ") || parts[0] || "";
  return `<li class="welcome-list-item manage-row" data-key="${escapeHtml(r.key)}">
    ${cell(code, name, ex.title)}
    ${cell(source)}
    ${cell(details)}
    <span class="manage-actions">${
      r.deletable
        ? `<button type="button" class="manage-act is-danger manage-delete" aria-label="${escapeHtml(`Delete ${ex.title}`)}">Delete</button>`
        : `<span class="manage-locked" title="Built-in exercises can't be deleted">Built-in</span>`
    }</span>
  </li>`;
}

function renderManage() {
  document.querySelectorAll(".manage-tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === manageTab)));
  $("manageResultCount").textContent = String(results.length);
  $("manageTraineeCount").textContent = String(users.length);
  $("manageScenarioCount").textContent = String(exercises.filter((e) => e.key !== "free" && e.key !== "current").length);
  $("manageSearch").placeholder = MANAGE_PLACEHOLDER[manageTab];
  const filter = $("manageStatusFilter");
  if (filter) filter.hidden = manageTab !== "results";
  $("manageNote").textContent =
    manageTab === "results"
      ? "Trainees can't see their scores. Open shows the route, score breakdown and debrief. Retry lets a trainee take the exercise again (the old attempt stays in Backups)."
      : manageTab === "trainees"
        ? "Removing a trainee only hides them from the sign-in list. Their attempts and results are kept, and they come back if they sign in again."
        : "Deleted scenarios go to the JSON Library trash and can be restored from there. Built-in exercises can't be deleted.";
  const q = $("manageSearch").value.trim().toLowerCase();
  const rows = manageRows().filter((r) => !q || r.search.toLowerCase().includes(q));
  const list = $("manageList");
  list.dataset.tab = manageTab;
  const head = `<li class="manage-row manage-head" aria-hidden="true">${MANAGE_HEADS[manageTab].map((h) => `<span>${h}</span>`).join("")}</li>`;
  if (rows.length === 0) {
    const empty = { results: "No attempts yet.", trainees: "No trainees yet.", scenarios: "No scenarios yet." }[manageTab];
    const filtered = q || (manageTab === "results" && filter && filter.value !== "all");
    list.innerHTML = `${head}<li class="welcome-list-empty">${filtered ? "Nothing matches." : empty}</li>`;
    return;
  }
  list.innerHTML = head + rows.map(rowHtml).join("");
}

async function doDelete(key) {
  setManageError("");
  try {
    const row = manageRows().find((r) => r.key === key);
    if (!row) return;
    if (manageTab === "trainees") {
      await cb.onDeleteTrainee(row.user);
      users = users.filter((u) => u !== row.user);
      if (selectedUser && userKey(selectedUser) === userKey(row.user)) {
        selectedUser = null;
        $("welcomeNameInput").value = "";
        $("welcomeIdLine").textContent = "";
      }
    } else {
      await cb.onDeleteExercise(key);
      exercises = (await Promise.resolve(cb.getExercises?.()).catch(() => [])) || [];
      if (key === selectedExercise) selectedExercise = null;
    }
  } catch (err) {
    setManageError(err?.message || "Could not delete that.");
  }
  confirming = null;
  renderManage();
}

// ---- Instructor PIN -------------------------------------------------------

function setPinError(msg) {
  const el = $("managePinError");
  el.hidden = !msg;
  el.textContent = msg || "";
}

async function showPinGate() {
  pinMode = (await Promise.resolve(cb.hasInstructorPin?.()).catch(() => false)) ? "enter" : "create";
  $("managePinTitle").textContent = pinMode === "create" ? "Create an instructor PIN" : "Enter the instructor PIN";
  $("managePinHint").textContent =
    pinMode === "create"
      ? "Choose 4 to 12 digits. You'll need it every time you open Manage. Don't share it with trainees."
      : "Results, retries and trainee records are for instructors only.";
  $("managePinConfirm").hidden = pinMode !== "create";
  $("managePinBtn").textContent = pinMode === "create" ? "Save PIN" : "Unlock";
  $("managePinInput").value = "";
  $("managePinConfirm").value = "";
  setPinError("");
  $("managePinGate").hidden = false;
  $("manageContent").hidden = true;
  $("managePinInput").focus();
}

async function submitPin(e) {
  e.preventDefault();
  const pin = $("managePinInput").value.trim();
  if (!/^\d{4,12}$/.test(pin)) {
    setPinError("The PIN is 4 to 12 digits.");
    return;
  }
  try {
    if (pinMode === "create") {
      if (pin !== $("managePinConfirm").value.trim()) {
        setPinError("The two PINs don't match.");
        return;
      }
      await cb.setInstructorPin(pin);
    } else if (!(await cb.checkInstructorPin(pin))) {
      $("managePinInput").value = "";
      setPinError("That PIN is not correct.");
      return;
    }
  } catch (err) {
    setPinError(err?.message || "Could not check the PIN.");
    return;
  }
  manageUnlocked = true;
  cb.onInstructorAccess?.(true);
  await showManageContent();
}

function lockManage() {
  if (manageUnlocked) cb.onInstructorAccess?.(false);
  manageUnlocked = false;
}

async function showManageContent() {
  results = (await Promise.resolve(cb.getResults?.()).catch(() => [])) || [];
  $("managePinGate").hidden = true;
  $("manageContent").hidden = false;
  renderManage();
  $("manageSearch").focus();
}

async function openManage() {
  confirming = null;
  setManageError("");
  $("manageSearch").value = "";
  syncModeSwitch(true);
  $("welcomeMainView").hidden = true;
  $("welcomeManageView").hidden = false;
  if (manageUnlocked) await showManageContent();
  else await showPinGate();
}

async function openResult(slot) {
  setManageError("");
  openingResult = true;
  try {
    await cb.onOpenResult?.(slot);
  } catch (err) {
    setManageError(err?.message || "Could not open those results.");
  } finally {
    openingResult = false;
  }
}

async function retryResult(slot) {
  setManageError("");
  confirming = null;
  try {
    const done = await cb.onRetryResult?.(slot);
    results = (await Promise.resolve(cb.getResults?.()).catch(() => [])) || [];
    renderManage();
    if (done) $("manageNote").textContent = `${done.traineeName} can now take “${done.exerciseTitle}” again. The old attempt is kept in Backups.`;
  } catch (err) {
    renderManage();
    setManageError(err?.message || "Could not reset that attempt.");
  }
}

/** Back from a trainee's results to the instructor's Results list (Manage stays unlocked). */
export async function showInstructorResults() {
  if (!manageUnlocked) return showWelcome();
  await showWelcome();
  manageTab = "results";
  await openManage();
}

/** The Trainee / Instructor switch on the brand panel shows which side is open. */
function syncModeSwitch(instructor) {
  $("welcomeModeTrainee")?.setAttribute("aria-checked", String(!instructor));
  $("welcomeManageBtn")?.setAttribute("aria-checked", String(Boolean(instructor)));
  placeModeThumb();
}

/** Moves the switch's white thumb under the chosen option (CSS animates the slide). */
function placeModeThumb() {
  const sw = $("welcomeModeSwitch");
  const on = sw?.querySelector('.welcome-mode-opt[aria-checked="true"]');
  if (!sw || !on || !on.offsetWidth) return; // hidden (welcome closed): placed when shown
  sw.style.setProperty("--thumb-x", `${on.offsetLeft}px`);
  sw.style.setProperty("--thumb-w", `${on.offsetWidth}px`);
  // first placement without a slide in from the left
  if (!sw.classList.contains("is-ready")) requestAnimationFrame(() => sw.classList.add("is-ready"));
}

async function closeManage() {
  confirming = null;
  lockManage();
  syncModeSwitch(false);
  $("welcomeManageView").hidden = true;
  $("welcomeMainView").hidden = false;
  renderUsers($("welcomeNameInput").value && selectedUser ? "" : $("welcomeNameInput").value);
  // the selected exercise may have been deleted: fall back to the first one and preview it
  if (!exercises.some((e) => e.key === selectedExercise)) {
    const next = exercises.find((e) => e.key !== "current") || exercises[0];
    if (next) await selectExercise(next.key, { preview: true });
    // a deleted scenario that was loaded leaves a "Currently loaded" entry: list again
    exercises = (await Promise.resolve(cb.getExercises?.()).catch(() => [])) || [];
  }
  renderExercises();
  $("welcomeManageBtn").focus();
}

// ---------------------------------------------------------------------------
// Enter
// ---------------------------------------------------------------------------

/** The chosen trainee's exam in progress / submitted note (step 2 only). */
function showAttemptNote(show) {
  const el = $("welcomeAttempt");
  if (!el) return;
  const text = show ? cb.getCurrent?.()?.attemptText || "" : "";
  el.hidden = !text;
  el.textContent = text;
}

function setStage(stage) {
  $("welcomeMainView").dataset.stage = stage;
  setError("");
  const count = $("welcomeStepCount");
  if (count) count.textContent = stage === "exercise" ? "Step 2 of 2" : "Step 1 of 2";
  document.querySelectorAll(".welcome-progress li").forEach((li) => {
    if (li.dataset.stage === stage) li.setAttribute("aria-current", "step");
    else li.removeAttribute("aria-current");
  });
  showAttemptNote(stage === "exercise");
  if (stage === "exercise") {
    $("welcomeWhoName").textContent = trainee ? `${trainee.name} · ${trainee.id}` : "";
    setTimeout(() => $("welcomeExerciseList").querySelector(".selected")?.focus({ preventScroll: true }) ?? $("welcomeEnterBtn").focus(), 0);
  } else {
    setTimeout(focusUserStep, 0);
  }
}

/** Step 1 -> 2: the picked trainee, or a new trainee's name and ID, then on to the exercise. */
function confirmTrainee() {
  let name = "";
  let id = "";
  if (isNewUser) {
    name = $("welcomeNewNameInput").value.trim().replace(/\s+/g, " ");
    id = $("welcomeIdInput").value.trim();
    if (!name) {
      setError("Enter your full name.");
      return $("welcomeNewNameInput").focus();
    }
    if (!id) {
      setError("Enter your student ID.");
      return $("welcomeIdInput").focus();
    }
    // Already in the list with this name and ID: just sign them in
    const same = users.find((u) => u.name.toLowerCase() === name.toLowerCase() && (u.id || "").toLowerCase() === id.toLowerCase());
    if (same) ({ name, id } = { name: same.name, id: same.id || "" });
  } else {
    const typed = $("welcomeNameInput").value.trim().toLowerCase();
    let u = selectedUser && (!typed || selectedUser.name.toLowerCase() === typed) ? selectedUser : null;
    if (!u && typed) {
      const exact = users.filter((x) => x.name.toLowerCase() === typed || (x.id || "").toLowerCase() === typed);
      const matches = exact.length ? exact : users.filter((x) => x.name.toLowerCase().includes(typed) || (x.id || "").toLowerCase().includes(typed));
      if (matches.length === 1) u = matches[0];
      else if (matches.length > 1) {
        setError("More than one trainee matches. Click your name in the list.");
        return $("welcomeUserList").querySelector(".welcome-list-item")?.focus();
      } else {
        setError("No trainee with that name or ID. If this is your first time, use the New trainee tab.");
        return $("welcomeNameInput").focus();
      }
    }
    if (!u) {
      setError("Click your name in the list.");
      return $("welcomeNameInput").focus();
    }
    name = u.name;
    id = u.id || "";
    if (!id) {
      // an old trainee saved without an ID: add it on the New trainee tab
      startNewUser({ focus: false });
      $("welcomeNewNameInput").value = name;
      setNewUserNote("Your name is saved without a student ID. Add it to continue.");
      updateNext();
      return $("welcomeIdInput").focus();
    }
  }
  trainee = { name, id };
  // A new trainee joins the list straight away, so Back / Change shows them there, already chosen
  let known = users.find((u) => userKey(u) === userKey(trainee));
  if (!known) {
    known = { name, id, savedAtMs: Date.now() };
    users = [known, ...users];
  }
  $("welcomeNewNameInput").value = "";
  $("welcomeIdInput").value = "";
  selectUser(known);
  cb.onTraineeChosen?.(trainee); // the app loads this trainee's own attempt before any preview
  setStage("exercise");
}

async function enter() {
  if (!trainee) return setStage("user");
  if (!selectedExercise) {
    setError("Choose an exercise.");
    return;
  }
  setError("");
  await cb.onEnter?.({ name: trainee.name, id: trainee.id, exerciseKey: selectedExercise });
  hideWelcome();
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

/** Reloads the exercise list (e.g. after creating a scenario) and selects + previews `selectKey`. */
export async function refreshExercises(selectKey = null) {
  thumbCache.delete("current");
  exercises = (await Promise.resolve(cb.getExercises?.()).catch(() => [])) || [];
  const key = exercises.some((e) => e.key === selectKey) ? selectKey : selectedExercise;
  if (key) await selectExercise(key, { preview: true });
  else renderExercises();
}

export function isWelcomeOpen() {
  return Boolean($("welcomeScreen") && !$("welcomeScreen").hidden);
}

export function hideWelcome() {
  const el = $("welcomeScreen");
  if (!el || el.hidden) return;
  if (!openingResult) lockManage(); // leaving the welcome screen ends instructor access
  el.hidden = true;
  delete el.dataset.ready;
  document.body.classList.remove("welcome-open");
  cb.onClose?.();
}

export async function showWelcome() {
  const el = $("welcomeScreen");
  if (!el) return;
  // Already open and set up (e.g. a second call during start-up): keep the user's progress
  if (!el.hidden && el.dataset.ready) return;
  el.dataset.ready = "1";
  setError("");
  confirming = null;
  trainee = null;
  setStage("user");
  if ($("welcomeManageView")) $("welcomeManageView").hidden = true;
  syncModeSwitch(false);
  if ($("welcomeCreateView")?.hidden !== false) $("welcomeMainView").hidden = false;
  document.body.classList.add("welcome-open");
  el.hidden = false;
  cb.onOpen?.();
  requestAnimationFrame(placeModeThumb);

  const current = cb.getCurrent?.() || {};
  // Closing goes back to the chart, which only makes sense once someone is signed in.
  canClose = Boolean(current.trainee?.name);
  $("welcomeCloseBtn").hidden = !canClose;
  usersLoaded = false;
  [users, exercises] = await Promise.all([
    Promise.resolve(cb.getKnownTrainees?.()).catch(() => []),
    Promise.resolve(cb.getExercises?.()).catch(() => []),
  ]);
  users = users || [];
  exercises = exercises || [];
  usersLoaded = true;

  // The exam-in-progress note belongs to a trainee: it is shown in step 2, once they are chosen
  showAttemptNote(false);

  // Each opening starts on "Returning trainee" with an empty new-trainee form
  $("welcomeNewNameInput").value = "";
  $("welcomeIdInput").value = "";
  isNewUser = false;
  setNewUserOpen(false);

  const t = current.trainee;
  const known = t?.name && users.find((u) => u.name === t.name && (u.id || "") === (t.id || ""));
  if (known) selectUser(known);
  else if (t?.name) {
    selectedUser = { name: t.name, id: t.id || "" };
    $("welcomeNameInput").value = "";
    $("welcomeIdLine").textContent = `Chosen: ${t.name}${t.id ? ` · ${t.id}` : ""}`;
    renderUsers("");
  } else {
    selectedUser = null;
    $("welcomeNameInput").value = "";
    $("welcomeIdLine").textContent = "";
    renderUsers("");
  }

  // The exercise already loaded in the app is pre-selected (no reload); otherwise the first one
  const currentKey = current.scenarioId
    ? exercises.find((e) => e.scenarioId === current.scenarioId)?.key
    : exercises.find((e) => e.key === "free")?.key;
  const startKey = currentKey || exercises[0]?.key;
  // Nobody registered yet: there is nothing to pick, so go straight to the new-trainee form
  if (users.length === 0 && !t?.name) startNewUser({ focus: false });
  updateNext();
  if (startKey) await selectExercise(startKey, { preview: startKey !== currentKey });
  setTimeout(focusUserStep, 50);
}

/**
 * @param {object} callbacks
 *   getKnownTrainees() -> [{ name, id, savedAtMs }]
 *   getExercises() -> [{ key, title, subtitle }]
 *   getCurrent() -> { trainee: { name, id }, exerciseKey, attemptText }
 *   onPreviewExercise(key) -> Promise   load the exercise so the map behind shows it
 *   onEnter({ name, id, exerciseKey }) -> Promise
 *   onDeleteTrainee({ name, id }) -> Promise      remove from the list (attempts are kept)
 *   onDeleteExercise(key) -> Promise              exercises with `deletable: true` only
 *   getExercisePreview(key) -> { chart, start, dest, minutes, draft } | null   for card thumbnails
 *   onTraineeChosen({ name, id })               trainee confirmed in step 1 (load their attempt)
 *   hasInstructorPin() -> boolean, setInstructorPin(pin) -> Promise, checkInstructorPin(pin) -> Promise<boolean>
 *   onInstructorAccess(on)                      Manage unlocked (true) or locked again (false)
 *   getResults() -> [{ slot, traineeName, traineeId, exerciseTitle, submittedAtMs, scoreText, passed }]
 *   onOpenResult(slot) -> Promise                show that attempt's results (instructor only)
 *   onRetryResult(slot) -> { traineeName, exerciseTitle }   clear that attempt so the trainee can start again
 *   onOpen(), onClose()
 */
export function wireWelcome(callbacks = {}) {
  cb = callbacks;
  if (typeof document === "undefined" || !$("welcomeScreen")) return;

  const nameInput = $("welcomeNameInput");
  nameInput.addEventListener("input", () => {
    setError("");
    // typing a search keeps the chosen trainee only while the box is empty again
    if (selectedUser && nameInput.value.trim() && selectedUser.name !== nameInput.value) {
      selectedUser = null;
      $("welcomeIdLine").textContent = "";
    }
    renderUsers(nameInput.value);
    updateNext();
  });
  $("welcomeSearchClear").addEventListener("click", () => {
    nameInput.value = "";
    nameInput.dispatchEvent(new Event("input"));
    nameInput.focus();
  });
  nameInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && nameInput.value) {
      // Esc first clears the search; a second Esc closes the screen as before
      e.preventDefault();
      e.stopPropagation();
      $("welcomeSearchClear").click();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      $("welcomeUserList").querySelector(".welcome-list-item")?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      confirmTrainee();
    }
  });
  for (const id of ["welcomeNewNameInput", "welcomeIdInput"]) {
    $(id).addEventListener("input", () => {
      setError("");
      setNewUserNote("");
      updateNext();
    });
  }
  $("welcomeNewNameInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if ($("welcomeNewNameInput").value.trim()) $("welcomeIdInput").focus();
    }
  });
  $("welcomeIdInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      confirmTrainee();
    }
  });

  const listKeys = (list, onPick) => {
    list.addEventListener("click", (e) => {
      const li = e.target.closest(".welcome-list-item");
      if (li) onPick(li);
    });
    list.addEventListener("keydown", (e) => {
      const items = [...list.querySelectorAll(".welcome-list-item")];
      const i = items.indexOf(document.activeElement);
      // Lists laid out as tiles move by a whole row on Up/Down and by one tile on Left/Right
      const cols = getComputedStyle(list).display === "grid" ? getComputedStyle(list).gridTemplateColumns.split(" ").length : 1;
      const step = { ArrowDown: cols, ArrowUp: -cols, ArrowRight: cols > 1 ? 1 : 0, ArrowLeft: cols > 1 ? -1 : 0 }[e.key];
      if (step) {
        e.preventDefault();
        items[Math.min(items.length - 1, Math.max(0, i + step))]?.focus();
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (document.activeElement?.classList.contains("welcome-list-item")) onPick(document.activeElement);
      }
    });
  };
  listKeys($("welcomeUserList"), (li) => {
    const u = users[Number(li.dataset.index)];
    if (!u) return;
    selectUser(u);
    confirmTrainee(); // picking a known trainee goes straight to the exercise step
  });
  listKeys($("welcomeExerciseList"), (li) => selectExercise(li.dataset.key));
  $("welcomeNextBtn").addEventListener("click", confirmTrainee);
  $("welcomeBackBtn").addEventListener("click", () => setStage("user"));
  $("welcomeChangeUserBtn").addEventListener("click", () => setStage("user"));

  // Manage view
  // the thumb follows layout changes (window resize, narrow/wide layout, fonts loading)
  window.addEventListener("resize", placeModeThumb);
  document.fonts?.ready?.then(placeModeThumb);
  // Trainee / Instructor switch: Instructor opens Manage (PIN), Trainee locks it and goes back
  $("welcomeManageBtn").addEventListener("click", () => {
    if ($("welcomeManageView").hidden) openManage();
  });
  $("welcomeModeTrainee")?.addEventListener("click", () => {
    if (!$("welcomeManageView").hidden) closeManage();
  });
  $("welcomeBrandFoot")?.addEventListener("keydown", (e) => {
    // arrow keys move between the two options, as in any switch
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const toInstructor = e.key === "ArrowRight";
    (toInstructor ? $("welcomeManageBtn") : $("welcomeModeTrainee")).focus();
    if (toInstructor && $("welcomeManageView").hidden) openManage();
    if (!toInstructor && !$("welcomeManageView").hidden) closeManage();
  });
  $("manageBackBtn").addEventListener("click", closeManage);
  $("manageSearch").addEventListener("input", () => {
    confirming = null;
    renderManage();
  });
  document.querySelectorAll(".manage-tab").forEach((t) =>
    t.addEventListener("click", () => {
      manageTab = t.dataset.tab;
      confirming = null;
      setManageError("");
      renderManage();
    })
  );
  $("managePinGate").addEventListener("submit", submitPin);
  $("manageStatusFilter")?.addEventListener("change", () => {
    confirming = null;
    renderManage();
  });
  $("manageList").addEventListener("click", (e) => {
    const li = e.target.closest(".welcome-list-item");
    if (!li) return;
    if (e.target.closest(".manage-open")) {
      openResult(li.dataset.slot);
    } else if (e.target.closest(".manage-retry")) {
      confirming = li.dataset.key;
      renderManage();
      $("manageList").querySelector(".welcome-confirm-no")?.focus();
    } else if (e.target.closest(".manage-retry-yes")) {
      retryResult(li.dataset.slot);
    } else if (e.target.closest(".manage-delete")) {
      confirming = li.dataset.key;
      renderManage();
      $("manageList").querySelector(".welcome-confirm-no")?.focus();
    } else if (e.target.closest(".welcome-confirm-no")) {
      confirming = null;
      renderManage();
    } else if (e.target.closest(".welcome-confirm-yes")) {
      doDelete(li.dataset.key);
    }
  });

  $("welcomeTabReturning").addEventListener("click", () => isNewUser && cancelNewUser());
  $("welcomeTabNew").addEventListener("click", () => !isNewUser && startNewUser());
  // Left/Right moves between the two tabs
  $("welcomeTabReturning").parentElement.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    if (isNewUser) cancelNewUser({ focus: false });
    else startNewUser({ focus: false });
    $(isNewUser ? "welcomeTabNew" : "welcomeTabReturning").focus();
  });
  $("welcomeEnterBtn").addEventListener("click", enter);
  $("welcomeCloseBtn").addEventListener("click", () => canClose && hideWelcome());
  $("welcomeScreen").addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (!$("welcomeManageView").hidden) {
        if (confirming) {
          confirming = null;
          renderManage();
        } else closeManage();
        return;
      }
      if (canClose) hideWelcome();
    }
  });
}
