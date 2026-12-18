/**
 * js/chartsRequired.js
 * "Charts required" (passage appraisal): the trainee lists the chart numbers the passage needs and
 * the exercise holds the correct list. Plain helpers only (no DOM): matching, cleaning and scoring.
 *
 * Matching ignores case, spaces, dots and dashes. "BA 3833", "BA3833" and "3833" are the same
 * chart; "NP 3833" and "BA 3833" are not (two agencies). Extra charts are never penalised.
 */

export const DEFAULT_CHART_POINTS = 10;
export const MAX_CHARTS = 30;
const MAX_CHART_CHARS = 20;

/** "ba-3833" -> { prefix: "BA", number: "3833" }; null when there is nothing to compare. */
export function chartKey(text) {
  const clean = String(text ?? "").toUpperCase().replace(/[\s.\-]/g, "");
  if (!clean) return null;
  const m = clean.match(/^([A-Z]*)(.*)$/);
  const prefix = m[1];
  const number = m[2];
  // A name with no number part ("BA") compares as a whole
  return number ? { prefix, number } : { prefix: "", number: prefix };
}

export function sameChart(a, b) {
  const x = chartKey(a);
  const y = chartKey(b);
  if (!x || !y || x.number !== y.number) return false;
  return x.prefix === y.prefix || !x.prefix || !y.prefix;
}

/** A list (array, or text with commas/new lines) made safe: trimmed, no blanks, no repeats. */
export function normalizeChartList(raw) {
  const items = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,\n;]/) : [];
  const out = [];
  for (const item of items) {
    if (typeof item !== "string" && typeof item !== "number") continue;
    const text = String(item).trim().replace(/\s+/g, " ").toUpperCase().slice(0, MAX_CHART_CHARS);
    if (!chartKey(text) || out.some((c) => sameChart(c, text))) continue;
    out.push(text);
    if (out.length >= MAX_CHARTS) break;
  }
  return out;
}

/** The exercise's answer: { charts, points } or null when it has no chart list. */
export function normalizeChartsRequired(raw) {
  const src = Array.isArray(raw) ? { charts: raw } : raw && typeof raw === "object" ? raw : null;
  if (!src) return null;
  const charts = normalizeChartList(src.charts);
  if (!charts.length) return null;
  const p = Number(src.points);
  const points = Number.isInteger(p) && p >= 1 && p <= 100 ? p : DEFAULT_CHART_POINTS;
  return { charts, points };
}

/** Which required charts the trainee listed, which are missing, and the points earned. */
export function scoreChartsRequired(listed, required) {
  const req = normalizeChartsRequired(required);
  if (!req) return { matched: [], missing: [], total: 0, awarded: 0 };
  const mine = normalizeChartList(listed);
  const matched = req.charts.filter((c) => mine.some((m) => sameChart(m, c)));
  const missing = req.charts.filter((c) => !matched.includes(c));
  const total = req.charts.length;
  return { matched, missing, total, awarded: Math.round((req.points * matched.length) / total) };
}
