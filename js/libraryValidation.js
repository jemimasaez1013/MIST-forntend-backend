/**
 * js/libraryValidation.js
 * Shared (browser + Node server) validation for JSON Library items.
 * Kinds: "scenarios" (MIST local scenario package), "rubrics", "charts" (GeoJSON).
 */

import { validateAndParseLocalScenario } from "./scenarioManager.js";

export const LIBRARY_KINDS = ["scenarios", "rubrics", "charts"];
export const LIBRARY_MAX_BYTES = 15 * 1024 * 1024; // per item

export const LIBRARY_KIND_LABELS = {
  scenarios: "Scenario",
  rubrics: "Rubric",
  charts: "Chart",
};

export function isLibraryKind(kind) {
  return LIBRARY_KINDS.includes(kind);
}

function isFeatureCollection(obj) {
  return Boolean(
    obj &&
      typeof obj === "object" &&
      !Array.isArray(obj) &&
      obj.type === "FeatureCollection" &&
      Array.isArray(obj.features) &&
      obj.features.every(
        (f) => f && typeof f === "object" && f.type === "Feature" && f.geometry
      )
  );
}

/**
 * Validates parsed JSON content for a library kind.
 * Returns { ok: true, title, summary } or { ok: false, error }.
 * `fallbackName` (e.g. the uploaded file name) is used when content has no title.
 */
export function validateLibraryContent(kind, content, fallbackName = "") {
  if (!isLibraryKind(kind)) {
    return { ok: false, error: `Unknown library kind "${kind}".` };
  }
  const baseName = String(fallbackName || "")
    .replace(/\.(geo)?json$/i, "")
    .trim();

  if (kind === "scenarios") {
    const res = validateAndParseLocalScenario(content);
    if (!res.ok) return { ok: false, error: res.error };
    const chartCount = res.embeddedChartData?.features?.length || 0;
    return {
      ok: true,
      title: res.scenario.title || res.scenario.scenarioId || baseName || "Untitled scenario",
      summary: `${res.scenario.scenarioId} · ${res.rubric.criteria.length} rubric criteria${
        chartCount ? ` · ${chartCount} chart features` : ""
      }`,
    };
  }

  if (kind === "rubrics") {
    if (!content || typeof content !== "object" || Array.isArray(content)) {
      return { ok: false, error: "Invalid rubric: JSON root must be an object." };
    }
    if (!Array.isArray(content.criteria) || content.criteria.length === 0) {
      return { ok: false, error: 'Invalid rubric: missing a non-empty "criteria" array.' };
    }
    const bad = content.criteria.findIndex(
      (c) => !c || typeof c !== "object" || Array.isArray(c)
    );
    if (bad >= 0) {
      return { ok: false, error: `Invalid rubric: criterion #${bad + 1} is not an object.` };
    }
    return {
      ok: true,
      title: String(content.title || baseName || "Untitled rubric"),
      summary: `${content.criteria.length} criteria · ${content.evaluationMode || "deduction"} · max ${
        content.maxScore || 100
      }`,
    };
  }

  // charts
  if (!isFeatureCollection(content)) {
    return {
      ok: false,
      error: "Invalid chart: expected a GeoJSON FeatureCollection with valid Feature geometries.",
    };
  }
  const name =
    (typeof content.name === "string" && content.name.trim()) ||
    (typeof content.properties?.name === "string" && content.properties.name.trim()) ||
    baseName ||
    "Untitled chart";
  return {
    ok: true,
    title: name,
    summary: `${content.features.length} features`,
  };
}
