/**
 * js/tools/selectPanTool.js
 * Select / Pan tool: interactive waypoint & leg selection, waypoint drag-and-drop editing,
 * No-Go / marker / PI deletion popups, stacked S-57 chart object inspection, and static vessel symbol popup.
 */

import {
  State,
  maplibregl,
  isRouteLocked,
  ensureRouteEditable,
  escapeHtml,
  formatMaritimeLat,
  formatMaritimeLon,
  formatMaritimeCoord,
  calculateBearing,
  calculateDistanceNM
} from '../state.js';

import { getMap } from '../chartEngine.js';
import { classifyChartFeature } from '../chartInspector.js';
import { saveActiveSession } from '../persistenceManager.js';
import { createHistorySnapshot, pushUndoSnapshot } from './historyManager.js';
import { deleteNoGoArea } from './noGoAreaTool.js';
import { deleteNavMarker } from './navMarkerTool.js';
import { deleteParallelIndexLine } from './piLineTool.js';

let selectPanCallbacks = {
  renderRoute: null,
  updatePassageCalculations: null,
  triggerSafetyCheck: null,
  selectWaypoint: null,
  selectLeg: null,
  addWaypoint: null,
  moveWaypoint: null,
  deleteWaypoint: null,
  switchDrawerTab: null,
  openCoordInspector: null
};

export function setSelectPanCallbacks(callbacks = {}) {
  selectPanCallbacks = { ...selectPanCallbacks, ...callbacks };
}

export function activateSelectPanTool(map) {
  if (!map) return;
  map.getCanvas().style.cursor = '';
}

export function activateEditWaypointTool(map) {
  if (!map) return;
  map.getCanvas().style.cursor = 'pointer';
}

export function activateCoordInspectTool(map) {
  if (!map) return;
  map.getCanvas().style.cursor = 'crosshair';
}

export function activateFeatureInspectTool(map) {
  if (!map) return;
  map.getCanvas().style.cursor = 'help';
}

function formatDms(degVal, isLat) {
  const abs = Math.abs(degVal);
  const d = Math.floor(abs);
  const minFloat = (abs - d) * 60;
  const m = Math.floor(minFloat);
  const s = (minFloat - m) * 60;
  const hem = isLat ? (degVal >= 0 ? 'N' : 'S') : (degVal >= 0 ? 'E' : 'W');
  const dPad = isLat ? d.toString().padStart(2, '0') : d.toString().padStart(3, '0');
  return `${dPad}° ${m.toString().padStart(2, '0')}' ${s.toFixed(1).padStart(4, '0')}" ${hem}`;
}

const SEVERITY_BADGE_COLORS = {
  danger: '#dc2626',
  warning: '#d97706',
  success: '#16a34a',
  info: '#0284c7',
  neutral: '#78350f'
};

function describeChartFeature(feat, safetyDepth) {
  const props = feat?.properties || {};
  if (!props.S57_CLASS && props.pointRole) {
    return {
      cls: props.pointRole,
      title: props.label || props.name || props.pointRole,
      badgeText: String(props.pointRole).toUpperCase(),
      badgeColor: '#0284c7',
      detail: 'Scenario Reference Point'
    };
  }
  const info = classifyChartFeature(feat, safetyDepth);
  return {
    cls: info.cls,
    title: props.label || info.title,
    badgeText: info.badgeSeverity === 'danger' && info.cls === 'DEPARE'
      ? 'DEPARE (SHOAL)'
      : (info.cls === 'SOUNDG' || info.cls === 'DEPARE'
        ? `${info.cls} (${info.badgeSeverity === 'warning' ? 'SHOAL' : 'SAFE'})`
        : info.cls),
    badgeColor: info.cls === 'TSSLPT' ? '#c026d3' : (SEVERITY_BADGE_COLORS[info.badgeSeverity] || '#0284c7'),
    detail: info.metricText
  };
}

export function handleSelectClick(e) {
  const map = getMap();
  if (!map) return;

  // 1. Route Waypoints (Selection + Quick Edit Popup)
  const wpFeats = map.queryRenderedFeatures(e.point, {
    layers: ['route-waypoints-circles', 'route-waypoints-labels']
  });
  if (wpFeats.length > 0) {
    const idx = Number(wpFeats[0].properties?.index);
    const wp = State.waypoints[idx];
    if (wp && !isNaN(idx)) {
      if (typeof selectPanCallbacks.selectWaypoint === 'function') {
        selectPanCallbacks.selectWaypoint(idx, { flyTo: false, scrollTable: true });
      }
      if (State.activeTool === 'edit-wp' && typeof selectPanCallbacks.switchDrawerTab === 'function') {
        selectPanCallbacks.switchDrawerTab('schedule');
      }

      const prevWp = idx > 0 ? State.waypoints[idx - 1] : null;
      const nextWp = idx < State.waypoints.length - 1 ? State.waypoints[idx + 1] : null;
      let inStr = 'Origin Waypoint';
      if (prevWp) {
        const dIn = calculateDistanceNM([prevWp.lon, prevWp.lat], [wp.lon, wp.lat]);
        const bIn = dIn >= 0.001 ? `${calculateBearing([prevWp.lon, prevWp.lat], [wp.lon, wp.lat]).toFixed(1).padStart(5, '0')}°T` : '—';
        inStr = `${bIn} · ${dIn.toFixed(2)} NM`;
      }
      let outStr = 'Terminus Waypoint';
      if (nextWp) {
        const dOut = calculateDistanceNM([wp.lon, wp.lat], [nextWp.lon, nextWp.lat]);
        const bOut = dOut >= 0.001 ? `${calculateBearing([wp.lon, wp.lat], [nextWp.lon, nextWp.lat]).toFixed(1).padStart(5, '0')}°T` : '—';
        outStr = `${bOut} · ${dOut.toFixed(2)} NM`;
      }

      const locked = isRouteLocked(State);
      const popupHtml = `
        <div style="font-family:var(--font-sans); padding:6px 10px; font-size:12px; min-width:240px;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:4px;">
            <strong style="color:#ea580c;">WP ${(idx + 1).toString().padStart(2, '0')} · ${escapeHtml(wp.name)}</strong>
            <span style="font-size:10px; color:#64748b; font-family:'JetBrains Mono',monospace;">${Number(wp.speed)} kts</span>
          </div>
          <div style="font-size:10.5px; color:#0f172a; font-family:'JetBrains Mono',monospace; font-variant-numeric:tabular-nums;">${formatMaritimeCoord(wp.lat, wp.lon)}</div>
          <div style="font-size:10px; color:#475569; margin-top:4px; line-height:1.45;">
            <div>In: <strong>${inStr}</strong></div>
            <div>Out: <strong>${outStr}</strong></div>
            <div>XTE: P ${Number(wp.xtePort)} NM / S ${Number(wp.xteStbd)} NM</div>
          </div>
          <div style="display:flex; gap:4px; flex-wrap:wrap; margin-top:8px;">
            <button id="wpPopScheduleBtn" class="btn btn-sm" style="font-size:10px; padding:3px 7px; flex:1;">${locked ? 'Inspect in Schedule' : 'Edit in Schedule'}</button>
            <button id="wpPopUpBtn" class="btn btn-sm" style="font-size:10px; padding:3px 7px;" ${locked || idx === 0 ? 'disabled' : ''}>&uarr;</button>
            <button id="wpPopDownBtn" class="btn btn-sm" style="font-size:10px; padding:3px 7px;" ${locked || idx >= State.waypoints.length - 1 ? 'disabled' : ''}>&darr;</button>
            <button id="wpPopDelBtn" class="btn btn-sm" style="font-size:10px; padding:3px 7px; color:#dc2626; border-color:#fca5a5;" ${locked ? 'disabled' : ''}>Del</button>
          </div>
        </div>
      `;

      const Mgl = maplibregl || window.maplibregl;
      const popup = new Mgl.Popup().setLngLat([wp.lon, wp.lat]).setHTML(popupHtml).addTo(map);
      setTimeout(() => {
        document.getElementById('wpPopScheduleBtn')?.addEventListener('click', () => {
          if (typeof selectPanCallbacks.switchDrawerTab === 'function') {
            selectPanCallbacks.switchDrawerTab('schedule');
          }
          popup.remove();
        });
        document.getElementById('wpPopUpBtn')?.addEventListener('click', () => {
          if (!ensureRouteEditable('reorder waypoints')) return;
          if (typeof selectPanCallbacks.moveWaypoint === 'function') {
            selectPanCallbacks.moveWaypoint(idx, -1);
          }
          popup.remove();
        });
        document.getElementById('wpPopDownBtn')?.addEventListener('click', () => {
          if (!ensureRouteEditable('reorder waypoints')) return;
          if (typeof selectPanCallbacks.moveWaypoint === 'function') {
            selectPanCallbacks.moveWaypoint(idx, 1);
          }
          popup.remove();
        });
        document.getElementById('wpPopDelBtn')?.addEventListener('click', () => {
          if (!ensureRouteEditable('delete waypoints')) return;
          if (typeof selectPanCallbacks.deleteWaypoint === 'function') {
            selectPanCallbacks.deleteWaypoint(idx);
          }
          popup.remove();
        });
      }, 40);
      return;
    }
  }

  // 2. Route Legs (Selection + Leg Inspector Popup)
  const legFeats = map.queryRenderedFeatures(e.point, { layers: ['route-legs-line'] });
  if (legFeats.length > 0) {
    const legIdx = Number(legFeats[0].properties?.legIndex);
    if (!isNaN(legIdx) && legIdx >= 0 && legIdx < State.waypoints.length - 1) {
      const wp1 = State.waypoints[legIdx];
      const wp2 = State.waypoints[legIdx + 1];
      if (typeof selectPanCallbacks.selectLeg === 'function') {
        selectPanCallbacks.selectLeg(legIdx, { flyTo: false });
      }
      if (State.activeTool === 'edit-wp' && typeof selectPanCallbacks.switchDrawerTab === 'function') {
        selectPanCallbacks.switchDrawerTab('schedule');
      }
      const dist = calculateDistanceNM([wp1.lon, wp1.lat], [wp2.lon, wp2.lat]);
      const brg = dist >= 0.001 ? `${calculateBearing([wp1.lon, wp1.lat], [wp2.lon, wp2.lat]).toFixed(1).padStart(5, '0')}°T` : '—';
      const spd = parseFloat(wp1.speed) || State.vessel.serviceSpeed || 10.0;
      const mins = Math.round((dist / spd) * 60);
      const durStr = `${Math.floor(mins / 60).toString().padStart(2, '0')}h ${(mins % 60).toString().padStart(2, '0')}m`;

      const popupHtml = `
        <div style="font-family:var(--font-sans); padding:6px 10px; font-size:12px; min-width:225px;">
          <div style="font-weight:700; color:#0284c7; margin-bottom:4px;">LEG ${(legIdx + 1).toString().padStart(2, '0')}: ${escapeHtml(wp1.name)} &rarr; ${escapeHtml(wp2.name)}</div>
          <div style="font-size:11px; color:#0f172a; font-family:'JetBrains Mono',monospace; font-variant-numeric:tabular-nums; line-height:1.5;">
            <div>Course: <strong>${brg}</strong> &middot; Dist: <strong>${dist.toFixed(2)} NM</strong></div>
            <div>Speed: <strong>${spd.toFixed(1)} kts</strong> &middot; ETE: <strong>${durStr}</strong></div>
            <div>XTE: P ${Number(wp1.xtePort)} NM / S ${Number(wp1.xteStbd)} NM</div>
          </div>
          <button id="legPopScheduleBtn" class="btn btn-sm" style="margin-top:8px; width:100%; font-size:10px; padding:3px 6px;">
            Inspect in Schedule Drawer
          </button>
        </div>
      `;

      const popup = new (maplibregl || window.maplibregl).Popup().setLngLat(e.lngLat).setHTML(popupHtml).addTo(map);
      setTimeout(() => {
        document.getElementById('legPopScheduleBtn')?.addEventListener('click', () => {
          if (typeof selectPanCallbacks.switchDrawerTab === 'function') {
            selectPanCallbacks.switchDrawerTab('schedule');
          }
          popup.remove();
        });
      }, 40);
      return;
    }
  }

  if (State.activeTool === 'edit-wp') {
    return;
  }

  // 3. User Tactical Nav Markers
  const markerFeats = map.queryRenderedFeatures(e.point, { layers: ['nav-markers-pins'] });
  if (markerFeats.length > 0) {
    const feat = markerFeats[0];
    const props = feat.properties;
    const coord = feat.geometry.coordinates;
    const locked = isRouteLocked(State);

    const popupHtml = `
      <div style="font-family:var(--font-sans); padding:6px 10px; font-size:12px; min-width:210px;">
        <div style="font-weight:700; color:#7e22ce; margin-bottom:4px;">${escapeHtml(props.name)}</div>
        <div style="font-size:10px; color:#64748b; font-family:'JetBrains Mono',monospace; font-variant-numeric:tabular-nums;">${formatMaritimeCoord(coord[1], coord[0])}</div>
        <button id="delNavMarkerBtn" class="btn btn-sm" style="margin-top:8px; width:100%; color:#dc2626; border-color:#fca5a5; font-size:10px; padding:3px 6px;" ${locked ? 'disabled' : ''}>
          ${locked ? 'Locked (Submitted)' : 'Remove Tactical Marker'}
        </button>
      </div>
    `;

    const popup = new (maplibregl || window.maplibregl).Popup().setLngLat(coord).setHTML(popupHtml).addTo(map);
    setTimeout(() => {
      const btn = document.getElementById('delNavMarkerBtn');
      if (btn) {
        btn.addEventListener('click', () => {
          if (!ensureRouteEditable('remove tactical markers')) return;
          deleteNavMarker(props.id, props.name);
          popup.remove();
        });
      }
    }, 50);
    return;
  }

  // 4. User No-Go Areas
  if (inspectNoGoAtPoint(e.point, e.lngLat)) {
    return;
  }

  // 5. Parallel Index (PI) Clearing Lines
  const piFeats = map.queryRenderedFeatures(e.point, {
    layers: ['pi-lines-line', 'pi-landmark-rings', 'pi-lines-labels']
  });
  if (piFeats.length > 0) {
    const props = piFeats[0].properties || {};
    const sideText = props.side === 'ON TRACK' ? 'ON TRACK' : `${props.side || ''}`;
    const locked = isRouteLocked(State);
    const popupHtml = `
      <div style="font-family:var(--font-sans); padding:6px 10px; font-size:12px; min-width:225px;">
        <div style="font-weight:800; color:#0891b2; margin-bottom:4px;">${escapeHtml(props.label || 'PI LINE')} ${sideText ? `(${escapeHtml(sideText)})` : ''}</div>
        <div style="font-size:11px; font-weight:600; color:#0f172a;">Ref: ${escapeHtml(props.landmarkName || 'Landmark')}</div>
        <div style="font-size:10px; color:#475569; font-family:'JetBrains Mono',monospace; font-variant-numeric:tabular-nums; margin-top:2px;">
          Track: ${escapeHtml(props.legLabel || '')} (${Number(props.course || 0).toFixed(1).padStart(5, '0')}°T)
        </div>
        <button id="delPiLineBtn" class="btn btn-sm" style="margin-top:8px; width:100%; color:#dc2626; border-color:#fca5a5; font-size:10px; padding:3px 6px;" ${locked ? 'disabled' : ''}>
          ${locked ? 'Locked (Submitted)' : 'Remove Parallel Index Line'}
        </button>
      </div>
    `;

    const popup = new (maplibregl || window.maplibregl).Popup().setLngLat(e.lngLat).setHTML(popupHtml).addTo(map);
    setTimeout(() => {
      const btn = document.getElementById('delPiLineBtn');
      if (btn && props.id) {
        btn.addEventListener('click', () => {
          if (!ensureRouteEditable('remove Parallel Index lines')) return;
          deleteParallelIndexLine(props.id);
          popup.remove();
        });
      }
    }, 50);
    return;
  }

  // 6. Static Initial Position Vessel Reference Symbol
  const vesselFeatures = map.queryRenderedFeatures(e.point, {
    layers: ['scenario-vessel-symbol', 'scenario-vessel-hull-fill', 'scenario-vessel-hull-outline']
  });
  if (vesselFeatures.length > 0) {
    const props = vesselFeatures[0].properties || {};
    const hdgStr = isFinite(Number(props.heading))
      ? `${Math.round(Number(props.heading)).toString().padStart(3, '0')}°T`
      : '236°T';
    const vesselHtml = `
      <div style="font-family:var(--font-sans); padding:8px 12px; font-size:12px; min-width:220px;">
        <div style="font-weight:700; color:#0369a1; margin-bottom:4px;">${escapeHtml(props.vesselName || 'OWN SHIP')} · INITIAL REF</div>
        <div style="font-family:'JetBrains Mono',monospace; font-variant-numeric:tabular-nums; font-size:11px; color:#0f172a;">Heading: <strong>${hdgStr}</strong> · LOA ${Number(props.loa || 190).toFixed(0)}m × ${Number(props.beam || 32.2).toFixed(1)}m</div>
        <div style="font-family:'JetBrains Mono',monospace; font-variant-numeric:tabular-nums; font-size:10px; color:#475569; margin-top:3px;">${formatMaritimeCoord(Number(props.lat), Number(props.lon))}</div>
        <div style="font-size:10px; color:#64748b; margin-top:4px;">Static appraisal reference for laying out WP 1.</div>
      </div>
    `;
    new (maplibregl || window.maplibregl).Popup()
      .setLngLat([Number(props.lon), Number(props.lat)])
      .setHTML(vesselHtml)
      .addTo(map);
    return;
  }

  // 7. Stacked Chart Feature & Coordinate Inspection
  inspectChartPoint(e, false);
}

export function inspectNoGoAtPoint(point, lngLat) {
  const map = getMap();
  if (!map || !point || !map.getLayer('nogo-fill')) return false;
  const nogoFeats = map.queryRenderedFeatures(point, { layers: ['nogo-fill', 'nogo-line'].filter(id => !!map.getLayer(id)) });
  if (!nogoFeats || nogoFeats.length === 0) return false;

  const props = nogoFeats[0].properties || {};
  const nogoObj = State.noGoAreas.find(ng => ng.id === props.id || ng.name === props.name);
  const pos = Array.isArray(lngLat) ? { lng: lngLat[0], lat: lngLat[1] } : lngLat;
  const locked = isRouteLocked(State);

  const popupHtml = `
    <div style="font-family:var(--font-sans); padding:6px 10px; font-size:12px; min-width:225px;">
      <div style="font-weight:700; color:#dc2626; margin-bottom:4px;">NO-GO RESTRICTED AREA</div>
      <div style="font-weight:600; color:#0f172a;">${escapeHtml(props.name || 'No-Go Area')}</div>
      ${props.desc ? `<div style="font-size:10px; color:#475569; margin-top:2px;">${escapeHtml(props.desc)}</div>` : ''}
      <div style="font-size:10px; color:#64748b; font-family:'JetBrains Mono',monospace; margin-top:4px;">${formatMaritimeCoord(pos.lat, pos.lng)}</div>
      <button id="delNoGoAreaBtn" class="btn btn-sm" style="margin-top:8px; width:100%; color:#dc2626; border-color:#fca5a5; font-size:10px; padding:3px 6px;" ${locked ? 'disabled' : ''}>
        ${locked ? 'Locked (Submitted)' : 'Delete No-Go Area'}
      </button>
    </div>
  `;

  const popup = new (maplibregl || window.maplibregl).Popup().setLngLat([pos.lng, pos.lat]).setHTML(popupHtml).addTo(map);
  setTimeout(() => {
    const btn = document.getElementById('delNoGoAreaBtn');
    if (btn && nogoObj) {
      btn.addEventListener('click', () => {
        if (!ensureRouteEditable('delete No-Go areas')) return;
        deleteNoGoArea(nogoObj.id);
        popup.remove();
      });
    }
  }, 50);
  return true;
}

export function inspectChartPoint(e, showFallbackIfEmpty = true) {
  const map = getMap();
  if (!map || !e || !e.point) return false;

  const inspectLayers = [
    'hazards-wrecks-circles',
    'atons-circles',
    'soundings-labels',
    'scenario-bounds-points',
    'tss-lanes-fill',
    'depth-areas-fill',
    'land-areas-fill'
  ].filter(id => !!map.getLayer(id));

  const chartHits = inspectLayers.length > 0
    ? map.queryRenderedFeatures(e.point, { layers: inspectLayers })
    : [];

  if (chartHits.length === 0) {
    if (showFallbackIfEmpty) {
      const emptyHtml = `
        <div style="font-family:var(--font-sans); padding:8px 12px; font-size:12px; min-width:220px;">
          <strong style="color:#0284c7;">Open Chart Sea Area</strong>
          <div style="font-size:10.5px; color:#475569; margin-top:3px;">No S-57 polygon/object attributes at clicked cursor point.</div>
          <div style="font-family:'JetBrains Mono',monospace; font-size:10px; color:#0f172a; margin-top:4px;">${formatMaritimeCoord(e.lngLat.lat, e.lngLat.lng)}</div>
        </div>
      `;
      new (maplibregl || window.maplibregl).Popup().setLngLat(e.lngLat).setHTML(emptyHtml).addTo(map);
    }
    return false;
  }

  const safetyDepth = parseFloat(State.safetyDepth) || 9.8;
  const seen = new Set();
  const items = [];

  chartHits.forEach((f) => {
    const info = describeChartFeature(f, safetyDepth);
    const sig = `${info.cls}|${info.title}|${info.detail}`;
    if (!seen.has(sig)) {
      seen.add(sig);
      items.push(info);
    }
  });

  const primary = items[0];
  const stackedHtml = items.length > 1
    ? `<div style="margin-top:6px; padding-top:6px; border-top:1px dashed #cbd5e1; display:flex; flex-direction:column; gap:4px;">
        <div style="font-size:9.5px; font-weight:700; color:#64748b; text-transform:uppercase;">Stacked Layers (${items.length})</div>
        ${items.slice(1, 5).map(it => `
          <div style="font-size:10.5px; color:#334155;">
            <span style="font-family:'JetBrains Mono',monospace; font-weight:700; color:${it.badgeColor};">[${escapeHtml(it.badgeText)}]</span>
            ${escapeHtml(it.title)}
            ${it.detail ? `<div style="font-size:9.5px; color:#64748b;">${escapeHtml(it.detail)}</div>` : ''}
          </div>
        `).join('')}
      </div>`
    : '';

  const inspectHtml = `
    <div style="font-family:var(--font-sans); padding:8px 12px; font-size:12px; min-width:230px; max-width:300px;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:4px;">
        <strong style="color:#0f172a;">${escapeHtml(primary.title)}</strong>
        <span style="font-family:'JetBrains Mono',monospace; font-size:9.5px; font-weight:700; color:${primary.badgeColor};">${escapeHtml(primary.badgeText)}</span>
      </div>
      ${primary.detail ? `<div style="font-size:10.5px; color:#334155; margin-bottom:4px;">${escapeHtml(primary.detail)}</div>` : ''}
      <div style="font-family:'JetBrains Mono',monospace; font-variant-numeric:tabular-nums; font-size:10px; color:#475569;">
        ${formatMaritimeCoord(e.lngLat.lat, e.lngLat.lng)}<br/>
        <span style="color:#64748b;">(${e.lngLat.lat.toFixed(5)}°, ${e.lngLat.lng.toFixed(5)}°)</span>
      </div>
      ${stackedHtml}
    </div>
  `;

  new (maplibregl || window.maplibregl).Popup()
    .setLngLat(e.lngLat)
    .setHTML(inspectHtml)
    .addTo(map);
  return true;
}

export function handleCoordInspectClick(e) {
  const map = getMap();
  if (!map || !e || !e.lngLat) return;
  const { lat, lng } = e.lngLat;

  const inspectLayers = [
    'hazards-wrecks-circles',
    'atons-circles',
    'soundings-labels',
    'tss-lanes-fill',
    'depth-areas-fill',
    'land-areas-fill'
  ].filter(id => !!map.getLayer(id));
  const hits = inspectLayers.length > 0 ? map.queryRenderedFeatures(e.point, { layers: inspectLayers }) : [];
  const safetyDepth = parseFloat(State.safetyDepth) || 9.8;
  const featureLine = hits.length > 0 ? describeChartFeature(hits[0], safetyDepth) : null;

  const locked = isRouteLocked(State);
  const popupHtml = `
    <div style="font-family:var(--font-sans); padding:8px 12px; font-size:12px; min-width:255px;">
      <div style="font-weight:700; color:#0284c7; margin-bottom:4px;">COORDINATE INSPECTION (WGS84)</div>
      <div style="font-family:'JetBrains Mono',monospace; font-variant-numeric:tabular-nums; font-size:10.5px; color:#0f172a; line-height:1.5;">
        <div><strong>DDM:</strong> ${formatMaritimeCoord(lat, lng)}</div>
        <div><strong>DMS:</strong> ${formatDms(lat, true)}, ${formatDms(lng, false)}</div>
        <div><strong>DD:</strong> ${lat.toFixed(6)}°, ${lng.toFixed(6)}°</div>
      </div>
      ${featureLine ? `
        <div style="margin-top:6px; padding-top:5px; border-top:1px dashed #cbd5e1; font-size:10.5px; color:#334155;">
          <strong style="color:${featureLine.badgeColor};">[${escapeHtml(featureLine.badgeText)}]</strong> ${escapeHtml(featureLine.title)}
          ${featureLine.detail ? `<div style="font-size:9.5px; color:#64748b;">${escapeHtml(featureLine.detail)}</div>` : ''}
        </div>` : ''}
      <div style="display:flex; gap:5px; margin-top:8px;">
        <button id="coordPopAddWpBtn" class="btn btn-sm btn-primary" style="font-size:10px; padding:3px 8px; flex:1;" ${locked ? 'disabled' : ''}>+ Plot WP Here</button>
        <button id="coordPopSearchBtn" class="btn btn-sm" style="font-size:10px; padding:3px 8px;">Coord Jump...</button>
      </div>
    </div>
  `;

  const popup = new (maplibregl || window.maplibregl).Popup().setLngLat([lng, lat]).setHTML(popupHtml).addTo(map);
  setTimeout(() => {
    document.getElementById('coordPopAddWpBtn')?.addEventListener('click', () => {
      if (!ensureRouteEditable('add waypoints')) return;
      if (typeof selectPanCallbacks.addWaypoint === 'function') {
        selectPanCallbacks.addWaypoint(lat, lng);
      }
      popup.remove();
    });
    document.getElementById('coordPopSearchBtn')?.addEventListener('click', () => {
      if (typeof selectPanCallbacks.openCoordInspector === 'function') {
        selectPanCallbacks.openCoordInspector({ lat, lon: lng });
      }
      popup.remove();
    });
  }, 40);
}

export function attachSelectPanEvents(map) {
  if (!map) return;

  let draggedWpIndex = null;

  const handleWaypointMouseDown = (e) => {
    if (State.activeTool !== 'select' && State.activeTool !== 'edit-wp') return;
    const features = map.queryRenderedFeatures(e.point, {
      layers: ['route-waypoints-circles', 'route-waypoints-labels']
    });
    if (features.length === 0) return;

    // Irreversible submission lock: prevent dragging waypoints when route is submitted
    if (isRouteLocked(State)) {
      const idx = Number(features[0].properties.index);
      if (typeof selectPanCallbacks.selectWaypoint === 'function') {
        selectPanCallbacks.selectWaypoint(idx, { flyTo: false });
      }
      const startX = e.originalEvent?.clientX ?? e.point?.x ?? 0;
      const startY = e.originalEvent?.clientY ?? e.point?.y ?? 0;
      let warned = false;
      const detectDragAttempt = (moveEv) => {
        if (warned) return;
        const dx = (moveEv.clientX || 0) - startX;
        const dy = (moveEv.clientY || 0) - startY;
        if (Math.hypot(dx, dy) > 8) {
          warned = true;
          ensureRouteEditable('reposition waypoints');
        }
      };
      const endDetect = () => {
        window.removeEventListener('mousemove', detectDragAttempt);
        window.removeEventListener('mouseup', endDetect);
      };
      window.addEventListener('mousemove', detectDragAttempt);
      window.addEventListener('mouseup', endDetect);
      return;
    }

    e.preventDefault();
    const parsedIdx = Number(features[0].properties?.index);
    if (isNaN(parsedIdx) || parsedIdx < 0 || parsedIdx >= State.waypoints.length) return;
    draggedWpIndex = parsedIdx;
    if (typeof selectPanCallbacks.selectWaypoint === 'function') {
      selectPanCallbacks.selectWaypoint(draggedWpIndex, { flyTo: false });
    }
    const dragStartSnapshot = createHistorySnapshot();
    const origLat = State.waypoints[draggedWpIndex].lat;
    const origLon = State.waypoints[draggedWpIndex].lon;
    map.dragPan.disable();
    map.getCanvas().style.cursor = 'grabbing';

    const onMouseMove = (moveEvent) => {
      if (draggedWpIndex === null || isRouteLocked(State)) return;
      let lngLat = moveEvent?.lngLat;
      if (!lngLat && typeof moveEvent?.clientX === 'number' && typeof moveEvent?.clientY === 'number') {
        const canvas = map.getCanvas();
        const rect = canvas?.getBoundingClientRect?.();
        if (rect) {
          lngLat = map.unproject([
            moveEvent.clientX - rect.left,
            moveEvent.clientY - rect.top
          ]);
        }
      }
      if (!lngLat || !isFinite(lngLat.lng) || !isFinite(lngLat.lat)) return;
      const { lng, lat } = lngLat;
      State.waypoints[draggedWpIndex].lat = lat;
      State.waypoints[draggedWpIndex].lon = lng;

      if (typeof selectPanCallbacks.renderRoute === 'function') {
        selectPanCallbacks.renderRoute();
      }

      const row = document.getElementById(`passage-row-${draggedWpIndex}`);
      if (row) {
        const latInput = row.querySelector('.lat-input');
        const lonInput = row.querySelector('.lon-input');
        if (latInput) latInput.value = formatMaritimeLat(lat);
        if (lonInput) lonInput.value = formatMaritimeLon(lon);
      }

      const cursorEl = document.getElementById('cursorLatLon');
      if (cursorEl) cursorEl.textContent = formatMaritimeCoord(lat, lng);

      if (typeof selectPanCallbacks.updatePassageCalculations === 'function') {
        selectPanCallbacks.updatePassageCalculations();
      }
    };

    const onMouseUp = () => {
      if (draggedWpIndex === null) return;
      const movedWp = State.waypoints[draggedWpIndex];
      const didMove = !isRouteLocked(State) && movedWp && (movedWp.lat !== origLat || movedWp.lon !== origLon);
      draggedWpIndex = null;
      map.dragPan.enable();
      map.getCanvas().style.cursor = State.activeTool === 'edit-wp' ? 'pointer' : '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);

      if (didMove) {
        pushUndoSnapshot(dragStartSnapshot);
        saveActiveSession(State);
      }
      if (typeof selectPanCallbacks.updatePassageCalculations === 'function') {
        selectPanCallbacks.updatePassageCalculations();
      }
      if (typeof selectPanCallbacks.triggerSafetyCheck === 'function') {
        selectPanCallbacks.triggerSafetyCheck(true);
      }
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  map.on('mousedown', 'route-waypoints-circles', handleWaypointMouseDown);
  map.on('mousedown', 'route-waypoints-labels', handleWaypointMouseDown);

  ['route-waypoints-circles', 'route-waypoints-labels'].forEach((layerId) => {
    map.on('mouseenter', layerId, () => {
      if (State.activeTool === 'select' || State.activeTool === 'edit-wp') {
        map.getCanvas().style.cursor = isRouteLocked(State) ? 'pointer' : 'move';
      }
    });
    map.on('mouseleave', layerId, () => {
      if (State.activeTool === 'select') map.getCanvas().style.cursor = '';
      if (State.activeTool === 'edit-wp') map.getCanvas().style.cursor = 'pointer';
    });
  });

  ['route-legs-line', 'hazards-wrecks-circles', 'atons-circles', 'scenario-bounds-points'].forEach((layerId) => {
    map.on('mouseenter', layerId, () => {
      if (State.activeTool === 'select' || (State.activeTool === 'edit-wp' && layerId === 'route-legs-line')) {
        map.getCanvas().style.cursor = 'pointer';
      } else if (State.activeTool === 'inspect-feature') {
        map.getCanvas().style.cursor = 'pointer';
      }
    });
    map.on('mouseleave', layerId, () => {
      if (State.activeTool === 'select') map.getCanvas().style.cursor = '';
      if (State.activeTool === 'edit-wp') map.getCanvas().style.cursor = 'pointer';
      if (State.activeTool === 'inspect-feature') map.getCanvas().style.cursor = 'help';
    });
  });
}
