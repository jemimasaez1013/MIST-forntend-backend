/**
 * js/chartInspector.js
 * S-57 Chart Layers & Object Inspector domain module: real-time inventory of loaded chart features,
 * coordinate bounds, S-57 feature classification, searchable object directory, layer visibility state,
 * and coordinate parsing / chart fly-to helpers. Modal/drawer DOM rendering lives in js/ui/drawerUI.js.
 */

import {
  State,
  turf,
  maplibregl,
  formatMaritimeCoord
} from './state.js';

import {
  getMap,
  CHART_LAYER_GROUPS,
  syncChartLayersVisibility
} from './chartEngine.js';

import { parseCoordinateComponent } from './scheduleManager.js';

export const LAYER_LABELS = [
  { key: 'depthAreas', title: 'Depth Areas', hint: 'Shallow & deep water depth zones (DEPARE)' },
  { key: 'depthContours', title: 'Depth Contours', hint: 'Bathymetric contour lines & depth labels' },
  { key: 'soundings', title: 'Soundings', hint: 'Spot water depths in meters (SOUNDG)' },
  { key: 'atons', title: 'Navigation Aids', hint: 'Lights, buoys & pilot boarding stations' },
  { key: 'hazards', title: 'Hazards and Obstructions', hint: 'Wrecks, underwater rocks & submerged dangers' },
  { key: 'land', title: 'Coastlines and Land Areas', hint: 'Shorelines, islands & landmasses (LNDARE)' },
  { key: 'tss', title: 'Traffic Separation Schemes', hint: 'Traffic lanes, separation zones & precautionary areas' }
];

function getFeatureCenterCoord(feature) {
  if (!feature || !feature.geometry) return null;
  const g = feature.geometry;
  if (g.type === 'Point' && Array.isArray(g.coordinates) && g.coordinates.length >= 2) {
    return [Number(g.coordinates[0]), Number(g.coordinates[1])];
  }
  try {
    const c = turf.centroid(feature);
    if (c?.geometry?.coordinates && c.geometry.coordinates.length >= 2) {
      return [Number(c.geometry.coordinates[0]), Number(c.geometry.coordinates[1])];
    }
  } catch (e) {
    // fallback ignore
  }
  return null;
}

export function getChartInventory() {
  const features = Array.isArray(State.chartData?.features) ? State.chartData.features : [];
  const safetyDepth = parseFloat(State.safetyDepth) || 9.8;

  const land = features.filter((f) => f.properties?.S57_CLASS === 'LNDARE');
  const depth = features.filter((f) => f.properties?.S57_CLASS === 'DEPARE');
  const shoalDepth = depth.filter((f) => {
    const d = Number(f.properties?.DRVAL1);
    return isFinite(d) && d < safetyDepth;
  });
  const soundings = features.filter((f) => f.properties?.S57_CLASS === 'SOUNDG');
  const shoalSoundings = soundings.filter((f) => {
    const d = Number(f.properties?.DEPTH ?? f.properties?.VALSOU ?? f.properties?.DRVAL1);
    return isFinite(d) && d < safetyDepth;
  });
  const hazards = features.filter((f) => ['WRECKS', 'UWTROC', 'OBSTRN'].includes(f.properties?.S57_CLASS));
  const atons = features.filter((f) => ['LIGHT', 'BOYSAW', 'BOYLAT', 'BOYCAR', 'PILBOP'].includes(f.properties?.S57_CLASS));
  const tss = features.filter((f) => ['TSSLPT', 'TSEZNE', 'PRCARE'].includes(f.properties?.S57_CLASS));

  let bbox = null;
  if (features.length > 0) {
    try {
      const b = turf.bbox(State.chartData);
      if (b.every(isFinite)) bbox = b;
    } catch (e) {
      bbox = null;
    }
  }

  return {
    chartName: State.chartMeta?.name || 'Loaded Chart',
    totalFeatures: features.length,
    safetyDepth,
    bbox,
    counts: {
      land: land.length,
      depth: depth.length,
      shoalDepth: shoalDepth.length,
      soundings: soundings.length,
      shoalSoundings: shoalSoundings.length,
      hazards: hazards.length,
      atons: atons.length,
      tss: tss.length,
      waypoints: State.waypoints.length,
      noGo: State.noGoAreas.length,
      markers: State.navMarkers.length,
      piLines: (State.parallelIndexLines || []).length
    }
  };
}

/**
 * Shared S-57 chart feature classifier used by both the Object Directory and click inspection popup.
 */
export function classifyChartFeature(feature, safetyDepthOverride = null) {
  const props = feature?.properties || {};
  const cls = props.S57_CLASS || 'FEATURE';
  const safetyDepth = Number.isFinite(Number(safetyDepthOverride))
    ? Number(safetyDepthOverride)
    : (parseFloat(State.safetyDepth) || 9.8);

  let category = 'other';
  let badgeSeverity = 'info';
  let metricText = '';
  let title = props.OBJNAM || props.LABEL || props.name || props.NAME || cls;

  if (['WRECKS', 'UWTROC', 'OBSTRN'].includes(cls)) {
    category = 'hazards';
    badgeSeverity = 'danger';
    const d = Number(props.VALSOU ?? props.DRVAL1);
    const kindName = cls === 'WRECKS' ? 'Dangerous Wreck' : (cls === 'UWTROC' ? 'Underwater Rock / Reef' : 'Submerged Obstruction');
    metricText = isFinite(d)
      ? `${d.toFixed(1)}m · ${props.WATLEV || props.CATWRK || kindName}`
      : (props.WATLEV || kindName);
  } else if (cls === 'DEPARE') {
    category = 'shoals';
    const d1 = Number(props.DRVAL1);
    const d2 = Number(props.DRVAL2);
    const isShoal = isFinite(d1) && d1 < safetyDepth;
    badgeSeverity = isShoal ? 'warning' : 'success';
    metricText = isFinite(d1)
      ? `${d1}${isFinite(d2) ? `–${d2}` : '+'}m (${isShoal ? `< ${safetyDepth.toFixed(1)}m Shoal` : 'Safe Depth'})`
      : 'Depth Area';
  } else if (cls === 'SOUNDG') {
    category = 'shoals';
    const d = Number(props.DEPTH ?? props.VALSOU ?? props.DRVAL1);
    const isShoal = isFinite(d) && d < safetyDepth;
    badgeSeverity = isShoal ? 'warning' : 'success';
    title = isFinite(d) ? `Spot Sounding ${d.toFixed(1)}m` : 'Spot Sounding';
    metricText = isFinite(d)
      ? (isShoal ? `Shoal (< Safety ${safetyDepth.toFixed(1)}m)` : `Clear (>= Safety ${safetyDepth.toFixed(1)}m)`)
      : 'Spot Sounding';
  } else if (['TSSLPT', 'TSEZNE', 'PRCARE', 'TSS_LABEL'].includes(cls)) {
    category = 'tss';
    badgeSeverity = cls === 'TSEZNE' ? 'danger' : (cls === 'PRCARE' ? 'warning' : 'info');
    metricText = (cls === 'TSSLPT' || cls === 'TSS_LABEL') && props.FLOW_DIR !== undefined
      ? `Flow ${Number(props.FLOW_DIR).toFixed(0).padStart(3, '0')}°T (${props.LANE_TYPE || 'LANE'})`
      : (cls === 'TSEZNE' ? 'Rule 10 Separation Zone (No Entry)' : 'Precautionary Area');
  } else if (['LIGHT', 'BOYSAW', 'BOYLAT', 'BOYCAR', 'PILBOP'].includes(cls)) {
    category = 'atons';
    badgeSeverity = 'info';
    const defaultHint = cls === 'PILBOP' ? 'Pilot Boarding Place' : 'Aid to Navigation';
    metricText = props.SIGPER || props.COLOUR || defaultHint;
  } else if (cls === 'LNDARE') {
    category = 'land';
    badgeSeverity = 'neutral';
    metricText = 'Landmass Polygon';
  }

  return { cls, category, badgeSeverity, title, metricText };
}

export function getInspectableObjects(filterCategory = 'all', searchTerm = '') {
  const features = Array.isArray(State.chartData?.features) ? State.chartData.features : [];
  const safetyDepth = parseFloat(State.safetyDepth) || 9.8;
  const rows = [];

  features.forEach((f, idx) => {
    const props = f?.properties || {};
    const cls = props.S57_CLASS || 'FEATURE';
    if (cls === 'TSS_LABEL') return;

    const coord = getFeatureCenterCoord(f);
    if (!coord || !isFinite(coord[0]) || !isFinite(coord[1])) return;

    const classified = classifyChartFeature(f, safetyDepth);

    rows.push({
      id: `chart-${idx}`,
      cls: classified.cls,
      category: classified.category,
      badgeSeverity: classified.badgeSeverity,
      title: classified.title,
      metricText: classified.metricText,
      coord,
      coordText: formatMaritimeCoord(coord[1], coord[0])
    });
  });

  // Add scenario bounds / reference landmarks if present
  const scen = State.currentScenario;
  if (scen?.isLoaded && scen.passageBounds) {
    if (scen.passageBounds.startPoint) {
      const sp = scen.passageBounds.startPoint;
      rows.push({
        id: 'scen-start',
        cls: 'START_REF',
        category: 'atons',
        badgeSeverity: 'success',
        title: `Departure: ${sp.name}`,
        metricText: 'Scenario Start Anchor',
        coord: [sp.lon, sp.lat],
        coordText: formatMaritimeCoord(sp.lat, sp.lon)
      });
    }
    if (scen.passageBounds.destinationPoint) {
      const dp = scen.passageBounds.destinationPoint;
      rows.push({
        id: 'scen-dest',
        cls: 'DEST_REF',
        category: 'atons',
        badgeSeverity: 'danger',
        title: `Destination: ${dp.name}`,
        metricText: 'Scenario Destination Terminal',
        coord: [dp.lon, dp.lat],
        coordText: formatMaritimeCoord(dp.lat, dp.lon)
      });
    }
    (scen.referenceLandmarks || []).forEach((lm, lIdx) => {
      rows.push({
        id: `scen-ref-${lIdx}`,
        cls: 'SCEN_REF',
        category: 'atons',
        badgeSeverity: 'info',
        title: lm.name,
        metricText: lm.desc || 'Scenario Reference Gate / Landmark',
        coord: [lm.lon, lm.lat],
        coordText: formatMaritimeCoord(lm.lat, lm.lon)
      });
    });
  }

  const query = String(searchTerm || '').trim().toLowerCase();
  return rows.filter((item) => {
    if (filterCategory !== 'all' && item.category !== filterCategory) {
      return false;
    }
    if (query) {
      const hay = `${item.title} ${item.cls} ${item.metricText} ${item.coordText}`.toLowerCase();
      return hay.includes(query);
    }
    return true;
  });
}

export function applyLayerVisibility(layerKey, visible) {
  if (!CHART_LAYER_GROUPS[layerKey]) return;
  State.layerVisibility[layerKey] = Boolean(visible);
  syncChartLayersVisibility();
}

export function syncAllLayerVisibility() {
  Object.keys(CHART_LAYER_GROUPS).forEach((key) => {
    if (State.layerVisibility[key] === undefined) {
      State.layerVisibility[key] = true;
    }
  });
  syncChartLayersVisibility();
}

export function resetAllLayerVisibility() {
  Object.keys(CHART_LAYER_GROUPS).forEach((key) => {
    State.layerVisibility[key] = true;
  });
  syncAllLayerVisibility();
}

export function parseInspectCoordinate(latText, lonText) {
  const lat = parseCoordinateComponent(latText, true);
  const lon = parseCoordinateComponent(lonText, false);
  const valid = isFinite(lat) && isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  return { ok: valid, lat, lon };
}

export function flyToChartCoordinate(lon, lat, { minZoom = 13.5, duration = 700, showPopup = false } = {}) {
  const map = getMap();
  if (!map || !isFinite(lon) || !isFinite(lat)) return false;

  map.flyTo({
    center: [lon, lat],
    zoom: Math.max(map.getZoom(), minZoom),
    duration
  });

  if (showPopup) {
    const Mgl = maplibregl || (typeof window !== 'undefined' ? window.maplibregl : null);
    if (Mgl?.Popup) {
      new Mgl.Popup()
        .setLngLat([lon, lat])
        .setHTML(`
          <div style="font-family:var(--font-sans); padding:6px 10px; font-size:11.5px;">
            <strong style="color:#0284c7;">Inspected Coordinate</strong>
            <div style="font-family:'JetBrains Mono',monospace; font-size:10.5px; margin-top:3px;">${formatMaritimeCoord(lat, lon)}</div>
            <div style="font-family:'JetBrains Mono',monospace; font-size:10px; color:#64748b;">(${lat.toFixed(5)}°, ${lon.toFixed(5)}°)</div>
          </div>
        `)
        .addTo(map);
    }
  }
  return true;
}
