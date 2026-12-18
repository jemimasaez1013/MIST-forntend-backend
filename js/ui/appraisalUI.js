/**
 * js/ui/appraisalUI.js
 * The Workspace "Appraisal" tab (stage 1 of the passage plan): the vessel and safety values from
 * the exercise, and a short form for what the trainee found out before plotting. It opens with
 * the exam timer, saves with the attempt as the trainee types, and locks when the route is submitted.
 */

import { State, escapeHtml, isRouteLocked, isExamNotStarted, getAuthoritativeSafetyConfig } from "../state.js";
import { APPRAISAL_SECTIONS, appraisalFilledCount, isSectionFilled, normalizeAppraisal } from "../appraisal.js";
import { saveActiveSession } from "../persistenceManager.js";
import { normalizeChartList, MAX_CHARTS } from "../chartsRequired.js";

const $ = (id) => document.getElementById(id);
let saveTimer = null;
let onTabHidden = null;
let chartRows = [""]; // the "Charts required" rows as typed (blanks kept while editing)

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (State.currentScenario?.isLoaded && !isRouteLocked(State)) saveActiveSession(State);
  }, 500);
}

function fmt(n, digits, unit) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? `${v.toFixed(digits)} ${unit}` : "—";
}

function renderSummary() {
  const box = $("appraisalSummary");
  if (!box) return;
  const cfg = getAuthoritativeSafetyConfig(State) || {};
  const v = State.vessel || {};
  const ukc = cfg.ukcEnabled ? (cfg.policy === "fixed" ? `${Number(cfg.fixedMarginMeters).toFixed(2)} m fixed` : `${cfg.requiredPercent}% of draft`) : "—";
  const items = [
    ["Vessel", v.name || "—"],
    ["Draft", fmt(v.draft || cfg.draft, 1, "m")],
    ["Speed", fmt(v.serviceSpeed, 1, "kn")],
    ["Departure", State.currentScenario?.departureTime || "—"],
    ["Safety depth", fmt(cfg.safetyDepth, 1, "m")],
    ["Max XTE", fmt(cfg.maxAllowedXte, 2, "NM")],
    ["UKC policy", ukc],
  ];
  box.innerHTML = items
    .map(([k, val]) => `<div class="appraisal-fact"><span>${escapeHtml(k)}</span><strong>${escapeHtml(val)}</strong></div>`)
    .join("");
}

function updateProgress() {
  const filled = appraisalFilledCount(State.appraisal);
  const total = APPRAISAL_SECTIONS.length;
  const badge = $("appraisalBadge");
  if (badge) {
    badge.textContent = `${filled}/${total}`;
    badge.classList.toggle("done", filled === total);
  }
  const bar = $("appraisalProgressBar");
  if (bar) bar.style.width = `${Math.round((filled / total) * 100)}%`;
  const text = $("appraisalProgressText");
  if (text) text.textContent = `${filled} of ${total} sections filled in`;
  for (const s of APPRAISAL_SECTIONS) {
    $(`appraisalItem-${s.key}`)?.classList.toggle("is-filled", isSectionFilled(State.appraisal?.sections?.[s.key]));
  }
}

function chartsLocked() {
  return isRouteLocked(State) || isExamNotStarted(State);
}

/** The chart rows; only redrawn when the trainee is not typing in them. */
function renderChartRows(focusIndex = null) {
  const list = $("appraisalChartList");
  if (!list) return;
  const off = chartsLocked() ? " disabled" : "";
  list.innerHTML = chartRows
    .map((c, i) => `<div class="appraisal-chart-row">
      <input type="text" class="form-input appraisal-chart-input" data-chart="${i}" maxlength="20"
        value="${escapeHtml(c)}" placeholder="e.g. BA 3833" aria-label="Chart number ${i + 1}"${off} />
      <button type="button" class="appraisal-chart-remove" data-remove="${i}" aria-label="Remove chart"${off}>&times;</button>
    </div>`)
    .join("");
  const add = $("appraisalAddChart");
  if (add) add.disabled = Boolean(off) || chartRows.length >= MAX_CHARTS;
  if (focusIndex !== null) list.querySelector(`[data-chart="${focusIndex}"]`)?.focus();
}

function saveChartRows() {
  if (chartsLocked()) return;
  State.appraisal = normalizeAppraisal(State.appraisal);
  State.appraisal.charts = normalizeChartList(chartRows);
  State.appraisal.updatedAtMs = Date.now();
  saveSoon();
}

/** "Charts required" (only for exercises with a chart list): one chart number per row. */
function buildChartsBlock(host) {
  const box = document.createElement("div");
  box.className = "appraisal-item appraisal-charts";
  box.id = "appraisalChartsBlock";
  box.hidden = true;
  box.innerHTML = `<div class="appraisal-label"><span>Charts required</span></div>
    <p class="appraisal-hint">List the chart numbers you need for this passage, one per row.</p>
    <div class="appraisal-chart-list" id="appraisalChartList"></div>
    <button type="button" class="link-btn appraisal-chart-add" id="appraisalAddChart">+ Add chart</button>`;
  host.before(box);
  box.addEventListener("input", (e) => {
    const i = Number(e.target?.dataset?.chart);
    if (!Number.isInteger(i) || chartsLocked()) return;
    chartRows[i] = e.target.value;
    saveChartRows();
  });
  box.addEventListener("click", (e) => {
    if (chartsLocked()) return;
    if (e.target.closest("#appraisalAddChart")) {
      if (chartRows.length >= MAX_CHARTS) return;
      chartRows.push("");
      renderChartRows(chartRows.length - 1);
      return;
    }
    const rm = e.target.closest("[data-remove]");
    if (!rm) return;
    chartRows.splice(Number(rm.dataset.remove), 1);
    if (!chartRows.length) chartRows = [""];
    renderChartRows();
    saveChartRows();
  });
}

function syncChartsBlock() {
  const box = $("appraisalChartsBlock");
  if (!box) return;
  box.hidden = !State.currentScenario?.chartsRequired;
  if (box.hidden || box.contains(document.activeElement)) return;
  const saved = State.appraisal?.charts || [];
  // keep the rows as typed while they say the same thing (a blank row being filled in, say)
  const same = normalizeChartList(chartRows).join("|") === saved.join("|");
  if (!same) chartRows = saved.length ? [...saved] : [""];
  renderChartRows();
}

/** Builds the form once (the values come from State in syncAppraisalUI). */
function buildForm() {
  const host = $("appraisalSections");
  if (!host || host.dataset.built) return;
  host.dataset.built = "1";
  buildChartsBlock(host);
  host.innerHTML = APPRAISAL_SECTIONS.map(
    (s, i) => `<div class="appraisal-item" id="appraisalItem-${s.key}">
      <label class="appraisal-label" for="appraisalInput-${s.key}">
        <span class="appraisal-num" aria-hidden="true">${i + 1}</span>
        <span>${escapeHtml(s.label)}</span>
        <span class="appraisal-tick" aria-hidden="true">&#10003;</span>
      </label>
      <p class="appraisal-hint" id="appraisalHint-${s.key}">${escapeHtml(s.hint)}</p>
      <textarea id="appraisalInput-${s.key}" class="form-input appraisal-input" rows="2" maxlength="2000"
        data-key="${s.key}" placeholder="${escapeHtml(s.placeholder)}" aria-describedby="appraisalHint-${s.key}"></textarea>
    </div>`
  ).join("");
  host.addEventListener("input", (e) => {
    const key = e.target?.dataset?.key;
    if (!key || isRouteLocked(State) || isExamNotStarted(State)) return;
    State.appraisal = normalizeAppraisal(State.appraisal);
    State.appraisal.sections[key] = e.target.value;
    State.appraisal.updatedAtMs = Date.now();
    updateProgress();
    saveSoon();
  });
}

/** Shows State.appraisal and the right state (waiting for the exam / open / locked). */
export function syncAppraisalUI() {
  if (typeof document === "undefined") return;
  const tab = document.querySelector('.drawer-tab[data-tab="appraisal"]');
  const inScenario = Boolean(State.currentScenario?.isLoaded);
  if (tab) {
    tab.hidden = !inScenario;
    // free plotting has no appraisal: leave the tab if it was open
    if (!inScenario && tab.classList.contains("active")) onTabHidden?.();
  }
  if (!$("appraisalSections")) return;
  buildForm();
  State.appraisal = normalizeAppraisal(State.appraisal);
  const locked = isRouteLocked(State);
  const waiting = isExamNotStarted(State);
  for (const s of APPRAISAL_SECTIONS) {
    const el = $(`appraisalInput-${s.key}`);
    if (!el) continue;
    if (document.activeElement !== el) el.value = State.appraisal.sections[s.key] || "";
    el.disabled = locked || waiting;
  }
  const status = $("appraisalStatus");
  if (status) {
    status.textContent = locked
      ? "Submitted: your appraisal is locked with your route."
      : waiting
        ? "The appraisal opens when you press Start exam."
        : "Saved automatically as you type.";
    status.dataset.state = locked ? "locked" : waiting ? "waiting" : "open";
  }
  renderSummary();
  updateProgress();
  syncChartsBlock();
}

/** @param {{ onTabHidden?: () => void }} opts  called when the tab disappears while it is open */
export function wireAppraisal(opts = {}) {
  onTabHidden = opts.onTabHidden || null;
  if (typeof document === "undefined") return;
  buildForm();
  syncAppraisalUI();
}
