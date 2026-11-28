/**
 * js/ui/scenarioCreatorUI.js
 * Instructor "Create scenario" form shown inside the welcome card (#welcomeCreateView).
 * Builds a MIST scenario package (same format as imported .json scenarios), validates it
 * with the app's own validator, and saves it to the JSON Library. Start and destination
 * can be typed (decimal or DDM) or picked on the live map beside the card.
 */

import { escapeHtml } from "../state.js";
import { parseCoordinateComponent } from "../scheduleManager.js";
import { validateAndParseLocalScenario } from "../scenarioManager.js";

let cb = {};
let pickTarget = null; // 'start' | 'dest'
const markers = { start: null, dest: null };

const $ = (id) => document.getElementById(id);
const val = (id) => ($(id)?.value || "").trim();

function setStatus(msg, type = "error") {
  const el = $("createStatus");
  if (!el) return;
  el.hidden = !msg;
  el.className = `welcome-error${type === "ok" ? " is-ok" : ""}`;
  el.textContent = msg || "";
}

function slug(text) {
  return String(text || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function parsePoint(prefix) {
  const lat = parseCoordinateComponent(val(`${prefix}Lat`), true);
  const lon = parseCoordinateComponent(val(`${prefix}Lon`), false);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

function fmt(v, isLat) {
  const hemi = isLat ? (v >= 0 ? "N" : "S") : v >= 0 ? "E" : "W";
  const a = Math.abs(v);
  const d = Math.floor(a);
  const m = (a - d) * 60;
  return `${String(d).padStart(isLat ? 2 : 3, "0")}° ${m.toFixed(3).padStart(6, "0")}' ${hemi}`;
}

// ---------------------------------------------------------------------------
// Map picking + markers
// ---------------------------------------------------------------------------

function placeMarker(which, lngLat) {
  const map = cb.getMap?.();
  const mgl = window.maplibregl;
  if (!map || !mgl) return;
  if (!markers[which]) {
    const el = document.createElement("div");
    el.className = `create-pin create-pin-${which}`;
    el.title = which === "start" ? "Start" : "Destination";
    markers[which] = new mgl.Marker({ element: el, anchor: "bottom" });
  }
  markers[which].setLngLat(lngLat).addTo(map);
}

function syncMarkersFromInputs() {
  for (const which of ["start", "dest"]) {
    const p = parsePoint(which === "start" ? "createStart" : "createDest");
    if (p) placeMarker(which, [p.lon, p.lat]);
    else markers[which]?.remove();
  }
}

function stopPicking() {
  pickTarget = null;
  document.body.classList.remove("create-picking");
  document.querySelectorAll(".create-pick-btn").forEach((b) => b.classList.remove("active"));
}

function startPicking(which) {
  const map = cb.getMap?.();
  if (!map) return;
  pickTarget = which;
  document.body.classList.add("create-picking");
  document.querySelectorAll(".create-pick-btn").forEach((b) => b.classList.toggle("active", b.dataset.pick === which));
  setStatus(`Click the chart to set the ${which === "start" ? "start position" : "destination"}.`, "ok");
}

function onMapClick(e) {
  if (!pickTarget) return;
  const prefix = pickTarget === "start" ? "createStart" : "createDest";
  $(`${prefix}Lat`).value = fmt(e.lngLat.lat, true);
  $(`${prefix}Lon`).value = fmt(e.lngLat.lng, false);
  placeMarker(pickTarget, [e.lngLat.lng, e.lngLat.lat]);
  setStatus("");
  stopPicking();
}

// ---------------------------------------------------------------------------
// Charts / rubrics
// ---------------------------------------------------------------------------

async function fillSelect(id, items) {
  const sel = $(id);
  if (!sel) return;
  sel.innerHTML = items.map((it) => `<option value="${escapeHtml(it.value)}">${escapeHtml(it.label)}</option>`).join("");
}

async function onChartChange() {
  const chart = await cb.getChart?.(val("createChart"));
  if (chart) cb.previewChart?.(chart, $("createChart").selectedOptions[0]?.textContent || "");
}

// ---------------------------------------------------------------------------
// Build + save
// ---------------------------------------------------------------------------

async function buildPackage() {
  const title = val("createTitle");
  const examId = val("createExamId") || slug(title);
  const start = parsePoint("createStart");
  const dest = parsePoint("createDest");
  const problems = [];
  if (!title) problems.push("a title");
  if (!start) problems.push("a valid start position");
  if (!dest) problems.push("a valid destination");
  if (!val("createVesselName")) problems.push("the vessel name");
  if (problems.length) throw new Error(`Please enter ${problems.join(", ")}.`);

  const chart = await cb.getChart?.(val("createChart"));
  if (!chart) throw new Error("Choose a chart.");
  const rubric = await cb.getRubric?.(val("createRubric"));
  if (!rubric) throw new Error("Choose a rubric.");

  const num = (id, fallback) => {
    const n = Number(val(id));
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const heading = val("createHeading") === "" ? null : Number(val("createHeading"));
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
    vessel: {
      name: val("createVesselName"),
      draft: num("createDraft", 7.5),
      serviceSpeed: num("createSpeed", 10),
    },
    initialCondition: {
      startPoint: {
        name: val("createStartName") || "INITIAL POSITION",
        lat: start.lat,
        lon: start.lon,
        ...(Number.isFinite(heading) ? { heading } : {}),
      },
      destinationPoint: { name: val("createDestName") || "DESTINATION", lat: dest.lat, lon: dest.lon },
      departureTime: departure,
      serviceSpeed: num("createSpeed", 10),
      ...safety,
    },
    safetyParameters: safety,
    rubricCriteria: rubric,
    chartData: chart,
  };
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
    setStatus(`Saved “${item?.title || pkg.title}” to the JSON Library.`, "ok");
    closeCreator({ savedId: item?.id });
  } catch (err) {
    setStatus(err?.message || String(err));
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

export async function openCreator() {
  $("welcomeMainView").hidden = true;
  $("welcomeCreateView").hidden = false;
  setStatus("");
  const caption = $("welcomePreviewTitle");
  if (caption) caption.textContent = "New scenario · pick the start and destination on the chart";
  cb.onOpen?.();
  const [charts, rubrics] = await Promise.all([cb.listCharts?.() || [], cb.listRubrics?.() || []]);
  await fillSelect("createChart", charts);
  await fillSelect("createRubric", rubrics);
  if (charts.length) onChartChange();
  syncMarkersFromInputs();
  $("createTitle")?.focus();
}

export function closeCreator({ savedId = null } = {}) {
  stopPicking();
  markers.start?.remove();
  markers.dest?.remove();
  $("welcomeCreateView").hidden = true;
  $("welcomeMainView").hidden = false;
  cb.onClose?.({ savedId });
}

/**
 * @param {object} callbacks
 *   getMap(), listCharts() -> [{value,label}], listRubrics() -> [{value,label}],
 *   getChart(value) -> FeatureCollection, getRubric(value) -> rubric,
 *   previewChart(chart, label), save(pkg, fileName) -> library item,
 *   onOpen(), onClose({ savedId })
 */
export function wireScenarioCreator(callbacks = {}) {
  cb = callbacks;
  if (typeof document === "undefined" || !$("welcomeCreateView")) return;
  $("welcomeCreateBtn")?.addEventListener("click", openCreator);
  $("createBackBtn")?.addEventListener("click", () => closeCreator());
  $("createSaveBtn")?.addEventListener("click", save);
  $("createChart")?.addEventListener("change", onChartChange);
  $("createTitle")?.addEventListener("input", () => {
    const id = $("createExamId");
    if (id && !id.dataset.edited) id.value = slug(val("createTitle"));
  });
  $("createExamId")?.addEventListener("input", (e) => {
    e.target.dataset.edited = e.target.value ? "1" : "";
  });
  document.querySelectorAll(".create-pick-btn").forEach((b) =>
    b.addEventListener("click", () => (pickTarget === b.dataset.pick ? stopPicking() : startPicking(b.dataset.pick)))
  );
  ["createStartLat", "createStartLon", "createDestLat", "createDestLon"].forEach((id) =>
    $(id)?.addEventListener("change", syncMarkersFromInputs)
  );
  const attachMap = () => {
    const map = cb.getMap?.();
    if (map) map.on("click", onMapClick);
    else setTimeout(attachMap, 300);
  };
  attachMap();
}
