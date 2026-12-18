/**
 * js/ui/scenarioCreatorUI.js
 * Instructor "Create scenario" wizard inside the welcome card (#welcomeCreateView).
 *   1 Basics   title + chart (cards; the map flies to the chart)
 *   2 Route    click the chart for start, then destination; drag pins; route line,
 *              distance and course shown; typing coordinates is optional
 *   3 Vessel   vessel-type presets fill draft/speed; departure; exam-time presets
 *   4 Rules    suggested safety depth, XTE, rubric cards, auto-written instructions, review
 * Builds the same package format as imported .json scenarios, validates it with the app's
 * own validator and saves it to the JSON Library.
 */

import { escapeHtml, calculateBearing, calculateDistanceNM } from "../state.js";
import { parseCoordinateComponent } from "../scheduleManager.js";
import { validateAndParseLocalScenario } from "../scenarioManager.js";
import { normalizeChartsRequired } from "../chartsRequired.js";

const STEPS = 4;
const VESSEL_PRESETS = [
  { label: "Coaster", draft: 4.5, speed: 10 },
  { label: "Ferry", draft: 5.5, speed: 18 },
  { label: "Training ship", draft: 6, speed: 12 },
  { label: "Bulk carrier", draft: 11, speed: 13 },
  { label: "Container ship", draft: 12, speed: 18 },
  { label: "Tanker", draft: 14, speed: 14 },
];
const DURATION_PRESETS = [30, 45, 60, 90, 120];
const ROUTE_SRC = "create-route-preview";

let cb = {};
let step = 1;
let pickTarget = null; // 'start' | 'dest' | null
let points = { start: null, dest: null }; // { lat, lon }
const markers = { start: null, dest: null };
let charts = [];
let rubrics = [];
let chartBox = null; // [west, south, east, north] of the chosen chart (points outside get a warning)

const $ = (id) => document.getElementById(id);
const val = (id) => ($(id)?.value || "").trim();
const num = (id, fallback = NaN) => {
  const n = Number(val(id));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

function fmt(v, isLat) {
  const hemi = isLat ? (v >= 0 ? "N" : "S") : v >= 0 ? "E" : "W";
  const a = Math.abs(v);
  const d = Math.floor(a);
  const m = (a - d) * 60;
  return `${String(d).padStart(isLat ? 2 : 3, "0")}° ${m.toFixed(3).padStart(6, "0")}' ${hemi}`;
}
const fmtPoint = (p) => `${fmt(p.lat, true)}  ${fmt(p.lon, false)}`;

function slug(text) {
  return String(text || "").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

function setStatus(msg, type = "error") {
  const el = $("createStatus");
  if (!el) return;
  el.hidden = !msg;
  el.className = `welcome-error${type === "ok" ? " is-ok" : ""}`;
  el.textContent = msg || "";
}

// ---------------------------------------------------------------------------
// Choice cards + chips
// ---------------------------------------------------------------------------

function renderChoices(listId, hiddenId, items, onChange) {
  const list = $(listId);
  const current = val(hiddenId);
  list.innerHTML = items
    .map(
      (it) => `<button type="button" class="choice-card" role="radio" aria-checked="${it.value === current}" data-value="${escapeHtml(it.value)}">
        <span class="choice-radio" aria-hidden="true"></span>
        <span class="choice-text"><span class="choice-title">${escapeHtml(it.label)}</span>${
          it.sub ? `<span class="choice-sub">${escapeHtml(it.sub)}</span>` : ""
        }</span>
      </button>`
    )
    .join("");
  list.onclick = (e) => {
    const card = e.target.closest(".choice-card");
    if (!card) return;
    $(hiddenId).value = card.dataset.value;
    list.querySelectorAll(".choice-card").forEach((c) => c.setAttribute("aria-checked", String(c === card)));
    onChange?.(card.dataset.value);
    refresh();
  };
}

function renderChips() {
  $("createVesselPresets").innerHTML = VESSEL_PRESETS.map(
    (p, i) => `<button type="button" class="chip" data-preset="${i}">${escapeHtml(p.label)}<small>${p.draft} m · ${p.speed} kn</small></button>`
  ).join("");
  $("createDurationChips").innerHTML = DURATION_PRESETS.map(
    (m) => `<button type="button" class="chip" data-minutes="${m}">${m} min</button>`
  ).join("");
  syncChips();
}

function syncChips() {
  const draft = num("createDraft");
  const speed = num("createSpeed");
  document.querySelectorAll("#createVesselPresets .chip").forEach((c) => {
    const p = VESSEL_PRESETS[Number(c.dataset.preset)];
    c.classList.toggle("active", p.draft === draft && p.speed === speed);
  });
  const dur = num("createDuration");
  document.querySelectorAll("#createDurationChips .chip").forEach((c) => c.classList.toggle("active", Number(c.dataset.minutes) === dur));
}

// ---------------------------------------------------------------------------
// Route: picking, draggable pins, preview line
// ---------------------------------------------------------------------------

function ensureRouteLayer(map) {
  if (map.getSource(ROUTE_SRC)) return;
  map.addSource(ROUTE_SRC, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: ROUTE_SRC,
    type: "line",
    source: ROUTE_SRC,
    paint: { "line-color": "#ffffff", "line-width": 3, "line-dasharray": [2, 1.5] },
  });
}

function removeRouteLayer(map) {
  if (map?.getLayer(ROUTE_SRC)) map.removeLayer(ROUTE_SRC);
  if (map?.getSource(ROUTE_SRC)) map.removeSource(ROUTE_SRC);
}

function updateRouteLine() {
  const map = cb.getMap?.();
  if (!map) return;
  ensureRouteLayer(map);
  const feats = points.start && points.dest
    ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[points.start.lon, points.start.lat], [points.dest.lon, points.dest.lat]] } }]
    : [];
  map.getSource(ROUTE_SRC).setData({ type: "FeatureCollection", features: feats });
}

function placeMarker(which) {
  const map = cb.getMap?.();
  const mgl = window.maplibregl;
  const p = points[which];
  if (!map || !mgl) return;
  if (!p) {
    markers[which]?.remove();
    return;
  }
  if (!markers[which]) {
    const el = document.createElement("div");
    el.className = `create-pin create-pin-${which} is-draggable`;
    el.title = `${which === "start" ? "Start" : "Destination"} · drag to move`;
    markers[which] = new mgl.Marker({ element: el, anchor: "bottom", draggable: true });
    markers[which].on("drag", () => {
      const ll = markers[which].getLngLat();
      points[which] = { lat: ll.lat, lon: ll.lng };
      updateRouteLine();
    });
    markers[which].on("dragend", () => setPoint(which, points[which]));
  }
  markers[which].setLngLat([p.lon, p.lat]).addTo(map);
}

/** Bounding box of a chart FeatureCollection, padded slightly so points on its edge still count. */
function bboxOf(chart) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => {
    if (typeof c?.[0] === "number") {
      w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]);
    } else if (Array.isArray(c)) c.forEach(walk);
  };
  (chart?.features || []).forEach((f) => walk(f?.geometry?.coordinates));
  if (!Number.isFinite(w)) return null;
  const px = Math.max(0.02, (e - w) * 0.03), py = Math.max(0.02, (n - s) * 0.03);
  return [w - px, s - py, e + px, n + py];
}

const onChart = (p) => !chartBox || (p.lon >= chartBox[0] && p.lon <= chartBox[2] && p.lat >= chartBox[1] && p.lat <= chartBox[3]);
const chartName = () => charts.find((c) => c.value === val("createChart"))?.label?.replace(/ \(built-in\)$/, "") || "chosen";
const NO_CHART = "builtin:none"; // "Base map only": no chart features, route anywhere

/** Warning (not an error) when a point is placed off the chosen chart. */
function offChartWarning() {
  const off = ["start", "dest"].filter((w) => points[w] && !onChart(points[w]));
  if (!off.length) return "";
  const what = off.length === 2 ? "Both points are" : off[0] === "start" ? "The start is" : "The destination is";
  return `${what} outside the ${chartName()} chart, so trainees will see only the base map there. Choose “Base map only” on the Basics step if that's intended.`;
}

function setPoint(which, p) {
  points[which] = p;
  placeMarker(which);
  const prefix = which === "start" ? "createStart" : "createDest";
  if (p) {
    $(`${prefix}Lat`).value = fmt(p.lat, true);
    $(`${prefix}Lon`).value = fmt(p.lon, false);
  }
  updateRouteLine();
  refresh();
}

function startPicking(which) {
  pickTarget = which;
  document.body.classList.add("create-picking");
  refresh();
}

function stopPicking() {
  pickTarget = null;
  document.body.classList.remove("create-picking");
}

function onMapClick(e) {
  if (!pickTarget || $("welcomeCreateView")?.hidden || step !== 2) return;
  const which = pickTarget;
  const p = { lat: e.lngLat.lat, lon: e.lngLat.lng };
  stopPicking();
  setPoint(which, p);
  // guided flow: after the start, go straight to the destination
  if (which === "start" && !points.dest) startPicking("dest");
  else refresh();
}

function parseTyped(which) {
  const prefix = which === "start" ? "createStart" : "createDest";
  const lat = parseCoordinateComponent(val(`${prefix}Lat`), true);
  const lon = parseCoordinateComponent(val(`${prefix}Lon`), false);
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    setStatus("");
    setPoint(which, { lat, lon });
  } else {
    setStatus("That position wasn't recognised. Use e.g. 36° 05.6' N and 005° 12.0' W, or decimals.");
  }
}

function routeMetrics() {
  if (!points.start || !points.dest) return null;
  const a = [points.start.lon, points.start.lat];
  const b = [points.dest.lon, points.dest.lat];
  const dist = calculateDistanceNM(a, b);
  const course = Math.round(calculateBearing(a, b)) % 360;
  const speed = num("createSpeed", 10);
  const minutes = Math.round((dist / speed) * 60);
  return { dist, course, minutes };
}

// ---------------------------------------------------------------------------
// Suggestions: safety depth, instructions, review
// ---------------------------------------------------------------------------

function suggestedSafetyDepth() {
  const draft = num("createDraft", 7.5);
  return Math.ceil((draft + Math.max(1, draft * 0.15)) * 10) / 10; // draft + 15% UKC (min 1 m)
}

function generateInstructions() {
  const m = routeMetrics();
  const lines = [
    `Plan a safe passage for ${val("createVesselName") || "the vessel"} from ${val("createStartName") || "the initial position"} (${points.start ? fmtPoint(points.start) : "—"}) to ${val("createDestName") || "the destination"} (${points.dest ? fmtPoint(points.dest) : "—"}) at ${num("createSpeed", 10)} knots, departing ${val("createDeparture") || "08:00"}H.`,
    `Keep the planned track in water deeper than the ${num("createSafetyDepth", 10)} m safety depth and within ±${num("createDefaultXte", 0.25)} NM cross-track limits (never more than ${num("createMaxXte", 0.5)} NM).`,
    m ? `The direct distance is ${m.dist.toFixed(1)} NM; plan waypoints around any dangers and traffic schemes on the way.` : "",
    `Submit your passage plan within ${num("createDuration", 60)} minutes.`,
  ].filter(Boolean);
  $("createInstructions").value = lines.join("\n");
  $("createInstructions").dataset.edited = "";
}

/** The "Charts required" answer from the Rules step, or null when no charts are entered. */
function chartsRequiredFromForm() {
  return normalizeChartsRequired({ charts: $("createChartsRequired")?.value || "", points: num("createChartPoints", 10) });
}

function renderReview() {
  const m = routeMetrics();
  const chart = charts.find((c) => c.value === val("createChart"));
  const rubric = rubrics.find((r) => r.value === val("createRubric"));
  const rows = [
    ["Title", val("createTitle") || "—"],
    ["Exam ID", val("createExamId") || slug(val("createTitle")) || "—"],
    ["Chart", chart?.label || "—"],
    ["Route", m ? `${m.dist.toFixed(1)} NM · course ${String(m.course).padStart(3, "0")}°T` : "—"],
    ["Vessel", `${val("createVesselName") || "—"} · ${num("createDraft", 0)} m · ${num("createSpeed", 0)} kn`],
    ["Timing", `Departs ${val("createDeparture") || "08:00"}H · ${num("createDuration", 0)} min exam`],
    ["Safety", `${num("createSafetyDepth", 0)} m · XTE ${num("createDefaultXte", 0)} / ${num("createMaxXte", 0)} NM`],
    ["Rubric", rubric?.label || "—"],
    ["Charts required", (() => {
      const req = chartsRequiredFromForm();
      return req ? `${req.charts.length} chart${req.charts.length === 1 ? "" : "s"}, ${req.points} points` : "—";
    })()],
  ];
  $("createReview").innerHTML = rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join("");
}

// ---------------------------------------------------------------------------
// Step state
// ---------------------------------------------------------------------------

function stepProblem(n) {
  if (n === 1) {
    if (!val("createTitle")) return "Enter a title";
    if (!val("createChart")) return "Choose a chart";
  }
  if (n === 2) {
    if (!points.start) return "Place the start on the chart";
    if (!points.dest) return "Place the destination on the chart";
  }
  if (n === 3) {
    if (!val("createVesselName")) return "Enter the vessel name";
    if (!num("createDraft") || !num("createSpeed")) return "Enter draft and speed";
    if (!num("createDuration")) return "Set the exam time";
  }
  if (n === 4) {
    if (!num("createSafetyDepth")) return "Enter a safety depth";
    if (!num("createDefaultXte") || !num("createMaxXte")) return "Enter the XTE limits";
    if (num("createMaxXte") < num("createDefaultXte")) return "Max XTE must be at least the default";
    if (!val("createRubric")) return "Choose a rubric";
    if (!val("createInstructions")) return "Add instructions";
  }
  return "";
}

function refresh() {
  // steps header
  document.querySelectorAll("#createSteps li").forEach((li) => {
    const n = Number(li.dataset.step);
    li.classList.toggle("current", n === step);
    li.classList.toggle("done", n < step);
  });
  document.querySelectorAll("#welcomeCreateView .wizard-panel").forEach((p) => {
    p.hidden = Number(p.dataset.step) !== step;
  });

  // route step
  for (const which of ["start", "dest"]) {
    const coords = $(which === "start" ? "createStartCoords" : "createDestCoords");
    const p = points[which];
    coords.textContent = p ? fmtPoint(p) : pickTarget === which ? "Click the chart…" : "Not placed yet";
    coords.classList.toggle("is-empty", !p);
    const card = document.querySelector(`.point-card[data-point="${which}"]`);
    card?.classList.toggle("is-picking", pickTarget === which);
    const btn = card?.querySelector(".create-pick-btn");
    if (btn) btn.textContent = pickTarget === which ? "Cancel" : p ? "Move" : "Place";
  }
  const hint = $("createRouteHint");
  hint.classList.toggle("is-picking", Boolean(pickTarget));
  hint.innerHTML = pickTarget
    ? `Click the chart to place the <strong>${pickTarget === "start" ? "start" : "destination"}</strong>.`
    : points.start && points.dest
      ? "Both points placed. <strong>Drag the pins</strong> on the chart to fine-tune."
      : "Press <strong>Place</strong> and click the chart.";
  const warn = $("createRouteWarning");
  if (warn) {
    const w = offChartWarning();
    warn.hidden = !w;
    warn.textContent = w;
  }
  const m = routeMetrics();
  const summary = $("createRouteSummary");
  summary.hidden = !m;
  if (m) {
    $("createHeading").value = String(m.course);
    const h = Math.floor(m.minutes / 60);
    summary.innerHTML = `<div><span>Distance</span><strong>${m.dist.toFixed(1)} NM</strong></div>
      <div><span>Course</span><strong>${String(m.course).padStart(3, "0")}°T</strong></div>
      <div><span>At ${num("createSpeed", 10)} kn</span><strong>${h ? `${h}h ` : ""}${m.minutes % 60}m</strong></div>`;
  }

  // vessel step
  syncChips();
  $("createPassageHint").textContent = m
    ? `Exam time is the time to plan the route. The voyage itself is about ${Math.floor(m.minutes / 60) ? `${Math.floor(m.minutes / 60)}h ` : ""}${m.minutes % 60}m at ${num("createSpeed", 10)} kn.`
    : "Exam time is the time the trainee has to plan the route.";

  // rules step
  $("createSafetyHint").textContent = `Suggested ${suggestedSafetyDepth()} m (draft + 15% UKC)`;
  if (step === 4) renderReview();
  $("createExamIdPreview").textContent = val("createExamId") || slug(val("createTitle"));

  // footer
  const problem = stepProblem(step);
  $("createPrevBtn").disabled = step === 1;
  $("createNextBtn").hidden = step === STEPS;
  $("createSaveBtn").hidden = step !== STEPS;
  $("createNextBtn").disabled = Boolean(problem);
  $("createSaveBtn").disabled = Boolean(problem);
  $("createNeed").textContent = problem;
}

function goTo(n) {
  step = Math.min(STEPS, Math.max(1, n));
  setStatus("");
  if (step !== 2) stopPicking();
  if (step === 2) previewChart(val("createChart"));
  if (step === 2 && !points.start) startPicking("start");
  else if (step === 2 && !points.dest) startPicking("dest");
  if (step === 4) {
    if (!$("createSafetyDepth").dataset.edited) $("createSafetyDepth").value = String(suggestedSafetyDepth());
    if (!$("createInstructions").dataset.edited) generateInstructions();
  }
  refresh();
  document.querySelector("#welcomeCreateView .wizard-panel:not([hidden]) input, #welcomeCreateView .wizard-panel:not([hidden]) textarea")?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Build + save
// ---------------------------------------------------------------------------

async function buildPackage() {
  const title = val("createTitle");
  const examId = val("createExamId") || slug(title);
  const chart = await cb.getChart?.(val("createChart"));
  if (!chart) throw new Error("Choose a chart.");
  const rubric = await cb.getRubric?.(val("createRubric"));
  if (!rubric) throw new Error("Choose a rubric.");
  const heading = Number(val("createHeading"));
  const departure = /^\d{1,2}:\d{2}$/.test(val("createDeparture")) ? val("createDeparture") : "08:00";
  const safety = {
    safetyDepth: num("createSafetyDepth", 10),
    defaultXte: num("createDefaultXte", 0.25),
    maxAllowedXte: num("createMaxXte", 0.5),
    ukcEnabled: true,
  };
  const pkg = {
    examId,
    title,
    chartRegion: "custom",
    examDurationMinutes: Math.round(num("createDuration", 60)),
    departureTime: departure,
    instructions: val("createInstructions"),
    vessel: { name: val("createVesselName"), draft: num("createDraft", 7.5), serviceSpeed: num("createSpeed", 10) },
    initialCondition: {
      startPoint: {
        name: (val("createStartName") || "Initial position").toUpperCase(),
        lat: points.start.lat,
        lon: points.start.lon,
        ...(Number.isFinite(heading) && val("createHeading") !== "" ? { heading } : {}),
      },
      destinationPoint: { name: (val("createDestName") || "Destination").toUpperCase(), lat: points.dest.lat, lon: points.dest.lon },
      departureTime: departure,
      serviceSpeed: num("createSpeed", 10),
      ...safety,
    },
    safetyParameters: safety,
    rubricCriteria: rubric,
    chartData: chart,
  };
  const chartsRequired = chartsRequiredFromForm();
  if (chartsRequired) pkg.chartsRequired = chartsRequired;
  const check = validateAndParseLocalScenario(pkg);
  if (!check.ok) throw new Error(check.error);
  return pkg;
}

async function save() {
  const btn = $("createSaveBtn");
  try {
    btn.disabled = true;
    setStatus("");
    const pkg = await buildPackage();
    const item = await cb.save?.(pkg, `${pkg.examId.toLowerCase()}.json`);
    closeCreator({ savedId: item?.id, savedTitle: item?.title || pkg.title });
  } catch (err) {
    setStatus(err?.message || String(err));
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Open / close
// ---------------------------------------------------------------------------

function resetForm() {
  step = 1;
  chartBox = null;
  points = { start: null, dest: null };
  markers.start?.remove();
  markers.dest?.remove();
  for (const [id, v] of [
    ["createTitle", ""], ["createExamId", ""], ["createStartName", "Initial position"], ["createDestName", "Destination"],
    ["createStartLat", ""], ["createStartLon", ""], ["createDestLat", ""], ["createDestLon", ""], ["createHeading", ""],
    ["createVesselName", ""], ["createDraft", "7.5"], ["createSpeed", "10"], ["createDeparture", "08:00"], ["createDuration", "60"],
    ["createSafetyDepth", "10"], ["createDefaultXte", "0.25"], ["createMaxXte", "0.5"], ["createInstructions", ""],
    ["createChartsRequired", ""], ["createChartPoints", "10"],
  ]) {
    const el = $(id);
    if (el) {
      el.value = v;
      delete el.dataset.edited;
    }
  }
}

export async function openCreator() {
  if (typeof cb.canOpen === "function" && !cb.canOpen()) return false; // instructors only
  resetForm();
  $("welcomeScreen")?.classList.add("is-creating"); // side layout: the live map is needed for picking
  $("welcomeMainView").hidden = true;
  $("welcomeCreateView").hidden = false;
  setStatus("");
  const caption = $("welcomePreviewTitle");
  if (caption) caption.textContent = "New scenario";
  cb.onOpen?.();
  const [chartList, rubricList] = await Promise.all([cb.listCharts?.() || [], cb.listRubrics?.() || []]);
  charts = chartList.map((c) => ({
    ...c,
    sub:
      c.value === NO_CHART
        ? "No chart drawn · place the route anywhere on the map"
        : String(c.value).startsWith("lib:")
          ? "From your Library"
          : "Built-in chart",
  }));
  rubrics = rubricList.map((r) => ({ ...r, sub: String(r.value).startsWith("lib:") ? "From your Library" : "Built-in rubric" }));
  $("createChart").value = charts[0]?.value || "";
  $("createRubric").value = rubrics[0]?.value || "";
  renderChoices("createChartChoices", "createChart", charts, previewChart);
  renderChoices("createRubricChoices", "createRubric", rubrics);
  renderChips();
  if (charts[0]) previewChart(charts[0].value);
  refresh();
  $("createTitle")?.focus();
}

async function previewChart(value) {
  const chart = await cb.getChart?.(value);
  if (!chart) return;
  chartBox = bboxOf(chart);
  cb.previewChart?.(chart);
  refresh();
}

export function closeCreator({ savedId = null, savedTitle = "" } = {}) {
  stopPicking();
  markers.start?.remove();
  markers.dest?.remove();
  removeRouteLayer(cb.getMap?.());
  $("welcomeCreateView").hidden = true;
  $("welcomeMainView").hidden = false;
  $("welcomeScreen")?.classList.remove("is-creating");
  cb.onClose?.({ savedId, savedTitle });
}

/**
 * @param {object} callbacks
 *   getMap(), listCharts() -> [{value,label}], listRubrics() -> [{value,label}],
 *   getChart(value) -> FeatureCollection, getRubric(value) -> rubric,
 *   previewChart(chart), save(pkg, fileName) -> library item,
 *   onOpen(), onClose({ savedId, savedTitle }), canOpen() -> boolean (instructor password entered)
 */
export function wireScenarioCreator(callbacks = {}) {
  cb = callbacks;
  if (typeof document === "undefined" || !$("welcomeCreateView")) return;

  $("createBackBtn").addEventListener("click", () => {
    const started = val("createTitle") || points.start || points.dest || val("createVesselName");
    if (started && !window.confirm("Discard this new scenario?")) return;
    closeCreator();
  });
  $("createPrevBtn").addEventListener("click", () => goTo(step - 1));
  $("createNextBtn").addEventListener("click", () => goTo(step + 1));
  $("createSaveBtn").addEventListener("click", save);
  document.querySelectorAll("#createSteps li").forEach((li) =>
    li.addEventListener("click", () => {
      const n = Number(li.dataset.step);
      // jump back freely; forward only through completed steps
      for (let i = 1; i < n; i++) if (stepProblem(i)) return goTo(i);
      goTo(n);
    })
  );

  // live updates
  $("welcomeCreateView").addEventListener("input", (e) => {
    if (e.target.id === "createSafetyDepth" || e.target.id === "createInstructions") e.target.dataset.edited = "1";
    if (e.target.id === "createExamId") e.target.dataset.edited = e.target.value ? "1" : "";
    refresh();
  });
  $("createVesselPresets").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    const p = VESSEL_PRESETS[Number(chip.dataset.preset)];
    $("createDraft").value = String(p.draft);
    $("createSpeed").value = String(p.speed);
    refresh();
  });
  $("createDurationChips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    $("createDuration").value = chip.dataset.minutes;
    refresh();
  });
  $("createSafetySuggestBtn").addEventListener("click", () => {
    $("createSafetyDepth").value = String(suggestedSafetyDepth());
    delete $("createSafetyDepth").dataset.edited;
    refresh();
  });
  $("createGenerateBtn").addEventListener("click", () => {
    generateInstructions();
    refresh();
  });
  document.querySelectorAll(".create-pick-btn").forEach((b) =>
    b.addEventListener("click", () => {
      if (pickTarget === b.dataset.pick) stopPicking();
      else startPicking(b.dataset.pick);
      refresh();
    })
  );
  for (const which of ["start", "dest"]) {
    const prefix = which === "start" ? "createStart" : "createDest";
    [`${prefix}Lat`, `${prefix}Lon`].forEach((id) =>
      $(id).addEventListener("change", () => {
        if (val(`${prefix}Lat`) && val(`${prefix}Lon`)) parseTyped(which);
      })
    );
  }
  // Enter on the title moves on
  $("createTitle").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !stepProblem(1)) goTo(2);
  });

  const attachMap = () => {
    const map = cb.getMap?.();
    if (map) map.on("click", onMapClick);
    else setTimeout(attachMap, 300);
  };
  attachMap();
}
