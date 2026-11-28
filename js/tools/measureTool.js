/**
 * js/tools/measureTool.js
 * EBL/VRM Range & Bearing caliper tool: real-time distance (NM & meters),
 * true bearing, reciprocal bearing, steaming time estimation, and click pinning.
 */

import {
  State,
  calculateBearing,
  calculateDistanceNM,
  showToast
} from '../state.js';

import {
  getMap,
  updateMeasureLine
} from '../chartEngine.js';

let measureVariant = 'both';

export function isMeasureTool(toolName) {
  return toolName === 'measure' || toolName === 'measure-dist' || toolName === 'measure-brg';
}

export function activateMeasureTool(map, variant = 'both') {
  measureVariant = variant;
  const hud = document.getElementById('caliper-hud');
  if (hud) {
    hud.dataset.variant = variant;
    hud.classList.toggle('focus-dist', variant === 'distance');
    hud.classList.toggle('focus-brg', variant === 'bearing');
  }
  const titleEl = document.getElementById('caliperHudTitle');
  if (titleEl) {
    titleEl.textContent = variant === 'distance'
      ? 'DISTANCE MEASUREMENT (VRM)'
      : (variant === 'bearing' ? 'BEARING MEASUREMENT (EBL)' : 'EBL / VRM MEASUREMENT');
  }
  if (!map) return;
  map.getCanvas().style.cursor = 'crosshair';
}

export function clearMeasureTool() {
  const map = getMap();
  State.measureStart = null;
  State.measurePinned = false;
  const hud = document.getElementById('caliper-hud');
  if (hud) {
    hud.classList.remove('active', 'focus-dist', 'focus-brg');
  }
  if (map && map.getSource('measure-source')) {
    map.getSource('measure-source').setData({ type: 'FeatureCollection', features: [] });
  }
}

export function handleMeasureClick(lng, lat) {
  if (!State.measureStart || State.measurePinned) {
    State.measureStart = [lng, lat];
    State.measurePinned = false;
    const hud = document.getElementById('caliper-hud');
    if (hud) hud.classList.add('active');
    updateMeasureLine([lng, lat], [lng, lat], 0, 0);
  } else {
    State.measurePinned = true;
    const p1 = State.measureStart;
    const p2 = [lng, lat];
    const dist = calculateDistanceNM(p1, p2);
    const brg = calculateBearing(p1, p2);
    updateMeasureLine(p1, p2, brg, dist);
    const label = measureVariant === 'distance'
      ? `Distance: ${dist.toFixed(2)} NM (${Math.round(dist * 1852).toLocaleString()} m) · ${brg.toFixed(1)}°T (Pinned)`
      : (measureVariant === 'bearing'
        ? `Bearing: ${brg.toFixed(1).padStart(5, '0')}°T (Recip ${(brg + 180) % 360 | 0}°) · ${dist.toFixed(2)} NM (Pinned)`
        : `EBL/VRM: ${brg.toFixed(1)}°T · ${dist.toFixed(2)} NM (Pinned)`);
    showToast(label, 'info');
  }
}

export function handleMeasureMouseMove(lng, lat) {
  if (!isMeasureTool(State.activeTool) || !State.measureStart || State.measurePinned) return;
  const p1 = State.measureStart;
  const p2 = [lng, lat];
  const dist = calculateDistanceNM(p1, p2);
  const meters = Math.round(dist * 1852);
  const brg = calculateBearing(p1, p2);
  const recip = (brg + 180) % 360;
  const activeSpeed = State.vessel.serviceSpeed > 0 ? State.vessel.serviceSpeed : 10.0;
  const hours = dist / activeSpeed;
  const totalMins = Math.round(hours * 60);
  const hh = Math.floor(totalMins / 60);
  const mm = totalMins % 60;

  const speedRefEl = document.getElementById('caliperSpeedRef');
  const distEl = document.getElementById('caliperDist');
  const metersEl = document.getElementById('caliperMeters');
  const brgEl = document.getElementById('caliperBearing');
  const recipEl = document.getElementById('caliperRecip');
  const timeEl = document.getElementById('caliperTime');

  if (speedRefEl) speedRefEl.textContent = activeSpeed.toFixed(1);
  if (distEl) distEl.textContent = `${dist.toFixed(2)} NM`;
  if (metersEl) metersEl.textContent = `${meters.toLocaleString()} m`;
  if (brgEl) brgEl.textContent = `${brg.toFixed(1).padStart(5, '0')}°T`;
  if (recipEl) recipEl.textContent = `${recip.toFixed(1).padStart(5, '0')}°T`;
  if (timeEl) timeEl.textContent = `${hh.toString().padStart(2, '0')}h ${mm.toString().padStart(2, '0')}m`;

  updateMeasureLine(p1, p2, brg, dist);
}
