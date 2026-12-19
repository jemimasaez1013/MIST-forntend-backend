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
let selectedExercise = null; // key
let loadedExercise = null; // key of the exercise already loaded in the app when the welcome opened
let isNewUser = false; // step 1 shows "New trainee" (register: name + ID) instead of "Choose user"
let usersLoaded = false; // the trainee list has arrived (until then the list reads "Loading…")
let previewToken = 0;
let trainee = null; // { name, id } confirmed in step 1

// Manage view state
let manageTab = "results"; // 'results' | 'trainees' | 'scenarios'
let confirming = null; // key of the row waiting for delete confirmation
const picked = new Set(); // ticked row keys on the current Manage tab
let bulkConfirming = false; // the "do this for N rows?" question is showing
let bulkBusy = false;
let manageUnlocked = false; // instructor password entered; reset when Manage or the welcome screen closes
let creatingFromManage = false; // Create scenario was opened from Manage: closing it goes back there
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

/** Student IDs compare without case or spaces: "mar-2026 0142" finds "MAR-2026-0142". */
const normId = (s) => String(s || "").replace(/\s+/g, "").toLowerCase();

/** The trainee saved on this PC with that Student ID (the most recent one if there are several). */
function findById(id) {
  const k = normId(id);
  if (!k) return null;
  return users.filter((u) => normId(u.id) === k).sort((a, b) => (b.savedAtMs || 0) - (a.savedAtMs || 0))[0] || null;
}

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Each trainee keeps the same avatar colour, so faces are quick to find. */
function avatarTone(u) {
  let h = 0;
  for (const ch of `${u.name}|${u.id || ""}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 5;
}

/**
 * "Recent trainees" under the Student ID box: newest first. Typing narrows it to matching names or
 * IDs; once the box holds a known ID the whole list shows again, with that trainee ticked.
 */
function renderUsers() {
  const list = $("welcomeUserList");
  const heading = $("welcomeUserListHeading");
  if (!list || !heading) return;
  const typed = $("welcomeIdInput").value.trim();
  const chosen = findById(typed);
  const q = chosen ? "" : typed.toLowerCase();
  const empty = !usersLoaded || users.length === 0;
  list.hidden = heading.hidden = empty;
  if (empty) {
    list.innerHTML = "";
    return;
  }
  heading.textContent = q ? "Matching trainees" : "Recent trainees";
  const shown = users
    .filter((u) => !q || u.name.toLowerCase().includes(q) || (u.id || "").toLowerCase().includes(q))
    .sort((a, b) => (b.savedAtMs || 0) - (a.savedAtMs || 0));
  if (shown.length === 0) {
    list.innerHTML = '<li class="welcome-list-empty">No trainee with that name or Student ID.</li>';
    return;
  }
  list.innerHTML = shown
    .map((u) => {
      const sel = Boolean(chosen && userKey(chosen) === userKey(u));
      const sub = [u.id ? `ID ${u.id}` : "", u.savedAtMs ? `Last session ${fmtDate(u.savedAtMs)}` : ""].filter(Boolean);
      return `<li role="option" tabindex="-1" class="welcome-list-item${sel ? " selected" : ""}" aria-selected="${sel}" data-id="${escapeHtml(u.id || "")}">
        <span class="welcome-avatar tone-${avatarTone(u)}" aria-hidden="true">${escapeHtml(initials(u.name))}</span>
        <span class="welcome-item-text">
          <span class="welcome-item-main" title="${escapeHtml(u.name)}">${escapeHtml(u.name)}</span>
          <span class="welcome-item-sub">${sub.map((p) => `<span>${escapeHtml(p)}</span>`).join('<span class="welcome-sep" aria-hidden="true"> · </span>')}</span>
        </span>
        <span class="welcome-check" aria-hidden="true">&#10003;</span>
      </li>`;
    })
    .join("");
}

/** Clicking a name fills in that trainee's Student ID; Next, or clicking the ticked name again, signs them in. */
function pickUser(li) {
  const id = li?.dataset.id;
  if (!id) return;
  if (li.classList.contains("selected") && normId($("welcomeIdInput").value) === normId(id)) return confirmTrainee();
  const list = $("welcomeUserList");
  // The whole list is showing: just move the tick, so the rows animate (a rebuilt list would only jump)
  const narrowed = $("welcomeUserListHeading").textContent !== "Recent trainees";
  $("welcomeIdInput").value = id;
  setError("");
  updateNext();
  if (narrowed) renderUsers();
  else {
    for (const row of list.querySelectorAll(".welcome-list-item")) {
      const on = row === li;
      row.classList.toggle("selected", on);
      row.setAttribute("aria-selected", String(on));
    }
  }
  list.querySelector(".welcome-list-item.selected")?.focus();
}

/** Step 1 shows either "Choose user" (Student ID only) or "New trainee" (name + Student ID). */
function renderSignIn() {
  $("welcomeSigninPanel").hidden = isNewUser;
  $("welcomeCreatePanel").hidden = !isNewUser;
  $("welcomeUserTitle").textContent = isNewUser ? "Add yourself as a new trainee" : "Type your Student ID";
  renderUsers();
  const next = $("welcomeNextBtn");
  if (next) next.innerHTML = isNewUser ? "Register &rarr;" : "Next &rarr;";
  updateNext();
}

/**
 * Switches step 1 between "Choose user" and "New trainee". A Student ID typed on Choose user that
 * has no user carries over to New trainee (never someone else's ID, such as the last trainee's).
 */
function setCreateMode(on, { focus = true } = {}) {
  const from = on ? $("welcomeIdInput") : $("welcomeNewIdInput");
  const to = on ? $("welcomeNewIdInput") : $("welcomeIdInput");
  const typed = from.value.trim();
  if (typed && !to.value.trim() && !(on && findById(typed))) to.value = typed;
  isNewUser = on;
  setError("");
  renderSignIn();
  if (focus) focusUserStep();
}

/** The first box to fill in on the open form. */
function focusUserStep() {
  if (!isNewUser) return $("welcomeIdInput").focus();
  ($("welcomeNewNameInput").value.trim() ? $("welcomeNewIdInput") : $("welcomeNewNameInput")).focus();
}

/** Choose user needs a Student ID; New trainee needs a name and a Student ID. */
/** Start exercise needs an exercise to be picked first. */
function updateEnter() {
  const btn = $("welcomeEnterBtn");
  if (btn) btn.disabled = !selectedExercise;
}

function updateNext() {
  const btn = $("welcomeNextBtn");
  if (!btn) return;
  btn.disabled = isNewUser
    ? !$("welcomeNewNameInput").value.trim() || !$("welcomeNewIdInput").value.trim()
    : !$("welcomeIdInput").value.trim();
}

// ---------------------------------------------------------------------------
// Exercises (+ live chart preview on the map behind the card)
// ---------------------------------------------------------------------------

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

// What trainees read on each card (where a scenario is stored is shown to instructors in Manage)
function exerciseTag(ex) {
  if (ex.key === "free") return "Practice";
  if (ex.key === "current") return "Currently loaded";
  return "Exercise";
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

// Loading an exercise onto the map behind the card is heavy (big charts take half a second or more),
// so picking a card never waits for it: the tick shows at once, and when several cards are clicked
// quickly only the last one is loaded. Loads run one at a time, and loadedExercise always says
// what the map really shows.
const PREVIEW_DELAY_MS = 220;
let mapQueue = Promise.resolve(); // the load in progress (if any)

function loadOnMap(key) {
  const run = async () => {
    try {
      await cb.onPreviewExercise(key);
      loadedExercise = key; // the map now shows this exercise
      return true;
    } catch (err) {
      if (key === selectedExercise) setError(err?.message || "Could not load that exercise.");
      return false;
    }
  };
  mapQueue = mapQueue.then(run, run);
  return mapQueue;
}

/** Waits for loads in progress, then loads the picked exercise if the map shows another one. */
async function syncMapToSelection() {
  if (typeof cb.onPreviewExercise !== "function") return true;
  await mapQueue;
  while (selectedExercise && selectedExercise !== loadedExercise) {
    if (!(await loadOnMap(selectedExercise))) return false;
  }
  return true;
}

async function selectExercise(key, { delay = PREVIEW_DELAY_MS } = {}) {
  if (!exercises.some((e) => e.key === key)) return;
  selectedExercise = key;
  setError("");
  updateEnter();
  renderExercises();
  const ex = exercises.find((e) => e.key === key);
  const cap = $("welcomePreviewTitle");
  if (cap) cap.textContent = ex?.title || "";
  const token = ++previewToken;
  // Free plotting has nothing to preview (no route, area or briefing) and drawing the whole base
  // chart zoomed out briefly freezes the screen: it goes on the map when Start is pressed.
  if (key === "free" && delay > 0) {
    $("welcomeScreen")?.classList.remove("is-loading");
    return;
  }
  if (key !== loadedExercise) $("welcomeScreen")?.classList.add("is-loading");
  // let the tick paint first; a newer click replaces this one
  await new Promise((r) => setTimeout(r, delay));
  if (token === previewToken) await syncMapToSelection();
  if (token === previewToken) $("welcomeScreen")?.classList.remove("is-loading");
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
  passed: { cls: "is-pass", text: (r) => `${r.scoreText} · Passed`, result: () => "Passed" },
  failed: { cls: "is-fail", text: (r) => `${r.scoreText} · Not yet competent`, result: () => "Not yet competent" },
  running: { cls: "is-running", text: (r) => (r.minutesLeft ? `In progress · ${r.minutesLeft} min` : "In progress"),
    result: (r) => (r.minutesLeft ? `In progress, ${r.minutesLeft} min left` : "In progress") },
  timeup: { cls: "is-timeup", text: () => "Time up · not submitted", result: () => "Time up, not submitted" },
};

/** The small ⋯ menu at the end of a row (items carry the same classes the list click handler reads). */
function rowMenu(label, items) {
  if (!items.length) return `<span class="manage-actions"></span>`;
  return `<span class="manage-actions"><details class="row-menu">
    <summary class="row-menu-btn" aria-label="${escapeHtml(label)}" title="More">⋯</summary>
    <span class="row-menu-list" role="menu">${items
      .map(([cls, text]) => `<button type="button" role="menuitem" class="row-menu-item ${cls}">${escapeHtml(text)}</button>`)
      .join("")}</span>
  </details></span>`;
}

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
          ? `Let <strong>${escapeHtml(r.traineeName || "this trainee")}</strong> take ${escapeHtml(r.exerciseCode)} again? This result leaves the list; it stays in Library → Backups.`
          : `Restart <strong>${escapeHtml(r.traineeName || "this trainee")}</strong>'s ${escapeHtml(r.exerciseCode)} attempt? Their route so far is cleared; it stays in Library → Backups.`,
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
      question: `Delete <strong>${escapeHtml(ex.title)}</strong>? It goes to the Library trash, where you can restore it.`,
    }));
}

const MANAGE_HEADS = {
  results: ["Trainee", "Exercise", "Score", "Result", ""],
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

/** Can this row be ticked? (built-in exercises can't be deleted, so they can't be ticked) */
const canPick = (r) => manageTab !== "scenarios" || r.deletable;

function pickCell(r) {
  if (!canPick(r)) return `<span class="manage-check" aria-hidden="true"></span>`;
  return `<label class="manage-check"><input type="checkbox" class="manage-pick" ${picked.has(r.key) ? "checked" : ""} aria-label="${escapeHtml(`Select ${r.title}`)}" /></label>`;
}

const BULK = {
  results: { verb: "Allow retry", yes: "Yes, allow retry", noun: ["result", "results"],
    ask: (n) => `Allow retry for ${n}? The trainee can take that exercise again. The old ${n.startsWith("1 ") ? "attempt is" : "attempts are"} kept in Library → Backups.` },
  trainees: { verb: "Remove", yes: "Yes, remove", noun: ["trainee", "trainees"],
    ask: (n) => `Remove ${n} from the sign-in list? Their attempts and results are kept.` },
  scenarios: { verb: "Delete", yes: "Yes, delete", noun: ["scenario", "scenarios"],
    ask: (n) => `Delete ${n}? ${n.startsWith("1 ") ? "It goes" : "They go"} to the Library trash, where you can restore ${n.startsWith("1 ") ? "it" : "them"}.` },
};
const countOf = (n) => `${n} ${BULK[manageTab].noun[n === 1 ? 0 : 1]}`;

/** Ticked rows that still exist on this tab. */
function pickedRows() {
  return manageRows().filter((r) => picked.has(r.key) && canPick(r));
}

function renderBulkBar() {
  const bar = $("manageBulkBar");
  if (!bar) return;
  const rows = pickedRows();
  if (rows.length === 0) bulkConfirming = false;
  bar.hidden = rows.length === 0;
  if (bar.hidden) return (bar.innerHTML = "");
  const b = BULK[manageTab];
  const danger = manageTab === "results" ? "is-primary" : "is-danger is-solid";
  bar.classList.toggle("is-confirming", bulkConfirming);
  bar.innerHTML = bulkConfirming
    ? `<span class="manage-bulk-text">${escapeHtml(b.ask(countOf(rows.length)))}</span>
       <span class="manage-actions">
         <button type="button" class="manage-act ${danger} manage-bulk-yes" ${bulkBusy ? "disabled" : ""}>${bulkBusy ? "Working…" : escapeHtml(b.yes)}</button>
         <button type="button" class="manage-act manage-bulk-no" ${bulkBusy ? "disabled" : ""}>Cancel</button>
       </span>`
    : `<span class="manage-bulk-text"><strong>${escapeHtml(countOf(rows.length))} selected</strong></span>
       <span class="manage-actions">
         <button type="button" class="manage-act ${danger} manage-bulk-go">${escapeHtml(b.verb)} (${rows.length})</button>
         <button type="button" class="manage-act manage-bulk-clear">Clear selection</button>
       </span>`;
}

/** Runs the tab's action on every ticked row, one after another, then reports what happened. */
async function runBulk() {
  const rows = pickedRows();
  if (!rows.length || bulkBusy) return;
  bulkBusy = true;
  renderBulkBar();
  setManageError("");
  let done = 0;
  const failed = [];
  for (const r of rows) {
    try {
      if (manageTab === "results") await cb.onRetryResult?.(r.r.slot);
      else if (manageTab === "trainees") {
        await cb.onDeleteTrainee(r.user);
        users = users.filter((u) => u !== r.user);
      } else {
        await cb.onDeleteExercise(r.key);
        if (r.key === selectedExercise) selectedExercise = null;
      }
      done += 1;
    } catch (err) {
      failed.push(`${r.title}: ${err?.message || "failed"}`);
    }
  }
  if (manageTab === "results") results = (await Promise.resolve(cb.getResults?.()).catch(() => [])) || [];
  if (manageTab === "scenarios") exercises = (await Promise.resolve(cb.getExercises?.()).catch(() => [])) || [];
  const tab = manageTab;
  bulkBusy = false;
  bulkConfirming = false;
  picked.clear();
  confirming = null;
  renderManage();
  const what = countOf(done);
  if (done) {
    $("manageNote").textContent =
      tab === "results"
        ? `Done: retry allowed for ${what}. The old ${done === 1 ? "attempt is" : "attempts are"} kept in Library → Backups.`
        : tab === "trainees"
          ? `Done: ${what} removed from the sign-in list. Their results are kept.`
          : `Done: ${what} moved to the Library trash.`;
  }
  if (failed.length) setManageError(`Not done for ${failed.length}: ${failed.join("; ")}`);
}

/** Clears ticks (tab, search or filter changed). */
function resetPicks() {
  picked.clear();
  bulkConfirming = false;
}

const cell = (main, sub = "", title = "") =>
  `<span class="manage-cell"${title ? ` title="${escapeHtml(title)}"` : ""}><span class="manage-main">${escapeHtml(main)}</span>${sub ? `<span class="manage-sub">${escapeHtml(sub)}</span>` : ""}</span>`;

function rowHtml(r) {
  if (manageTab === "results") {
    const x = r.r;
    if (confirming === r.key) return confirmRowHtml(r, x.submitted ? "Yes, allow retry" : "Yes, restart", "manage-retry-yes");
    const st = RESULT_STATUS[x.status] || RESULT_STATUS.running;
    const when = x.submittedAtMs ? `submitted ${fmtDateTime(x.submittedAtMs)}` : x.startedAtMs ? `started ${fmtDateTime(x.startedAtMs)}` : "";
    const open = x.submitted ? ` data-open="1" tabindex="0" title="${escapeHtml(`Click to see ${r.title}'s results`)}"` : "";
    const items = [
      ...(x.submitted ? [["manage-open", "View results"]] : []),
      ["manage-retry", x.submitted ? "Allow retry" : "Restart attempt"],
    ];
    return `<li class="welcome-list-item manage-row${picked.has(r.key) ? " is-picked" : ""}" data-key="${escapeHtml(r.key)}" data-slot="${escapeHtml(x.slot)}"${open}>
      ${pickCell(r)}
      ${cell(x.traineeName || "No trainee", x.traineeId)}
      ${cell(x.exerciseCode, when, x.exerciseTitle)}
      <span class="manage-cell manage-score">${x.submitted ? escapeHtml(x.scoreText) : "—"}</span>
      <span class="manage-cell"><span class="manage-result ${st.cls}">${escapeHtml(st.result(x))}</span></span>
      ${rowMenu(`Actions for ${r.title}`, items)}
    </li>`;
  }
  if (confirming === r.key) return confirmRowHtml(r, r.action, "is-danger");
  if (manageTab === "trainees") {
    const u = r.user;
    const n = attemptsOf(u);
    return `<li class="welcome-list-item manage-row${picked.has(r.key) ? " is-picked" : ""}" data-key="${escapeHtml(r.key)}">
      ${pickCell(r)}
      ${cell(u.name, u.id || "No ID")}
      ${cell(u.savedAtMs ? fmtDateTime(u.savedAtMs) : "—")}
      ${cell(n ? `${n} attempt${n === 1 ? "" : "s"}` : "None")}
      ${rowMenu(`Actions for ${u.name}`, [["manage-delete is-danger", "Remove from sign-in list"]])}
    </li>`;
  }
  const ex = r.ex;
  const code = String(ex.title).split(":")[0].trim();
  const name = String(ex.title).includes(":") ? String(ex.title).split(":").slice(1).join(":").trim() : "";
  const parts = String(ex.subtitle || "").split(" · ");
  const source = /library/i.test(parts[0] || "") ? "Library" : "Built-in";
  const details = parts.slice(1).join(" · ") || parts[0] || "";
  return `<li class="welcome-list-item manage-row${picked.has(r.key) ? " is-picked" : ""}" data-key="${escapeHtml(r.key)}">
    ${pickCell(r)}
    ${cell(code, name, ex.title)}
    ${cell(source)}
    ${cell(details)}
    ${rowMenu(`Actions for ${ex.title}`, r.deletable ? [["manage-delete is-danger", "Delete"]] : [])}
  </li>`;
}

/** "12 attempts added from mist.db. 3 were already here." (only the parts that apply) */
function renderManage() {
  document.querySelectorAll(".manage-tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === manageTab)));
  $("manageResultCount").textContent = String(results.length);
  $("manageTraineeCount").textContent = String(users.length);
  $("manageScenarioCount").textContent = String(exercises.filter((e) => e.key !== "free" && e.key !== "current").length);
  $("manageSearch").placeholder = MANAGE_PLACEHOLDER[manageTab];
  const filter = $("manageStatusFilter");
  if (filter) filter.hidden = manageTab !== "results";
  const createBtn = $("manageCreateBtn");
  if (createBtn) createBtn.hidden = manageTab !== "scenarios" || typeof cb.onCreateScenario !== "function";
  $("manageNote").textContent =
    manageTab === "results"
      ? "Click a row to see the route, score and debrief. Use ⋯ to allow a retry. Tick rows to act on several. Trainees can't see their scores."
      : manageTab === "trainees"
        ? "Removing a trainee only hides them from sign-in; their results are kept. Tick rows to act on several."
        : "Deleted scenarios go to the Library trash, where you can restore them. Built-in exercises can't be deleted.";
  const q = $("manageSearch").value.trim().toLowerCase();
  const rows = manageRows().filter((r) => !q || r.search.toLowerCase().includes(q));
  const list = $("manageList");
  list.dataset.tab = manageTab;
  const pickable = rows.filter(canPick);
  const allOn = pickable.length > 0 && pickable.every((r) => picked.has(r.key));
  const someOn = pickable.some((r) => picked.has(r.key));
  const selectAll = pickable.length
    ? `<label class="manage-check"><input type="checkbox" class="manage-pick-all" ${allOn ? "checked" : ""} aria-label="Select all shown" title="Select all shown" /></label>`
    : `<span class="manage-check"></span>`;
  const head = `<li class="manage-row manage-head">${selectAll}${MANAGE_HEADS[manageTab].map((h) => `<span aria-hidden="true">${h}</span>`).join("")}</li>`;
  renderBulkBar();
  if (rows.length === 0) {
    const empty = { results: "No attempts yet.", trainees: "No trainees yet.", scenarios: "No scenarios yet." }[manageTab];
    const filtered = q || (manageTab === "results" && filter && filter.value !== "all");
    list.innerHTML = `${head}<li class="welcome-list-empty">${filtered ? "Nothing matches." : empty}</li>`;
    return;
  }
  list.innerHTML = head + rows.map(rowHtml).join("");
  const all = list.querySelector(".manage-pick-all");
  if (all) all.indeterminate = someOn && !allOn;
}

async function doDelete(key) {
  setManageError("");
  try {
    const row = manageRows().find((r) => r.key === key);
    if (!row) return;
    if (manageTab === "trainees") {
      await cb.onDeleteTrainee(row.user);
      users = users.filter((u) => u !== row.user);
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

// ---- Instructor password (the same on every PC) ----------------------------

function setPinError(msg) {
  const el = $("managePinError");
  el.hidden = !msg;
  el.textContent = msg || "";
}

const NO_PASSWORD_HINT =
  "This copy of MIST has no instructor password yet. On the PC MIST is developed on, run npm run set-instructor-password, then update MIST on this PC.";

async function showPinGate() {
  const hasPassword = await Promise.resolve(cb.hasInstructorPassword?.()).catch(() => false);
  $("managePinTitle").textContent = hasPassword ? "Enter the instructor password" : "No instructor password set";
  $("managePinHint").textContent = hasPassword
    ? "Results, retries, trainee records, scenarios and the Library are for instructors only."
    : NO_PASSWORD_HINT;
  $("managePinInput").hidden = !hasPassword;
  $("managePinBtn").hidden = !hasPassword;
  $("managePinInput").value = "";
  setPinError("");
  $("managePinGate").hidden = false;
  $("manageContent").hidden = true;
  syncManageLayout();
  if (hasPassword) $("managePinInput").focus();
}

async function submitPin(e) {
  e.preventDefault();
  const password = $("managePinInput").value;
  if (!password.trim()) {
    setPinError("Type the instructor password.");
    return;
  }
  const wait = cb.passwordWaitSeconds?.() || 0;
  if (wait > 0) {
    setPinError(`Too many wrong tries. Wait ${wait} seconds, then try again.`);
    return;
  }
  const btn = $("managePinBtn");
  btn.disabled = true;
  try {
    if (!(await cb.checkInstructorPassword(password))) {
      $("managePinInput").value = "";
      const after = cb.passwordWaitSeconds?.() || 0;
      setPinError(after > 0 ? `Too many wrong tries. Wait ${after} seconds, then try again.` : "That password is not correct.");
      return;
    }
  } catch (err) {
    setPinError(err?.message || "Could not check the password.");
    return;
  } finally {
    btn.disabled = false;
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
  syncManageLayout();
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
    if (done) $("manageNote").textContent = `${done.traineeName} can now take “${done.exerciseTitle}” again. The old attempt is kept in Library → Backups.`;
  } catch (err) {
    renderManage();
    setManageError(err?.message || "Could not reset that attempt.");
  }
}

/** Manage → Scenarios → Create scenario (the creator replaces the Manage view while it is open). */
async function createScenarioFromManage() {
  if (!manageUnlocked) return;
  setManageError("");
  creatingFromManage = true;
  $("welcomeManageView").hidden = true;
  syncManageLayout();
  const opened = await Promise.resolve(cb.onCreateScenario?.()).catch(() => false);
  if (opened === false) {
    creatingFromManage = false;
    $("welcomeManageView").hidden = false;
    syncManageLayout();
    setManageError("Could not open Create scenario.");
  }
}

/** Called when the creator closes (saved or cancelled): back to Manage → Scenarios if it came from there. */
export async function creatorClosed() {
  if (!creatingFromManage) return;
  creatingFromManage = false;
  if (!manageUnlocked || $("welcomeScreen")?.hidden) return;
  manageTab = "scenarios";
  await openManage();
}

/** After the Library closes: its uploads, deletes and imports show in Manage right away. */
export async function refreshManageAfterLibrary() {
  if (!manageUnlocked || $("welcomeManageView")?.hidden !== false || $("manageContent")?.hidden) return;
  [exercises, users, results] = await Promise.all([
    Promise.resolve(cb.getExercises?.()).catch(() => exercises),
    Promise.resolve(cb.getKnownTrainees?.()).catch(() => users),
    Promise.resolve(cb.getResults?.()).catch(() => results),
  ]);
  exercises = exercises || [];
  users = users || [];
  results = results || [];
  renderManage();
}

/** Back from a trainee's results to the instructor's Results list (Manage stays unlocked). */
export async function showInstructorResults() {
  if (!manageUnlocked) return showWelcome();
  await showWelcome();
  manageTab = "results";
  await openManage();
}

/** A copy of MIST without the instructor password file says so under the switch. */
async function syncPinHint() {
  const hint = $("welcomeModeHint");
  if (!hint) return;
  const hasPassword = await Promise.resolve(cb.hasInstructorPassword?.()).catch(() => true);
  hint.classList.toggle("is-warning", !hasPassword);
  hint.textContent = hasPassword
    ? "Instructors: results, trainees and scenarios (password)"
    : "No instructor password in this copy of MIST yet.";
}

/**
 * Once Manage is unlocked it uses the whole window, with a slim top bar instead of the blue side
 * panel (CSS: .welcome-screen.is-managing). The password prompt keeps the normal card.
 */
function syncManageLayout() {
  const on = $("welcomeManageView")?.hidden === false && $("manageContent")?.hidden === false;
  $("welcomeScreen")?.classList.toggle("is-managing", on);
  requestAnimationFrame(placeModeThumb);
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
  syncManageLayout();
  $("welcomeMainView").hidden = false;
  renderSignIn();
  // the selected exercise may have been deleted: fall back to the first one and preview it
  if (!exercises.some((e) => e.key === selectedExercise)) {
    const next = exercises.find((e) => e.key !== "current") || exercises[0];
    if (next) await selectExercise(next.key, { delay: 0 });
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

/**
 * Step 1 -> 2. "Choose user" accepts only a Student ID that has a user; "New trainee" makes a
 * new one (name + ID) and refuses an ID that already has a user. The PC never guesses.
 */
function confirmTrainee() {
  if (!usersLoaded) return; // the users are still loading
  let name = "";
  let id = "";
  if (!isNewUser) {
    id = $("welcomeIdInput").value.trim();
    if (!id) {
      setError("Enter your Student ID.");
      return $("welcomeIdInput").focus();
    }
    const known = findById(id);
    if (!known) {
      setError("No trainee has that Student ID. Check the number, or press \"New trainee\" if you are new.");
      return $("welcomeIdInput").focus();
    }
    ({ name, id } = known);
  } else {
    name = $("welcomeNewNameInput").value.trim().replace(/\s+/g, " ");
    id = $("welcomeNewIdInput").value.trim();
    if (!name) {
      setError("Enter your full name.");
      return $("welcomeNewNameInput").focus();
    }
    if (!id) {
      setError("Enter your Student ID.");
      return $("welcomeNewIdInput").focus();
    }
    const taken = findById(id);
    if (taken) {
      setError(`Student ID ${taken.id} is already registered. Press "Sign in with my Student ID" instead.`);
      return $("welcomeNewIdInput").focus();
    }
    users = [{ name, id, savedAtMs: Date.now() }, ...users];
    $("welcomeIdInput").value = id; // Back / Change opens Choose user with the new ID filled in
    $("welcomeNewNameInput").value = "";
    $("welcomeNewIdInput").value = "";
    isNewUser = false;
    renderSignIn();
  }
  trainee = { name, id };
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
  // the picked exercise must be the one on the map before starting
  if (selectedExercise !== loadedExercise) {
    ++previewToken;
    $("welcomeScreen")?.classList.add("is-loading");
    const ok = await syncMapToSelection();
    $("welcomeScreen")?.classList.remove("is-loading");
    if (!ok || selectedExercise !== loadedExercise) return;
  } else {
    await mapQueue;
    if (selectedExercise !== loadedExercise && !(await syncMapToSelection())) return;
  }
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
  if (key) await selectExercise(key, { delay: 0 });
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
  syncManageLayout();
  syncModeSwitch(false);
  if ($("welcomeCreateView")?.hidden !== false) $("welcomeMainView").hidden = false;
  document.body.classList.add("welcome-open");
  el.hidden = false;
  cb.onOpen?.();
  requestAnimationFrame(placeModeThumb);

  const current = cb.getCurrent?.() || {};
  // No close button: the welcome screen is left only by signing in and starting an exercise
  // (or by an instructor through Manage), so nobody reaches the chart without an exercise.
  syncPinHint();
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

  // Each opening starts on "Choose user" (the signed-in trainee's ID filled in); with no users yet
  // there is nothing to choose, so it starts on "New trainee"
  $("welcomeNewNameInput").value = "";
  $("welcomeNewIdInput").value = "";
  const t = current.trainee;
  // The signed-in trainee may not be saved in the list yet: keep their user, so Change works
  if (t?.name && t?.id && !findById(t.id)) users = [{ name: t.name, id: t.id, savedAtMs: Date.now() }, ...users];
  $("welcomeIdInput").value = t?.id || "";
  isNewUser = users.length === 0;
  renderSignIn();

  // The exercise already loaded in the app is pre-selected (no reload); otherwise the first one
  loadedExercise = current.scenarioId
    ? exercises.find((e) => e.scenarioId === current.scenarioId)?.key || null
    : exercises.find((e) => e.key === "free")?.key || null;
  const startKey = loadedExercise || exercises[0]?.key;
  updateNext();
  if (startKey) await selectExercise(startKey, { delay: 0 });
  else {
    selectedExercise = null;
    updateEnter();
    renderExercises();
  }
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
 *   hasInstructorPassword() -> Promise<boolean>, checkInstructorPassword(pw) -> Promise<boolean>,
 *   passwordWaitSeconds() -> number (after too many wrong tries),
 *   onOpenLibrary() -> boolean, onCreateScenario() -> Promise<false|void>   (instructor, Manage unlocked)
 *   onInstructorAccess(on)                      Manage unlocked (true) or locked again (false)
 *   getResults() -> [{ slot, traineeName, traineeId, exerciseTitle, submittedAtMs, scoreText, passed }]
 *   onOpenResult(slot) -> Promise                show that attempt's results (instructor only)
 *   onRetryResult(slot) -> { traineeName, exerciseTitle }   clear that attempt so the trainee can start again
 *   onOpen(), onClose()
 */
export function wireWelcome(callbacks = {}) {
  cb = callbacks;
  if (typeof document === "undefined" || !$("welcomeScreen")) return;

  const idInput = $("welcomeIdInput");
  for (const box of ["welcomeIdInput", "welcomeNewNameInput", "welcomeNewIdInput"]) {
    $(box).addEventListener("input", () => {
      setError("");
      updateNext();
      if (box === "welcomeIdInput") renderUsers();
    });
  }
  const enterConfirms = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      confirmTrainee();
    }
  };
  idInput.addEventListener("keydown", enterConfirms);
  $("welcomeNewIdInput").addEventListener("keydown", enterConfirms);
  $("welcomeNewNameInput").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if ($("welcomeNewIdInput").value.trim()) confirmTrainee();
    else $("welcomeNewIdInput").focus();
  });
  $("welcomeToCreateBtn").addEventListener("click", () => setCreateMode(true));
  $("welcomeToSigninBtn").addEventListener("click", () => setCreateMode(false));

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
  listKeys($("welcomeExerciseList"), (li) => selectExercise(li.dataset.key));
  listKeys($("welcomeUserList"), pickUser);
  $("welcomeNextBtn").addEventListener("click", confirmTrainee);
  $("welcomeBackBtn").addEventListener("click", () => setStage("user"));
  $("welcomeChangeUserBtn").addEventListener("click", () => setStage("user"));

  // Manage view
  // the thumb follows layout changes (window resize, narrow/wide layout, fonts loading)
  window.addEventListener("resize", placeModeThumb);
  document.fonts?.ready?.then(placeModeThumb);
  // Trainee / Instructor switch: Instructor opens Manage (password), Trainee locks it and goes back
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
    resetPicks();
    renderManage();
  });
  document.querySelectorAll(".manage-tab").forEach((t) =>
    t.addEventListener("click", () => {
      manageTab = t.dataset.tab;
      confirming = null;
      resetPicks();
      setManageError("");
      renderManage();
    })
  );
  $("managePinGate").addEventListener("submit", submitPin);
  $("manageCreateBtn")?.addEventListener("click", createScenarioFromManage);
  $("manageLibraryBtn")?.addEventListener("click", () => {
    if (manageUnlocked && cb.onOpenLibrary?.() === false) setManageError("Enter the instructor password first.");
  });
  $("manageStatusFilter")?.addEventListener("change", () => {
    confirming = null;
    resetPicks();
    renderManage();
  });
  $("manageList").addEventListener("change", (e) => {
    const box = e.target.closest("input[type=checkbox]");
    if (!box) return;
    if (box.classList.contains("manage-pick-all")) {
      const q = $("manageSearch").value.trim().toLowerCase();
      const shown = manageRows().filter((r) => canPick(r) && (!q || r.search.toLowerCase().includes(q)));
      shown.forEach((r) => (box.checked ? picked.add(r.key) : picked.delete(r.key)));
    } else {
      const key = box.closest(".welcome-list-item")?.dataset.key;
      if (!key) return;
      if (box.checked) picked.add(key);
      else picked.delete(key);
    }
    bulkConfirming = false;
    confirming = null;
    renderManage();
  });
  $("manageBulkBar")?.addEventListener("click", (e) => {
    if (e.target.closest(".manage-bulk-go")) {
      bulkConfirming = true;
      renderBulkBar();
      $("manageBulkBar").querySelector(".manage-bulk-no")?.focus();
    } else if (e.target.closest(".manage-bulk-no")) {
      bulkConfirming = false;
      renderBulkBar();
    } else if (e.target.closest(".manage-bulk-clear")) {
      resetPicks();
      renderManage();
    } else if (e.target.closest(".manage-bulk-yes")) {
      runBulk();
    }
  });
  $("manageList").addEventListener("toggle", (e) => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement) || !d.open) return;
    $("manageList").querySelectorAll("details.row-menu[open]").forEach((o) => o !== d && (o.open = false));
    const list = $("manageList").getBoundingClientRect();
    d.classList.toggle("drop-up", d.getBoundingClientRect().bottom + 110 > list.bottom);
  }, true);
  document.addEventListener("click", (e) => {
    document.querySelectorAll("#manageList details.row-menu[open]").forEach((d) => {
      if (!d.contains(e.target) || e.target.closest(".row-menu-item")) d.open = false;
    });
  });
  $("manageList").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.target.matches("input, button, summary")) return;
    const li = e.target.closest('.welcome-list-item[data-open="1"]');
    if (li) openResult(li.dataset.slot);
  });
  $("manageList").addEventListener("click", (e) => {
    const li = e.target.closest(".welcome-list-item");
    if (!li) return;
    // a click on the row itself (not a tick box, menu or button) opens that result
    if (li.dataset.open === "1" && !e.target.closest("input, label, button, details, .manage-actions")) {
      openResult(li.dataset.slot);
      return;
    }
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

  $("welcomeEnterBtn").addEventListener("click", enter);
  $("welcomeScreen").addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (!$("welcomeManageView").hidden) {
        if (confirming) {
          confirming = null;
          renderManage();
        } else if (bulkConfirming) {
          bulkConfirming = false;
          renderBulkBar();
        } else closeManage();
      }
    }
  });
}
