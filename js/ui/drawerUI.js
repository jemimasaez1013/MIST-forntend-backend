/**
 * js/ui/drawerUI.js
 * Presentation controller for #right-drawer collapse/expand, tab switching,
 * Route Review safety filter buttons, schedule scroll targeting, and the
 * S-57 Chart Layers & Object Inspector modal/drawer contents.
 */

import {
  State,
  escapeHtml,
  showToast
} from '../state.js';

import {
  LAYER_LABELS,
  getChartInventory,
  getInspectableObjects,
  applyLayerVisibility,
  syncAllLayerVisibility,
  resetAllLayerVisibility,
  parseInspectCoordinate,
  flyToChartCoordinate
} from '../chartInspector.js';

const TAB_CONTENT_IDS = {
  appraisal: 'tabAppraisal',
  schedule: 'tabSchedule',
  safety: 'tabSafety',
  export: 'tabExport'
};

let drawerResizeTimer = null;
let drawerTransitionHandler = null;
let activeObjectFilter = 'all';
let activeSearchQuery = '';
let inspectorStateChangeCallback = null;

function notifyInspectorState(detail) {
  if (typeof inspectorStateChangeCallback === 'function') {
    inspectorStateChangeCallback(detail);
  }
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mist:inspector-state', { detail }));
  }
}

export function isDrawerOpen() {
  if (typeof document === 'undefined') return false;
  const drawer = document.getElementById('right-drawer');
  return Boolean(drawer && !drawer.classList.contains('collapsed'));
}

export function syncMapSizeOnDrawerTransition(onResize) {
  if (typeof document === 'undefined') return;
  const drawer = document.getElementById('right-drawer');
  const triggerResize = () => {
    if (typeof onResize === 'function') onResize();
  };

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(triggerResize);
  } else {
    triggerResize();
  }

  if (drawerResizeTimer) {
    clearTimeout(drawerResizeTimer);
    drawerResizeTimer = null;
  }

  if (drawer) {
    if (drawerTransitionHandler) {
      drawer.removeEventListener('transitionend', drawerTransitionHandler);
      drawerTransitionHandler = null;
    }
    drawerTransitionHandler = (event) => {
      if (event.target !== drawer || event.propertyName !== 'transform') return;
      drawer.removeEventListener('transitionend', drawerTransitionHandler);
      drawerTransitionHandler = null;
      if (drawerResizeTimer) {
        clearTimeout(drawerResizeTimer);
        drawerResizeTimer = null;
      }
      triggerResize();
    };
    drawer.addEventListener('transitionend', drawerTransitionHandler);
  }

  drawerResizeTimer = setTimeout(() => {
    drawerResizeTimer = null;
    if (drawer && drawerTransitionHandler) {
      drawer.removeEventListener('transitionend', drawerTransitionHandler);
      drawerTransitionHandler = null;
    }
    triggerResize();
  }, 260);
}

function updateDrawerToggleChrome(isCollapsed) {
  if (typeof document === 'undefined') return;
  const drawerToggle = document.getElementById('drawer-toggle-btn');
  if (!drawerToggle) return;
  drawerToggle.setAttribute('aria-expanded', (!isCollapsed).toString());
  drawerToggle.title = isCollapsed ? 'Expand Workspace Drawer' : 'Collapse Workspace Drawer';
  drawerToggle.innerHTML = isCollapsed
    ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"></polyline></svg>'
    : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>';
}

export function setDrawerCollapsed(collapsed, { onResize, onToggle } = {}) {
  if (typeof document === 'undefined') return;
  const drawer = document.getElementById('right-drawer');
  const centerStage = document.getElementById('center-stage');
  const isCollapsed = Boolean(collapsed);

  if (drawer) {
    drawer.classList.toggle('collapsed', isCollapsed);
  }
  if (centerStage) {
    centerStage.classList.toggle('drawer-collapsed', isCollapsed);
  }
  updateDrawerToggleChrome(isCollapsed);

  if (typeof onToggle === 'function') {
    onToggle(isCollapsed);
  }
  syncMapSizeOnDrawerTransition(onResize);
}

export function switchDrawerTab(tabName = 'schedule', { onResize, onTabChanged } = {}) {
  if (typeof document === 'undefined') return;
  // The briefing lives in the Briefing pop-up now (Instructions button), not in a Workspace tab
  if (!TAB_CONTENT_IDS[tabName]) tabName = 'schedule';
  const drawer = document.getElementById('right-drawer');
  const centerStage = document.getElementById('center-stage');

  if (drawer && drawer.classList.contains('collapsed')) {
    drawer.classList.remove('collapsed');
    if (centerStage) centerStage.classList.remove('drawer-collapsed');
    updateDrawerToggleChrome(false);
    syncMapSizeOnDrawerTransition(onResize);
  }

  const targetId = TAB_CONTENT_IDS[tabName];

  document.querySelectorAll('.drawer-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tabName);
  });
  document.querySelectorAll('.drawer-content').forEach((c) => {
    c.classList.toggle('active', c.id === targetId);
  });

  if (typeof onTabChanged === 'function') {
    onTabChanged(tabName);
  }
}

export function setSafetyFilterActive(filterValue = 'all') {
  if (typeof document === 'undefined') return;
  const filterCtrl = document.getElementById('safetyFilterControl');
  if (!filterCtrl) return;
  filterCtrl.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === filterValue);
  });
}

export function scrollToScheduleTarget(elementId) {
  if (typeof document === 'undefined' || !elementId) return;
  const run = () => {
    document.getElementById(elementId)?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest'
    });
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(run);
  } else {
    run();
  }
}

export function renderChartInspectorModal() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('chartInspectorModal');
  if (!modal) return;

  const inv = getChartInventory();
  const summaryEl = document.getElementById('chartInspectorSummary');
  if (summaryEl) {
    const bboxStr = inv.bbox
      ? `${inv.bbox[1].toFixed(3)}° to ${inv.bbox[3].toFixed(3)}° Lat, ${inv.bbox[0].toFixed(3)}° to ${inv.bbox[2].toFixed(3)}° Lon`
      : 'Unavailable';
    summaryEl.innerHTML = `
      <div class="inspector-stat-card">
        <span class="k">Active Chart</span>
        <strong class="v">${escapeHtml(inv.chartName)}</strong>
      </div>
      <div class="inspector-stat-card">
        <span class="k">Chart Objects</span>
        <strong class="v font-mono">${inv.totalFeatures} features</strong>
      </div>
      <div class="inspector-stat-card">
        <span class="k">Safety Depth</span>
        <strong class="v font-mono" style="color:var(--accent);">${inv.safetyDepth.toFixed(1)} m</strong>
      </div>
      <div class="inspector-stat-card">
        <span class="k">Shoals &amp; Dangers</span>
        <strong class="v font-mono" style="color:${inv.counts.hazards + inv.counts.shoalDepth > 0 ? 'var(--warning)' : 'var(--success)'};">${inv.counts.hazards} hazards · ${inv.counts.shoalDepth} shoal areas · ${inv.counts.shoalSoundings} shoal spots</strong>
      </div>
      <div class="inspector-stat-card" style="grid-column: span 2;">
        <span class="k">Coverage Bounds (WGS84)</span>
        <span class="v font-mono" style="font-size:10.5px;">${bboxStr}</span>
      </div>
    `;
  }

  const layersGrid = document.getElementById('chartInspectorLayersList');
  if (layersGrid) {
    layersGrid.innerHTML = LAYER_LABELS.map((item) => {
      const checked = State.layerVisibility[item.key] !== false ? 'checked' : '';
      return `
        <label class="inspector-layer-row">
          <input type="checkbox" class="inspector-layer-toggle" data-layer-key="${item.key}" ${checked} />
          <div>
            <div class="inspector-layer-title">${escapeHtml(item.title)}</div>
            <div class="inspector-layer-hint">${escapeHtml(item.hint)}</div>
          </div>
        </label>
      `;
    }).join('');

    layersGrid.querySelectorAll('.inspector-layer-toggle').forEach((cb) => {
      cb.addEventListener('change', () => {
        applyLayerVisibility(cb.dataset.layerKey, cb.checked);
      });
    });
  }

  const objectsList = document.getElementById('chartInspectorObjectsList');
  const countEl = document.getElementById('chartInspectorObjectCount');
  if (objectsList) {
    const items = getInspectableObjects(activeObjectFilter, activeSearchQuery);
    if (countEl) countEl.textContent = `${items.length} object(s)`;

    if (items.length === 0) {
      objectsList.innerHTML = `
        <div style="text-align:center; padding:18px; color:var(--text-muted); font-size:11px;">
          No matching chart objects found for current filter.
        </div>
      `;
    } else {
      objectsList.innerHTML = items.map((obj) => `
        <div class="inspector-obj-row">
          <div style="min-width:0; flex:1;">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span class="inspector-obj-badge ${obj.badgeSeverity}">${escapeHtml(obj.cls)}</span>
              <strong style="font-size:11.5px; color:var(--text-primary);">${escapeHtml(obj.title)}</strong>
            </div>
            <div style="font-size:10.5px; color:var(--text-secondary); margin-top:2px;">${escapeHtml(obj.metricText)}</div>
            <div class="font-mono" style="font-size:10px; color:var(--text-muted); margin-top:1px;">${escapeHtml(obj.coordText)}</div>
          </div>
          <button type="button" class="btn btn-sm inspector-fly-btn" data-lon="${obj.coord[0]}" data-lat="${obj.coord[1]}">Fly To</button>
        </div>
      `).join('');

      objectsList.querySelectorAll('.inspector-fly-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const lon = parseFloat(btn.dataset.lon);
          const lat = parseFloat(btn.dataset.lat);
          if (flyToChartCoordinate(lon, lat, { minZoom: 13.5, duration: 700 })) {
            closeChartInspectorModal();
          }
        });
      });
    }
  }
}

export function openChartInspectorModal(options = {}) {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('chartInspectorModal');
  if (!modal) return;

  const { section = null, filter = null, lat = null, lon = null } = options;

  if (filter) {
    activeObjectFilter = filter;
    const filterGroup = document.getElementById('chartInspectorFilterControl');
    if (filterGroup) {
      filterGroup.querySelectorAll('button').forEach((b) => {
        b.classList.toggle('active', b.dataset.cat === filter);
      });
    }
  }

  if (lat !== null && isFinite(Number(lat))) {
    const latInput = document.getElementById('chartInspectorLatInput');
    if (latInput) latInput.value = Number(lat).toFixed(6);
  }
  if (lon !== null && isFinite(Number(lon))) {
    const lonInput = document.getElementById('chartInspectorLonInput');
    if (lonInput) lonInput.value = Number(lon).toFixed(6);
  }

  renderChartInspectorModal();
  modal.classList.add('active');

  notifyInspectorState({
    open: true,
    section: section || 'layers',
    filter: activeObjectFilter
  });

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const target = section === 'objects'
        ? document.getElementById('chartInspectorObjectsList')
        : (section === 'coord'
          ? document.getElementById('chartInspectorLatInput')
          : document.getElementById('chartInspectorLayersList'));
      target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }
}

export function isChartInspectorOpen() {
  if (typeof document === 'undefined') return false;
  const modal = document.getElementById('chartInspectorModal');
  return Boolean(modal && modal.classList.contains('active'));
}

export function closeChartInspectorModal() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('chartInspectorModal');
  if (!modal || !modal.classList.contains('active')) return;
  modal.classList.remove('active');
  notifyInspectorState({ open: false });
}

export function refreshChartInspector() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('chartInspectorModal');
  if (modal && modal.classList.contains('active')) {
    renderChartInspectorModal();
  }
}

export function wireChartInspectorEvents({ onInspectorStateChange } = {}) {
  if (typeof onInspectorStateChange === 'function') {
    inspectorStateChangeCallback = onInspectorStateChange;
  }
  if (typeof document === 'undefined') return;

  const modal = document.getElementById('chartInspectorModal');
  const closeBtn = document.getElementById('chartInspectorCloseBtn');
  const closeBottomBtn = document.getElementById('chartInspectorDoneBtn');
  const searchInput = document.getElementById('chartInspectorSearch');
  const filterGroup = document.getElementById('chartInspectorFilterControl');
  const coordGoBtn = document.getElementById('chartInspectorCoordGoBtn');
  const latInput = document.getElementById('chartInspectorLatInput');
  const lonInput = document.getElementById('chartInspectorLonInput');
  const resetLayersBtn = document.getElementById('chartInspectorResetLayersBtn');

  if (closeBtn && modal) {
    closeBtn.addEventListener('click', closeChartInspectorModal);
  }
  if (closeBottomBtn && modal) {
    closeBottomBtn.addEventListener('click', closeChartInspectorModal);
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      activeSearchQuery = searchInput.value;
      renderChartInspectorModal();
    });
  }

  if (filterGroup) {
    filterGroup.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterGroup.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        activeObjectFilter = btn.dataset.cat || 'all';
        renderChartInspectorModal();
      });
    });
  }

  if (resetLayersBtn) {
    resetLayersBtn.addEventListener('click', () => {
      resetAllLayerVisibility();
      renderChartInspectorModal();
      showToast('All chart layers are shown again.', 'info', 2000);
    });
  }

  if (coordGoBtn && latInput && lonInput) {
    coordGoBtn.addEventListener('click', () => {
      const parsed = parseInspectCoordinate(latInput.value, lonInput.value);
      if (!parsed.ok) {
        showToast('Type a latitude and longitude, e.g. 36° 03.0\' N and 005° 23.0\' W.', 'warning');
        return;
      }
      if (flyToChartCoordinate(parsed.lon, parsed.lat, { minZoom: 13.5, duration: 700, showPopup: true })) {
        closeChartInspectorModal();
      }
    });
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('mist:chart-updated', () => {
      syncAllLayerVisibility();
      refreshChartInspector();
    });
  }
}

export function wireDrawerEvents({
  onTabSelect,
  onDrawerToggle,
  onAddWpManual,
  onReverseRoute,
  onRunSafetyCheck,
  onSafetyFilterChange,
  onResizeMap
} = {}) {
  if (typeof document === 'undefined') return;

  document.querySelectorAll('.drawer-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      if (typeof onTabSelect === 'function') {
        onTabSelect(tab.dataset.tab);
      }
    });
  });

  const drawer = document.getElementById('right-drawer');
  const drawerToggle = document.getElementById('drawer-toggle-btn');
  drawerToggle?.addEventListener('click', () => {
    const nextCollapsed = !(drawer && drawer.classList.contains('collapsed'));
    setDrawerCollapsed(nextCollapsed, {
      onResize: onResizeMap,
      onToggle: onDrawerToggle
    });
  });

  document.getElementById('addWpManualBtn')?.addEventListener('click', () => {
    if (typeof onAddWpManual === 'function') onAddWpManual();
  });

  document.getElementById('reverseRouteBtn')?.addEventListener('click', () => {
    if (typeof onReverseRoute === 'function') onReverseRoute();
  });

  document.getElementById('runSafetyCheckBtn')?.addEventListener('click', () => {
    if (typeof onRunSafetyCheck === 'function') onRunSafetyCheck();
  });

  document.getElementById('safetyFilterControl')?.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const filterValue = btn.dataset.filter;
      setSafetyFilterActive(filterValue);
      if (typeof onSafetyFilterChange === 'function') {
        onSafetyFilterChange(filterValue);
      }
    });
  });
}
