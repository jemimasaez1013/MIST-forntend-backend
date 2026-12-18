/**
 * js/evaluationEngine.js
 * Pure, DOM-independent, scenario-driven evaluation and scoring engine.
 * Supports declarative scenario rules (waypoint proximity, landmark bearing, TSS lane course,
 * outcome summary, time window) as well as deduction-based rubrics and raw findings mode.
 */

import { APPRAISAL_SECTIONS, appraisalFilledCount } from "./appraisal.js";
import { normalizeChartsRequired, scoreChartsRequired } from "./chartsRequired.js";

/**
 * "Charts required": the exercise's chart list against the charts the trainee listed in the
 * appraisal. Null when the exercise has no list (the score is then exactly as before).
 */
function chartsRequiredResult(scenario, appraisal) {
  const req = normalizeChartsRequired(scenario?.chartsRequired);
  if (!req) return null;
  const r = scoreChartsRequired(appraisal?.charts || [], req);
  const measured = r.missing.length === 0
    ? `All ${r.total} charts listed`
    : `${r.matched.length} of ${r.total} charts listed. Missing: ${r.missing.join(", ")}`;
  const level = r.missing.length === 0 ? "all" : r.matched.length === 0 ? "none" : "some";
  return { points: req.points, awarded: r.awarded, measured, level };
}
import {
  turf,
  calculateBearing,
  calculateDistanceNM,
  formatElapsedDuration,
} from "./state.js";

// turf 7.1 (the browser and Electron bundle) otherwise reports a polygon's own self-touching
// vertices as crossings, e.g. a false "landmass collision" for legs in open water near Gibraltar.
// (Newer turf, as used by the Node tests, ignores them by default.)
const NO_SELF = { ignoreSelfIntersections: true };

function signedAngleDiff(actualDeg, targetDeg) {
  return ((actualDeg - targetDeg + 540) % 360) - 180;
}

/**
 * Backward-compatible rule hydration for imported legacy scenario JSONs whose
 * rubric criteria specify checkIds without inline `rule` descriptors.
 * Driven purely by criterion structure, never hardcoded to scenario IDs.
 */
const LEGACY_RULE_DEFAULTS = {
  wp1_initial_position: {
    type: "waypoint_proximity",
    waypointIndex: 0,
    targetSource: "startPoint",
    targetLabel: "Initial Position",
    validationCheckId: "start_dest_proximity",
    validationCheckIndex: 1,
    tiers: [
      { maxNM: 0.05, inclusive: true, points: 10, status: "PASS" },
      { maxNM: 0.5, inclusive: false, points: 5, status: "PARTIAL" },
    ],
    fallbackPoints: 3,
    fallbackStatus: "DEVIATION",
  },
  wp2_tss_entrance: {
    type: "waypoint_proximity",
    waypointIndex: 1,
    targetSource: "landmark",
    landmarkId: "tss-entrance",
    landmarkPattern: "TSS Entrance",
    targetLabel: "Westbound TSS Entrance",
    validationCheckId: "required_waypoints",
    validationCheckIndex: 2,
    approachConstraint: {
      mode: "east_of_target",
      lonTolerance: 0.0002,
      violationPoints: 3,
      violationStatus: "PAST_GATE",
    },
    tiers: [
      { maxNM: 0.5, inclusive: false, points: 10, status: "PASS" },
      { maxNM: 1.0, inclusive: true, points: 5, status: "PARTIAL" },
    ],
    fallbackPoints: 3,
    fallbackStatus: "DEVIATION",
  },
  wp3_tarifa_bearing: {
    type: "waypoint_bearing_to_landmark",
    waypointIndex: 2,
    landmarkId: "isla-tarifa-light",
    landmarkPattern: "Tarifa",
    targetLabel: "Isla de Tarifa Light",
    validationCheckId: "required_waypoints",
    validationCheckIndex: 2,
    targetBearing: 343,
    toleranceDeg: 1.0,
    fullPoints: 10,
    abovePoints: 5,
    belowPoints: 3,
  },
  wp3_tss_leg_course: {
    type: "leg_course_in_lane",
    startWaypointIndex: 2,
    endWaypointIndex: 3,
    laneType: "WESTBOUND",
    laneFlowDir: 270,
    laneLabel: "Westbound TSS Lane (270°T)",
    validationCheckId: "restricted_tss",
    validationCheckIndex: 7,
    targetCourse: 270,
    toleranceDeg: 1.0,
    fullPoints: 15,
    abovePoints: 10,
    belowPoints: 5,
    outsideLanePoints: 5,
  },
  achievement_of_outcome: {
    type: "outcome_summary",
    minWaypoints: 4,
    requireAllPriorCriteriaFull: true,
    fullPoints: 20,
    partialPoints: 15,
    failPoints: 10,
  },
  allotted_time: {
    type: "time_window",
    graceSecs: 60,
    onTimePoints: 20,
    gracePoints: 15,
    overtimePoints: 10,
  },
};

function resolveCriterionRule(criterion) {
  if (!criterion || typeof criterion !== "object") return null;
  if (criterion.rule && typeof criterion.rule === "object") {
    return criterion.rule;
  }
  return LEGACY_RULE_DEFAULTS[criterion.checkId] || null;
}

function resolveTargetCoordinate(rule, scenario) {
  if (!rule) return null;
  if (rule.targetCoord && isFinite(rule.targetCoord.lat) && isFinite(rule.targetCoord.lon)) {
    return {
      name: rule.targetLabel || rule.targetCoord.name || "Target Position",
      lat: Number(rule.targetCoord.lat),
      lon: Number(rule.targetCoord.lon),
    };
  }
  if (rule.targetSource === "startPoint" && scenario?.passageBounds?.startPoint) {
    return scenario.passageBounds.startPoint;
  }
  if (rule.targetSource === "destinationPoint" && scenario?.passageBounds?.destinationPoint) {
    return scenario.passageBounds.destinationPoint;
  }
  const landmarks = Array.isArray(scenario?.referenceLandmarks)
    ? scenario.referenceLandmarks
    : [];
  const matched = landmarks.find((lm) => {
    if (rule.landmarkId && lm.id === rule.landmarkId) return true;
    if (rule.landmarkPattern) {
      return new RegExp(rule.landmarkPattern, "i").test(String(lm.name || ""));
    }
    return false;
  });
  if (matched) return matched;

  const reqs = Array.isArray(scenario?.requiredWaypoints)
    ? scenario.requiredWaypoints
    : [];
  const reqMatch = reqs.find((rw) =>
    rule.landmarkPattern
      ? new RegExp(rule.landmarkPattern, "i").test(String(rw.name || ""))
      : false
  );
  return reqMatch || null;
}

function lineIntersectsPolygonFallback(p1, p2, feature) {
  try {
    if (typeof turf.booleanIntersects === "function") {
      return turf.booleanIntersects(turf.lineString([p1, p2]), feature, NO_SELF);
    }
  } catch {
    // fallback to bounding box check if turf isn't loaded
  }
  const ring = feature?.geometry?.coordinates?.[0];
  if (!Array.isArray(ring) || ring.length === 0) return true;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  ring.forEach(([lon, lat]) => {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  });
  const segMinLon = Math.min(p1[0], p2[0]);
  const segMaxLon = Math.max(p1[0], p2[0]);
  const segMinLat = Math.min(p1[1], p2[1]);
  const segMaxLat = Math.max(p1[1], p2[1]);
  return (
    segMaxLon >= minLon &&
    segMinLon <= maxLon &&
    segMaxLat >= minLat &&
    segMinLat <= maxLat
  );
}

/**
 * Evaluates declarative spatial/navigation rules attached to a rubric's criteria.
 * Returns { navResultsByCheckId, findingsToAttach } without mutating DOM or State.
 */
export function evaluateDeclarativeNavRules({
  scenario,
  rubric,
  waypoints = [],
  chartFeatures = [],
}) {
  const criteria = Array.isArray(rubric?.criteria) ? rubric.criteria : [];
  const tssLanes = (Array.isArray(chartFeatures) ? chartFeatures : []).filter(
    (f) => f?.properties?.S57_CLASS === "TSSLPT"
  );
  const navResultsByCheckId = {};
  const findingsToAttach = [];

  for (const crit of criteria) {
    const rule = resolveCriterionRule(crit);
    if (!rule) continue;

    const maxPoints = Number(crit.maxPoints) || 0;
    const ruleSummary = crit.ruleSummary || "";

    if (rule.type === "waypoint_proximity") {
      const wpIdx = Number(rule.waypointIndex ?? 0);
      const wpLabel = `WP ${wpIdx + 1}`;
      const target = resolveTargetCoordinate(rule, scenario);
      if (waypoints.length <= wpIdx || !target) {
        navResultsByCheckId[crit.checkId] = {
          checkId: crit.checkId,
          name: crit.name,
          measured: `${wpLabel} not plotted`,
          ruleSummary,
          awarded: 0,
          maxPoints,
          status: "MISSING",
        };
        continue;
      }

      const wp = waypoints[wpIdx];
      const dist = calculateDistanceNM([wp.lon, wp.lat], [target.lon, target.lat]);
      let pts = Number(rule.fallbackPoints ?? 0);
      let status = rule.fallbackStatus || "DEVIATION";
      let measured = `${dist.toFixed(3)} NM`;

      const approach = rule.approachConstraint;
      let violatedApproach = false;
      // The waypoint must be placed before the gate: east of it for a westbound passage
      // ("east_of_target"), west of it for an eastbound one ("west_of_target")
      if (approach?.mode === "east_of_target" || approach?.mode === "west_of_target") {
        const tol = Number(approach.lonTolerance ?? 0.0002);
        const eastbound = approach.mode === "west_of_target";
        const isBefore = eastbound ? wp.lon <= target.lon + tol : wp.lon >= target.lon - tol;
        if (!isBefore) {
          violatedApproach = true;
          pts = Number(approach.violationPoints ?? pts);
          status = approach.violationStatus || "PAST_GATE";
          measured = `${dist.toFixed(2)} NM past/${eastbound ? "east" : "west"} of gate`;
        } else {
          measured = `${dist.toFixed(2)} NM before gate`;
        }
      }

      if (!violatedApproach && Array.isArray(rule.tiers)) {
        for (const tier of rule.tiers) {
          const hit = tier.inclusive
            ? dist <= Number(tier.maxNM)
            : dist < Number(tier.maxNM);
          if (hit) {
            pts = Number(tier.points);
            status = tier.status || "PASS";
            break;
          }
        }
      }

      navResultsByCheckId[crit.checkId] = {
        checkId: crit.checkId,
        name: crit.name,
        measured,
        ruleSummary,
        awarded: pts,
        maxPoints,
        status,
      };

      if (pts < maxPoints) {
        findingsToAttach.push({
          targetCheckIndex: Number(rule.validationCheckIndex ?? 2),
          finding: {
            id: `rule-${crit.checkId}`,
            checkId: rule.validationCheckId || "required_waypoints",
            severity: "WARNING",
            leg: `WP ${(wpIdx + 1).toString().padStart(2, "0")} (${wp.name})`,
            title: violatedApproach
              ? `${crit.name}: Plotted Past Gate (${dist.toFixed(2)} NM)`
              : `${crit.name} (${dist.toFixed(2)} NM)`,
            featureName: target.name || rule.targetLabel || crit.name,
            explanation: violatedApproach
              ? `${wpLabel} lies ${dist.toFixed(2)} NM past ${target.name || "designated gate"} rather than prior to entry.`
              : `${wpLabel} measured offset is ${dist.toFixed(3)} NM (${ruleSummary}).`,
            desc: `Rubric score for ${crit.name}: ${pts}/${maxPoints} pts.`,
            coord: [target.lon, target.lat],
          },
        });
      }
    } else if (rule.type === "waypoint_bearing_to_landmark") {
      const wpIdx = Number(rule.waypointIndex ?? 2);
      const target = resolveTargetCoordinate(rule, scenario);
      if (waypoints.length <= wpIdx || !target) {
        navResultsByCheckId[crit.checkId] = {
          checkId: crit.checkId,
          name: crit.name,
          measured: `WP ${wpIdx + 1} not plotted`,
          ruleSummary,
          awarded: 0,
          maxPoints,
          status: "MISSING",
        };
        continue;
      }

      const wp = waypoints[wpIdx];
      const brg = calculateBearing([wp.lon, wp.lat], [target.lon, target.lat]);
      const targetBrg = Number(rule.targetBearing);
      const tol = Number(rule.toleranceDeg ?? 1.0);
      const diff = signedAngleDiff(brg, targetBrg);

      let pts;
      let status;
      let measured;
      if (Math.abs(diff) <= tol) {
        pts = Number(rule.fullPoints ?? maxPoints);
        status = "PASS";
        measured = `${brg.toFixed(1).padStart(5, "0")}°T (within ${targetBrg}°T ±${tol}°)`;
      } else if (diff > tol) {
        pts = Number(rule.abovePoints ?? 0);
        status = "PARTIAL";
        measured = `${brg.toFixed(1).padStart(5, "0")}°T (>${targetBrg}°T)`;
      } else {
        pts = Number(rule.belowPoints ?? 0);
        status = "DEVIATION";
        measured = `${brg.toFixed(1).padStart(5, "0")}°T (<${targetBrg}°T)`;
      }

      navResultsByCheckId[crit.checkId] = {
        checkId: crit.checkId,
        name: crit.name,
        measured,
        ruleSummary,
        awarded: pts,
        maxPoints,
        status,
      };

      if (pts < maxPoints) {
        findingsToAttach.push({
          targetCheckIndex: Number(rule.validationCheckIndex ?? 2),
          finding: {
            id: `rule-${crit.checkId}`,
            checkId: rule.validationCheckId || "required_waypoints",
            severity: "WARNING",
            leg: `WP ${(wpIdx + 1).toString().padStart(2, "0")} (${wp.name})`,
            title: `${crit.name}: ${brg.toFixed(1)}°T`,
            featureName: target.name || rule.targetLabel || crit.name,
            explanation: `True bearing from WP ${wpIdx + 1} to ${target.name || "landmark"} is ${brg.toFixed(1)}°T vs target ${targetBrg}°T ±${tol}°.`,
            desc: `Rubric score for ${crit.name}: ${pts}/${maxPoints} pts.`,
            coord: [wp.lon, wp.lat],
          },
        });
      }
    } else if (rule.type === "leg_course_in_lane") {
      const startIdx = Number(rule.startWaypointIndex ?? 2);
      const endIdx = Number(rule.endWaypointIndex ?? 3);
      if (waypoints.length <= Math.max(startIdx, endIdx)) {
        navResultsByCheckId[crit.checkId] = {
          checkId: crit.checkId,
          name: crit.name,
          measured: `Leg departing WP ${startIdx + 1} not plotted (< ${endIdx + 1} WPs)`,
          ruleSummary,
          awarded: 0,
          maxPoints,
          status: "MISSING",
        };
        continue;
      }

      const wpStart = waypoints[startIdx];
      const wpEnd = waypoints[endIdx];
      const p1 = [wpStart.lon, wpStart.lat];
      const p2 = [wpEnd.lon, wpEnd.lat];
      const legCourse = calculateBearing(p1, p2);
      const targetCourse = Number(rule.targetCourse);
      const tol = Number(rule.toleranceDeg ?? 1.0);
      const diffCourse = signedAngleDiff(legCourse, targetCourse);

      const matchingLanes = tssLanes.filter((l) => {
        const typeMatch =
          rule.laneType &&
          String(l.properties?.LANE_TYPE || "").toUpperCase() ===
            String(rule.laneType).toUpperCase();
        // MIST charts: FLOW_DIR; official S-57 ENCs: ORIENT
        const flow = l.properties?.FLOW_DIR ?? l.properties?.ORIENT;
        const flowMatch =
          rule.laneFlowDir !== undefined &&
          flow !== undefined && flow !== null && Number(flow) === Number(rule.laneFlowDir);
        return typeMatch || flowMatch;
      });
      const inTargetLane =
        matchingLanes.length === 0 ||
        matchingLanes.some((lane) => lineIntersectsPolygonFallback(p1, p2, lane));

      let pts;
      let status;
      let measured;
      if (!inTargetLane) {
        pts = Number(rule.outsideLanePoints ?? rule.belowPoints ?? 0);
        status = "OUTSIDE_TSS";
        measured = `${legCourse.toFixed(1).padStart(5, "0")}°T (outside ${rule.laneLabel || "TSS Lane"})`;
      } else if (Math.abs(diffCourse) <= tol) {
        pts = Number(rule.fullPoints ?? maxPoints);
        status = "PASS";
        // a rule with no lane on the chart (e.g. a dredged harbour channel) is a course check only
        measured = matchingLanes.length
          ? `${legCourse.toFixed(1).padStart(5, "0")}°T inside TSS lane`
          : `${legCourse.toFixed(1).padStart(5, "0")}°T (${rule.laneLabel || "course"})`;
      } else if (diffCourse > tol) {
        pts = Number(rule.abovePoints ?? 0);
        status = "PARTIAL";
        measured = `${legCourse.toFixed(1).padStart(5, "0")}°T (>${targetCourse}°T)`;
      } else {
        pts = Number(rule.belowPoints ?? 0);
        status = "DEVIATION";
        measured = `${legCourse.toFixed(1).padStart(5, "0")}°T (<${targetCourse}°T)`;
      }

      navResultsByCheckId[crit.checkId] = {
        checkId: crit.checkId,
        name: crit.name,
        measured,
        ruleSummary,
        awarded: pts,
        maxPoints,
        status,
      };

      if (pts < maxPoints) {
        findingsToAttach.push({
          targetCheckIndex: Number(rule.validationCheckIndex ?? 7),
          finding: {
            id: `rule-${crit.checkId}`,
            checkId: rule.validationCheckId || "restricted_tss",
            severity: !inTargetLane ? "CRITICAL" : "WARNING",
            leg: `Leg ${(startIdx + 1).toString().padStart(2, "0")} (${wpStart.name} → ${wpEnd.name})`,
            title: !inTargetLane
              ? `Leg ${startIdx + 1} Outside Target TSS Lane (${legCourse.toFixed(1)}°T)`
              : `Leg ${startIdx + 1} Course Deviation: ${legCourse.toFixed(1)}°T`,
            featureName: rule.laneLabel || "TSS Lane",
            explanation: !inTargetLane
              ? `Leg departing WP ${startIdx + 1} does not track inside the designated TSS lane.`
              : `Leg ${startIdx + 1} steers ${legCourse.toFixed(1)}°T vs target ${targetCourse}°T ±${tol}° (${ruleSummary}).`,
            desc: `Rubric score for ${crit.name}: ${pts}/${maxPoints} pts.`,
            coord: p1,
          },
        });
      }
    }
  }

  return { navResultsByCheckId, findingsToAttach };
}

/**
 * Pure authoritative assessment evaluator.
 * Independent of UI rendering, modals, or DOM state.
 */
export function evaluateAssessment({
  scenario = {},
  rubric = null,
  waypoints = [],
  validationSummary = [],
  safetyAlerts = [],
  routeAdvisories = [],
  elapsedSecs = 0,
  timeLimitSecs = null,
  chartFeatures = [],
  submittedAtMs = null,
  appraisal = null,
} = {}) {
  const summaryMatrix = Array.isArray(validationSummary) ? validationSummary : [];
  const alerts = Array.isArray(safetyAlerts) ? safetyAlerts : [];
  const advisories = Array.isArray(routeAdvisories) ? routeAdvisories : [];

  const totalChecks = summaryMatrix.length;
  const passedChecks = summaryMatrix.filter((c) => c.status === "PASSED").length;
  const failedChecks = summaryMatrix.filter((c) => c.status === "FAILED").length;
  const warningChecks = summaryMatrix.filter((c) => c.status === "WARNING").length;
  const criticalCount = alerts.filter((a) => a.severity === "CRITICAL").length;
  const warningCount = alerts.filter((a) => a.severity === "WARNING").length;

  const resolvedElapsedSecs = Math.max(0, Math.floor(Number(elapsedSecs) || 0));
  const resolvedTimeLimitSecs =
    timeLimitSecs !== null && timeLimitSecs !== undefined
      ? Math.max(0, Math.floor(Number(timeLimitSecs)))
      : Math.max(0, Math.round((Number(scenario?.examDurationMinutes) || 0) * 60));

  const baseResult = {
    evaluatedAtIso: new Date(submittedAtMs || Date.now()).toISOString(),
    scenarioId: scenario?.scenarioId || "",
    scenarioTitle: scenario?.title || "Passage Plan Assessment",
    vesselName: scenario?.vesselParticulars?.name || "Vessel",
    elapsedSecs: resolvedElapsedSecs,
    timeLimitSecs: resolvedTimeLimitSecs,
    checksSummary: {
      totalChecks,
      passedChecks,
      failedChecks,
      warningChecks,
      criticalCount,
      warningCount,
      matrix: summaryMatrix.map((c) => ({
        number: c.number,
        id: c.id,
        name: c.name,
        status: c.status,
        findingsCount: c.findingsCount ?? (c.findings?.length || 0),
        criticalCount: c.criticalCount || 0,
        warningCount: c.warningCount || 0,
        keyNote:
          c.findings && c.findings.length > 0
            ? c.findings[0].title
            : "No problems found.",
      })),
    },
    safetyAlerts: JSON.parse(JSON.stringify(alerts)),
    routeAdvisories: JSON.parse(JSON.stringify(advisories)),
  };

  // MODE A: Raw spatial validation (no rubric loaded)
  if (!rubric || !Array.isArray(rubric.criteria)) {
    const compliant = criticalCount === 0;
    return {
      ...baseResult,
      mode: "raw",
      rubricId: null,
      rubricTitle: null,
      rubricDescription: null,
      excludedItemNote: "",
      score: null,
      maxScore: null,
      passingScore: null,
      passed: compliant,
      gradeTitle: compliant
        ? "ROUTE COMPLIANT WITH SPATIAL MARGINS"
        : "ROUTE HAS CRITICAL HAZARD VIOLATIONS",
      gradeDescription:
        "Evaluated strictly against the objective 9-point hydrographic spatial checks.",
      criteriaResults: [],
      scenarioNavChecks: null,
    };
  }

  const evalMode =
    rubric.evaluationMode === "points_awarded" ||
    rubric.criteria.some((c) => typeof c.maxPoints === "number")
      ? "points_awarded"
      : "deduction";

  // MODE B1: Points-Awarded Scenario-Driven Rubric
  if (evalMode === "points_awarded") {
    const { navResultsByCheckId } = evaluateDeclarativeNavRules({
      scenario,
      rubric,
      waypoints,
      chartFeatures,
    });

    const navChecks = Object.values(navResultsByCheckId);
    const allNavChecksFull =
      navChecks.length === 0 ||
      navChecks.every((r) => r.awarded === r.maxPoints);

    const criteriaResults = rubric.criteria.map((crit) => {
      const rule = resolveCriterionRule(crit);
      const maxPoints = Number(crit.maxPoints) || 0;

      if (navResultsByCheckId[crit.checkId]) {
        const res = navResultsByCheckId[crit.checkId];
        return {
          checkId: crit.checkId,
          name: crit.name,
          measured: res.measured,
          ruleSummary: crit.ruleSummary || res.ruleSummary || "",
          awarded: res.awarded,
          maxPoints,
          deduction: maxPoints - res.awarded,
          status: res.status,
        };
      }

      if (rule?.type === "outcome_summary") {
        const minWps = Number(rule.minWaypoints ?? 2);
        const fullPts = Number(rule.fullPoints ?? maxPoints);
        const partialPts = Number(rule.partialPoints ?? Math.round(maxPoints * 0.75));
        const failPts = Number(rule.failPoints ?? Math.round(maxPoints * 0.5));
        let awarded = failPts;
        let measured = `${criticalCount} danger(s), ${warningCount} warning(s)`;
        let status = "FAIL";

        if (waypoints.length < minWps || criticalCount > 0) {
          awarded = failPts;
          status = "DEVIATION";
          measured =
            criticalCount > 0
              ? `${criticalCount} danger(s) found`
              : `Incomplete route (${waypoints.length}/${minWps} WPs)`;
        } else if (
          warningCount === 0 &&
          (!rule.requireAllPriorCriteriaFull || allNavChecksFull)
        ) {
          awarded = fullPts;
          status = "PASS";
          measured = "All spatial checks & scenario nav criteria met";
        } else {
          awarded = partialPts;
          status = "PARTIAL";
          measured = `${warningCount} warning(s) / partial tolerance`;
        }

        return {
          checkId: crit.checkId,
          name: crit.name,
          measured,
          ruleSummary: crit.ruleSummary || "",
          awarded,
          maxPoints,
          deduction: maxPoints - awarded,
          status,
        };
      }

      // Optional instructor item: points for the passage appraisal (Appraisal tab) sections filled in.
      // rule.tiers: [{ minSections, points, status }] best first; default all = full, half = half points.
      if (rule?.type === "appraisal_completed") {
        const total = APPRAISAL_SECTIONS.length;
        const filled = appraisalFilledCount(appraisal);
        const tiers = Array.isArray(rule.tiers) && rule.tiers.length
          ? rule.tiers
          : [
              { minSections: total, points: maxPoints, status: "PASS" },
              { minSections: Math.ceil(total / 2), points: Math.round(maxPoints / 2), status: "PARTIAL" },
            ];
        const tier = [...tiers]
          .sort((a, b) => Number(b.minSections) - Number(a.minSections))
          .find((t) => filled >= Number(t.minSections));
        const awarded = tier ? Number(tier.points) : Number(rule.fallbackPoints ?? 0);
        return {
          checkId: crit.checkId,
          name: crit.name,
          measured: `${filled} of ${total} appraisal sections filled in`,
          ruleSummary: crit.ruleSummary || "",
          awarded,
          maxPoints,
          deduction: maxPoints - awarded,
          status: tier ? tier.status || (awarded >= maxPoints ? "PASS" : "PARTIAL") : rule.fallbackStatus || "INCOMPLETE",
        };
      }

      if (rule?.type === "time_window") {
        const limitSecs =
          rule.timeLimitSecs !== undefined
            ? Number(rule.timeLimitSecs)
            : resolvedTimeLimitSecs || 5400;
        const graceSecs = Number(rule.graceSecs ?? 60);
        const onTimePts = Number(rule.onTimePoints ?? maxPoints);
        const gracePts = Number(rule.gracePoints ?? Math.round(maxPoints * 0.75));
        const overPts = Number(rule.overtimePoints ?? Math.round(maxPoints * 0.5));
        const limitMins = Math.round(limitSecs / 60);

        let awarded = onTimePts;
        let bracket = `< ${limitMins}m`;
        let status = "PASS";

        if (resolvedElapsedSecs < limitSecs) {
          awarded = onTimePts;
          bracket = `< ${limitMins}m`;
          status = "PASS";
        } else if (resolvedElapsedSecs < limitSecs + graceSecs) {
          awarded = gracePts;
          bracket = `= ${limitMins}m`;
          status = "PARTIAL";
        } else {
          awarded = overPts;
          bracket = `> ${limitMins}m`;
          status = "OVERTIME";
        }

        return {
          checkId: crit.checkId,
          name: crit.name,
          measured: `${formatElapsedDuration(resolvedElapsedSecs)} (${bracket})`,
          ruleSummary: crit.ruleSummary || "",
          awarded,
          maxPoints,
          deduction: maxPoints - awarded,
          status,
        };
      }

      // Generic checkId mapping fallback for custom instructor points-awarded criteria
      const matchedCheck = summaryMatrix.find((c) => c.id === crit.checkId);
      let awarded = maxPoints;
      let status = "PASS";
      let measured = "Compliant";
      if (matchedCheck) {
        if (matchedCheck.criticalCount > 0) {
          awarded = Number(crit.criticalAward ?? 0);
          status = "FAILED";
          measured = `${matchedCheck.criticalCount} Critical`;
        } else if (matchedCheck.warningCount > 0) {
          awarded = Number(crit.warningAward ?? Math.round(maxPoints * 0.5));
          status = "WARNING";
          measured = `${matchedCheck.warningCount} Warning`;
        }
      }
      return {
        checkId: crit.checkId,
        name: crit.name,
        measured,
        ruleSummary: crit.ruleSummary || "",
        awarded,
        maxPoints,
        deduction: maxPoints - awarded,
        status,
      };
    });

    const charts = chartsRequiredResult(scenario, appraisal);
    if (charts) {
      criteriaResults.push({
        checkId: "charts_required",
        name: "Charts required",
        measured: charts.measured,
        ruleSummary: "Charts listed in the appraisal against the exercise's chart list",
        awarded: charts.awarded,
        maxPoints: charts.points,
        deduction: charts.points - charts.awarded,
        status: charts.level === "all" ? "PASS" : charts.level === "none" ? "FAIL" : "PARTIAL",
      });
    }
    const computedMax = criteriaResults.reduce((acc, r) => acc + r.maxPoints, 0);
    const maxScore = Number(rubric.maxScore) ? Number(rubric.maxScore) + (charts?.points || 0) : computedMax || 100;
    const rawTotal = criteriaResults.reduce((acc, r) => acc + r.awarded, 0);
    const score = Math.max(0, Math.min(maxScore, rawTotal));
    const passingScore = Number(rubric.passingScore ?? Math.round(maxScore * 0.7));
    const passed = score >= passingScore;

    let gradeTitle = passed ? "COMPETENT / PASS" : "NOT YET COMPETENT";
    let gradeDescription = "Practical passage planning evaluation complete.";
    if (Array.isArray(rubric.gradeBands) && rubric.gradeBands.length > 0) {
      const sortedBands = [...rubric.gradeBands].sort(
        (a, b) => Number(b.minScore) - Number(a.minScore)
      );
      for (const band of sortedBands) {
        if (score >= Number(band.minScore)) {
          gradeTitle = band.grade;
          gradeDescription = band.description || "";
          break;
        }
      }
    }

    return {
      ...baseResult,
      mode: "points_awarded",
      rubricId: rubric.rubricId || "CUSTOM-RUBRIC",
      rubricTitle: rubric.title || "Instructor Rubric",
      rubricDescription: rubric.description || "",
      excludedItemNote: rubric.excludedItemNote || "",
      score,
      maxScore,
      passingScore,
      passed,
      gradeTitle,
      gradeDescription,
      criteriaResults,
      scenarioNavChecks: navResultsByCheckId,
    };
  }

  // MODE B2: Deduction-based Rubric (STCW 1.27 or custom instructor rubric)
  const maxScore = Number(rubric.maxScore) || 100;
  let score = maxScore;
  const criteriaResults = rubric.criteria.map((crit) => {
    const matchingCheck = summaryMatrix.find((c) => c.id === crit.checkId);
    let critCount = 0;
    let warnCount = 0;
    let subtotal = 0;

    if (matchingCheck) {
      critCount = matchingCheck.criticalCount || 0;
      warnCount = matchingCheck.warningCount || 0;
      subtotal =
        critCount * (Number(crit.criticalDeduction) || 0) +
        warnCount * (Number(crit.warningDeduction) || 0);
    }
    if (crit.maxDeduction !== undefined && subtotal > Number(crit.maxDeduction)) {
      subtotal = Number(crit.maxDeduction);
    }
    score -= subtotal;

    return {
      checkId: crit.checkId,
      name: crit.name,
      critCount,
      warnCount,
      deduction: subtotal,
      maxDeduction: Number(crit.maxDeduction) || 0,
      measured: `${critCount} Critical, ${warnCount} Warning`,
      awarded: null,
      maxPoints: null,
      status: critCount > 0 ? "FAILED" : warnCount > 0 ? "WARNING" : "PASSED",
    };
  });

  const charts = chartsRequiredResult(scenario, appraisal);
  if (charts) {
    const deduction = charts.points - charts.awarded;
    score -= deduction;
    criteriaResults.push({
      checkId: "charts_required",
      name: "Charts required",
      critCount: 0,
      warnCount: 0,
      deduction,
      maxDeduction: charts.points,
      measured: charts.measured,
      awarded: null,
      maxPoints: null,
      status: charts.level === "all" ? "PASSED" : charts.level === "none" ? "FAILED" : "WARNING",
    });
  }

  score = Math.max(0, Math.min(maxScore, score));
  const passingScore = Number(rubric.passingScore ?? 70);
  const passed = score >= passingScore;

  let gradeTitle = passed ? "SATISFACTORY PASS" : "UNSATISFACTORY / FAILED";
  let gradeDescription = "Candidate appraisal evaluation complete.";
  if (Array.isArray(rubric.gradeBands) && rubric.gradeBands.length > 0) {
    const sortedBands = [...rubric.gradeBands].sort(
      (a, b) => Number(b.minScore) - Number(a.minScore)
    );
    for (const band of sortedBands) {
      if (score >= Number(band.minScore)) {
        gradeTitle = band.grade;
        gradeDescription = band.description || "";
        break;
      }
    }
  }

  return {
    ...baseResult,
    mode: "deduction",
    rubricId: rubric.rubricId || "RUBRIC",
    rubricTitle: rubric.title || "Instructor Rubric",
    rubricDescription: rubric.description || "",
    excludedItemNote: rubric.excludedItemNote || "",
    score,
    maxScore,
    passingScore,
    passed,
    gradeTitle,
    gradeDescription,
    criteriaResults,
    scenarioNavChecks: null,
  };
}
