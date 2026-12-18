/**
 * js/appraisal.js
 * The passage appraisal (IMO A.893(21), stage 1): what the trainee found out before plotting.
 * Plain data helpers only (no DOM), shared by the Appraisal tab, saving, scoring and the report.
 */

import { normalizeChartList } from "./chartsRequired.js";

/** The appraisal sections, in the order they are shown and printed. */
export const APPRAISAL_SECTIONS = [
  {
    key: "charts",
    label: "Charts & publications",
    hint: "Charts and ENC cells, and publications used (pilot books, tide tables, lists of lights).",
    placeholder: "e.g. ENC cells and their edition, pilot book, tide tables, list of lights",
  },
  {
    key: "hazards",
    label: "Navigational hazards",
    hint: "Shoals, rocks, wrecks and obstructions near the route, and the safety contour.",
    placeholder: "e.g. shoals and wrecks near the track, safety contour, areas to avoid",
  },
  {
    key: "tides",
    label: "Tides & currents",
    hint: "Height of tide, tidal streams and currents that affect UKC or set the ship off track.",
    placeholder: "e.g. time and height of high water, direction and rate of the stream",
  },
  {
    key: "weather",
    label: "Weather & visibility",
    hint: "Wind, sea state, fog or restricted visibility expected for the passage.",
    placeholder: "e.g. forecast wind and sea, risk of fog",
  },
  {
    key: "traffic",
    label: "Traffic, VTS & pilotage",
    hint: "Traffic separation, VTS reporting points and channels, pilot boarding, local rules.",
    placeholder: "e.g. VTS name and channel, reporting points, pilot boarding place",
  },
  {
    key: "warnings",
    label: "Navigational warnings",
    hint: "NAVTEX, Notices to Mariners and local warnings in force.",
    placeholder: "e.g. buoys off station, works or exercises in the area",
  },
  {
    key: "contingency",
    label: "Contingency plan",
    hint: "Abort points, emergency anchorages and what to do if a system fails.",
    placeholder: "e.g. abort point, point of no return, emergency anchorage",
  },
];

/** A section counts as filled once it has at least this many characters (not just "-"). */
export const APPRAISAL_MIN_CHARS = 3;
const MAX_CHARS = 2000;

export function createEmptyAppraisal() {
  return {
    sections: Object.fromEntries(APPRAISAL_SECTIONS.map((s) => [s.key, ""])),
    charts: [], // "Charts required": chart numbers the trainee listed (scored when the exercise has a list)
    updatedAtMs: null,
  };
}

/** A saved or imported appraisal, made safe: only known sections, strings, bounded length. */
export function normalizeAppraisal(raw) {
  const out = createEmptyAppraisal();
  const src = raw && typeof raw === "object" ? raw.sections || {} : {};
  for (const s of APPRAISAL_SECTIONS) {
    const v = src[s.key];
    out.sections[s.key] = typeof v === "string" ? v.slice(0, MAX_CHARS) : "";
  }
  out.charts = normalizeChartList(raw?.charts);
  const t = Number(raw?.updatedAtMs);
  out.updatedAtMs = Number.isFinite(t) && t > 0 ? t : null;
  return out;
}

export function isSectionFilled(text) {
  return String(text || "").trim().length >= APPRAISAL_MIN_CHARS;
}

/** How many sections have been filled in. */
export function appraisalFilledCount(appraisal) {
  const a = normalizeAppraisal(appraisal);
  return APPRAISAL_SECTIONS.filter((s) => isSectionFilled(a.sections[s.key])).length;
}

export function isAppraisalEmpty(appraisal) {
  return appraisalFilledCount(appraisal) === 0;
}
