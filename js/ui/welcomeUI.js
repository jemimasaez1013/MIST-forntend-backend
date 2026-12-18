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
let isNewUser = false; // step 1 shows "New trainee" (register: name + ID) instead of "Choose user"
let usersLoaded = false; // the trainee list has arrived (until then the list reads "Loading…")
let previewToken = 0;
let trainee = null; // { name, id } confirmed in step 1
let canClose = false; // only when a trainee is already signed in (the screen was reopened)

// Manage view state
let manageTab = "results"; // 'results' | 'trainees' | 'scenarios'
let confirming = null; // key of the row waiting for delete confirmation
let manageUnlocked = false; // instructor PIN entered; reset when Manage or the welcome screen closes
let pinMode = "enter"; // 'enter' | 'create' | 'recover' (Forgot PIN: recovery code + new PIN)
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

/** Step 1 shows either "Choose user" (Student ID only) or "New trainee" (name + Student ID). */
function renderSignIn() {
  $("welcomeSigninPanel").hidden = isNewUser;
  $("welcomeCreatePanel").hidden = !isNewUser;
  $("welcomeUserTitle").textContent = isNewUser ? "New trainee" : "Choose user";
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

/** "12 attempts added from mist.db. 3 were already here." (only the parts that apply) */
function importSummary(fileName, r) {
  const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  if (!r.found) return `${fileName} has no attempts in it.`;
  const parts = [
    r.imported ? `${plural(r.imported, "attempt")} added from ${fileName}.` : `Nothing new in ${fileName}.`,
  ];
  if (r.alreadyHere) parts.push(`${plural(r.alreadyHere, "attempt was", "attempts were")} already here.`);
  if (r.keptHere) parts.push(`${plural(r.keptHere, "attempt")} kept as saved on this PC.`);
  if (r.invalid) parts.push(`${plural(r.invalid, "damaged or changed record")} skipped.`);
  return parts.join(" ");
}

async function importResults(file) {
  if (!file) return;
  setManageError("");
  const btn = $("manageImportBtn");
  btn.disabled = true;
  btn.textContent = "Importing…";
  try {
    const r = await cb.onImportResults(file);
    results = (await Promise.resolve(cb.getResults?.()).catch(() => [])) || [];
    users = (await Promise.resolve(cb.getKnownTrainees?.()).catch(() => users)) || users;
    confirming = null;
    renderManage();
    $("manageNote").textContent = importSummary(file.name, r);
  } catch (err) {
    setManageError(err?.message || "That file could not be imported.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Import from another PC…";
    $("manageImportFile").value = "";
  }
}

function renderManage() {
  document.querySelectorAll(".manage-tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === manageTab)));
  $("manageResultCount").textContent = String(results.length);
  $("manageTraineeCount").textContent = String(users.length);
  $("manageScenarioCount").textContent = String(exercises.filter((e) => e.key !== "free" && e.key !== "current").length);
  $("manageSearch").placeholder = MANAGE_PLACEHOLDER[manageTab];
  const filter = $("manageStatusFilter");
  if (filter) filter.hidden = manageTab !== "results";
  const importBtn = $("manageImportBtn");
  if (importBtn) importBtn.hidden = manageTab === "scenarios" || typeof cb.onImportResults !== "function";
  const createBtn = $("manageCreateBtn");
  if (createBtn) createBtn.hidden = manageTab !== "scenarios" || typeof cb.onCreateScenario !== "function";
  $("manageNote").textContent =
    manageTab === "results"
      ? "Trainees can't see their scores. Students used other PCs? Import from another PC adds the results saved there (the mist.db file in that PC's MIST data folder). Open shows the route, score breakdown and debrief. Retry lets a trainee take the exercise again (the old attempt stays in Backups)."
      : manageTab === "trainees"
        ? "Removing a trainee only hides them from the sign-in list. Their attempts and results are kept, and they come back if they sign in again."
        : "Create scenario builds a new exercise. Deleted scenarios go to the JSON Library trash and can be restored from there. Built-in exercises can't be deleted.";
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

const PIN_TEXT = {
  create: {
    title: "Set up the instructor PIN",
    hint: "No instructor PIN on this computer yet. Choose 4 to 12 digits. You'll need it every time you open Manage. Don't share it with trainees.",
    pin: "New PIN",
    button: "Save PIN",
  },
  enter: {
    title: "Enter the instructor PIN",
    hint: "Results, retries, trainee records, scenarios and the JSON Library are for instructors only.",
    pin: "PIN",
    button: "Unlock",
  },
  recover: {
    title: "Reset the instructor PIN",
    hint: "Type the recovery code you wrote down when the PIN was set, then choose a new PIN.",
    pin: "New PIN",
    button: "Set new PIN",
  },
};

async function showPinGate(mode = null) {
  pinMode = mode || ((await Promise.resolve(cb.hasInstructorPin?.()).catch(() => false)) ? "enter" : "create");
  const text = PIN_TEXT[pinMode];
  $("managePinTitle").textContent = text.title;
  $("managePinHint").textContent = text.hint;
  $("managePinInput").placeholder = text.pin;
  $("managePinInput").setAttribute("aria-label", text.pin);
  $("managePinRecovery").hidden = pinMode !== "recover";
  $("managePinConfirm").hidden = pinMode === "enter";
  $("managePinBtn").textContent = text.button;
  const forgot = $("managePinForgotBtn");
  forgot.hidden = pinMode === "create";
  forgot.textContent = pinMode === "recover" ? "Back to Enter PIN" : "Forgot PIN?";
  $("managePinRecovery").value = "";
  $("managePinInput").value = "";
  $("managePinConfirm").value = "";
  setPinError("");
  $("managePinCodePanel").hidden = true;
  $("managePinGate").hidden = false;
  $("manageContent").hidden = true;
  (pinMode === "recover" ? $("managePinRecovery") : $("managePinInput")).focus();
}

/** The recovery code is shown once, after a PIN is saved; Manage opens when the instructor confirms. */
function showRecoveryCode(code) {
  $("managePinCode").textContent = code;
  $("managePinGate").hidden = true;
  $("manageContent").hidden = true;
  $("managePinCodePanel").hidden = false;
  $("managePinCodeDoneBtn").focus();
}

async function submitPin(e) {
  e.preventDefault();
  const pin = $("managePinInput").value.trim();
  if (pinMode === "recover" && !$("managePinRecovery").value.trim()) {
    setPinError("Type the recovery code.");
    return;
  }
  if (!/^\d{4,12}$/.test(pin)) {
    setPinError("The PIN is 4 to 12 digits.");
    return;
  }
  if (pinMode !== "enter" && pin !== $("managePinConfirm").value.trim()) {
    setPinError("The two PINs don't match.");
    return;
  }
  let code = null; // a new recovery code to show before Manage opens
  try {
    if (pinMode === "create") {
      code = await cb.setInstructorPin(pin);
    } else if (pinMode === "recover") {
      code = await cb.resetInstructorPin($("managePinRecovery").value, pin);
    } else if (!(await cb.checkInstructorPin(pin))) {
      $("managePinInput").value = "";
      setPinError("That PIN is not correct.");
      return;
    } else {
      // a PIN set before recovery codes existed gets one now
      code = await Promise.resolve(cb.addRecoveryCodeIfMissing?.(pin)).catch(() => null);
    }
  } catch (err) {
    setPinError(err?.message || "Could not check the PIN.");
    return;
  }
  manageUnlocked = true;
  cb.onInstructorAccess?.(true);
  if (code) showRecoveryCode(code);
  else await showManageContent();
}

function lockManage() {
  if (manageUnlocked) cb.onInstructorAccess?.(false);
  manageUnlocked = false;
}

async function showManageContent() {
  results = (await Promise.resolve(cb.getResults?.()).catch(() => [])) || [];
  $("managePinGate").hidden = true;
  $("managePinCodePanel").hidden = true;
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

/** Manage → Scenarios → Create scenario (the creator replaces the Manage view while it is open). */
async function createScenarioFromManage() {
  if (!manageUnlocked) return;
  setManageError("");
  creatingFromManage = true;
  $("welcomeManageView").hidden = true;
  const opened = await Promise.resolve(cb.onCreateScenario?.()).catch(() => false);
  if (opened === false) {
    creatingFromManage = false;
    $("welcomeManageView").hidden = false;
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

/** After the JSON Library closes: its uploads, deletes and imports show in Manage right away. */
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

/** Until an instructor PIN is set on this PC, the hint under the switch asks the instructor to set it. */
async function syncPinHint() {
  const hint = $("welcomeModeHint");
  if (!hint) return;
  const hasPin = await Promise.resolve(cb.hasInstructorPin?.()).catch(() => true);
  hint.classList.toggle("is-warning", !hasPin);
  hint.textContent = hasPin
    ? "Instructors: results, trainees and scenarios (PIN)"
    : "No instructor PIN on this PC yet. Instructor: click Instructor to set it.";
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
  syncPinHint(); // a PIN may have just been set
  $("welcomeManageView").hidden = true;
  $("welcomeMainView").hidden = false;
  renderSignIn();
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
      setError("No trainee with that Student ID. Check the ID, or choose Register if you are new.");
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
      setError(`Student ID ${taken.id} is already registered. Use Choose user instead.`);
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
  const currentKey = current.scenarioId
    ? exercises.find((e) => e.scenarioId === current.scenarioId)?.key
    : exercises.find((e) => e.key === "free")?.key;
  const startKey = currentKey || exercises[0]?.key;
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
 *   hasInstructorPin() -> boolean, setInstructorPin(pin) -> Promise<recoveryCode>,
 *   checkInstructorPin(pin) -> Promise<boolean>, resetInstructorPin(code, newPin) -> Promise<recoveryCode>,
 *   addRecoveryCodeIfMissing(pin) -> Promise<recoveryCode|null>,
 *   onOpenLibrary() -> boolean, onCreateScenario() -> Promise<false|void>   (instructor, Manage unlocked)
 *   onInstructorAccess(on)                      Manage unlocked (true) or locked again (false)
 *   getResults() -> [{ slot, traineeName, traineeId, exerciseTitle, submittedAtMs, scoreText, passed }]
 *   onOpenResult(slot) -> Promise                show that attempt's results (instructor only)
 *   onRetryResult(slot) -> { traineeName, exerciseTitle }   clear that attempt so the trainee can start again
 *   onImportResults(file) -> { found, imported, alreadyHere, keptHere, invalid }   add another PC's mist.db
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
  $("managePinForgotBtn")?.addEventListener("click", () => showPinGate(pinMode === "recover" ? "enter" : "recover"));
  $("managePinCodeDoneBtn")?.addEventListener("click", () => showManageContent());
  $("manageCreateBtn")?.addEventListener("click", createScenarioFromManage);
  $("manageLibraryBtn")?.addEventListener("click", () => {
    if (manageUnlocked && cb.onOpenLibrary?.() === false) setManageError("Enter the instructor PIN first.");
  });
  $("manageImportBtn")?.addEventListener("click", () => $("manageImportFile").click());
  $("manageImportFile")?.addEventListener("change", (e) => importResults(e.target.files?.[0]));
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
