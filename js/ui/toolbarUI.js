/**
 * js/ui/toolbarUI.js
 * Presentation controller for #left-toolbar collapse/expand, floating collapsed tooltips,
 * active tool mode / panel button indicators, and left-toolbar action bindings.
 */

import { getSetting, setSetting } from '../storage/settingsStore.js';

let sidebarResizeTimer = null;
let sidebarTransitionHandler = null;

export function syncMapSizeOnSidebarTransition(onResize) {
  if (typeof document === 'undefined') return;
  const sidebar = document.getElementById('left-toolbar');
  const triggerResize = () => {
    if (typeof onResize === 'function') onResize();
  };

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(triggerResize);
  } else {
    triggerResize();
  }

  if (sidebarResizeTimer) {
    clearTimeout(sidebarResizeTimer);
    sidebarResizeTimer = null;
  }

  if (sidebar) {
    if (sidebarTransitionHandler) {
      sidebar.removeEventListener('transitionend', sidebarTransitionHandler);
      sidebarTransitionHandler = null;
    }
    sidebarTransitionHandler = (event) => {
      if (event.target !== sidebar || event.propertyName !== 'width') return;
      sidebar.removeEventListener('transitionend', sidebarTransitionHandler);
      sidebarTransitionHandler = null;
      if (sidebarResizeTimer) {
        clearTimeout(sidebarResizeTimer);
        sidebarResizeTimer = null;
      }
      triggerResize();
    };
    sidebar.addEventListener('transitionend', sidebarTransitionHandler);
  }

  sidebarResizeTimer = setTimeout(() => {
    sidebarResizeTimer = null;
    if (sidebar && sidebarTransitionHandler) {
      sidebar.removeEventListener('transitionend', sidebarTransitionHandler);
      sidebarTransitionHandler = null;
    }
    triggerResize();
  }, 240);
}

export function hideSidebarFloatingTooltip() {
  if (typeof document === 'undefined') return;
  const tip = document.getElementById('sidebar-floating-tooltip');
  if (!tip) return;
  tip.classList.remove('visible');
  tip.setAttribute('aria-hidden', 'true');
}

export function showFloatingTooltipForBtn(btn) {
  if (typeof document === 'undefined' || !btn) return;
  const sidebar = document.getElementById('left-toolbar');
  const tip = document.getElementById('sidebar-floating-tooltip');
  if (!sidebar || !sidebar.classList.contains('collapsed') || !tip) return;
  const text = btn.dataset.tooltip || btn.querySelector('.tool-label')?.textContent?.trim();
  if (!text || typeof btn.getBoundingClientRect !== 'function') return;
  const rect = btn.getBoundingClientRect();
  tip.textContent = text;
  tip.style.left = `${Math.round(rect.right + 10)}px`;
  tip.style.top = `${Math.round(rect.top + rect.height / 2)}px`;
  tip.classList.add('visible');
  tip.setAttribute('aria-hidden', 'false');
}

export function setLeftSidebarCollapsed(collapsed, { onResize } = {}) {
  if (typeof document === 'undefined') return;
  const sidebar = document.getElementById('left-toolbar');
  const centerStage = document.getElementById('center-stage');
  const toggleBtn = document.getElementById('leftSidebarToggleBtn');
  const isCollapsed = Boolean(collapsed);

  if (sidebar) {
    sidebar.classList.toggle('collapsed', isCollapsed);
  }
  if (centerStage) {
    centerStage.classList.toggle('left-sidebar-collapsed', isCollapsed);
  }
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-expanded', (!isCollapsed).toString());
    toggleBtn.title = isCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar';
    toggleBtn.setAttribute('aria-label', isCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar');
    toggleBtn.innerHTML = isCollapsed
      ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>'
      : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>';
  }
  if (!isCollapsed) {
    hideSidebarFloatingTooltip();
  }
  syncMapSizeOnSidebarTransition(onResize);
}

export function toggleLeftSidebar(options = {}) {
  if (typeof document === 'undefined') return false;
  const sidebar = document.getElementById('left-toolbar');
  const nextCollapsed = !(sidebar && sidebar.classList.contains('collapsed'));
  setLeftSidebarCollapsed(nextCollapsed, options);
  return nextCollapsed;
}

export function setActiveToolButton(toolName) {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.tool-btn[data-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === toolName);
  });
  syncToolSetToActiveTool();
}

// ---------------------------------------------------------------------------
// Route / Measure toggle: the toolbar shows one tool set at a time (no pop-out menus).
// The choice is remembered; if the active tool belongs to the hidden set (e.g. picked by
// keyboard shortcut), the toggle switches so the active tool is always visible.
// ---------------------------------------------------------------------------

const TOOL_SET_KEY = 'toolSet';

export function setToolSet(name, { remember = true } = {}) {
  if (typeof document === 'undefined') return;
  const tabs = [...document.querySelectorAll('.tool-set-tab')];
  if (!tabs.some((t) => t.dataset.set === name)) return;
  tabs.forEach((tab) => {
    const on = tab.dataset.set === name;
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
    tab.tabIndex = on ? 0 : -1;
    tab.classList.toggle('active', on);
  });
  document.querySelectorAll('.tool-set').forEach((panel) => {
    panel.hidden = panel.dataset.set !== name;
  });
  hideSidebarFloatingTooltip();
  if (remember) setSetting(TOOL_SET_KEY, name);
}

function syncToolSetToActiveTool() {
  const active = document.querySelector('.tool-set .tool-btn.active[data-mode]');
  const set = active?.closest('.tool-set');
  if (set && set.hidden) setToolSet(set.dataset.set, { remember: false });
}

function wireToolSetToggle() {
  const tabs = [...document.querySelectorAll('.tool-set-tab')];
  if (tabs.length === 0) return;
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => setToolSet(tab.dataset.set));
    tab.addEventListener('mouseenter', () => showFloatingTooltipForBtn(tab));
    tab.addEventListener('mouseleave', hideSidebarFloatingTooltip);
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const next = tabs[(i + 1) % tabs.length];
      setToolSet(next.dataset.set);
      next.focus();
    });
  });
  const saved = getSetting(TOOL_SET_KEY);
  setToolSet(saved === 'measure' ? 'measure' : 'route', { remember: false });
}

export function syncSidebarPanelIndicators({
  isInspectorOpen = false,
  isDrawerOpen = false,
  activeTab = 'briefing',
  activeInspectorPanelKey = null,
  activeSchedulePanelKey = 'wp-list',
  activeSafetyPanelKey = 'route-review'
} = {}) {
  if (typeof document === 'undefined') return;
  let highlightedPanel = null;
  if (isInspectorOpen && activeInspectorPanelKey) {
    highlightedPanel = activeInspectorPanelKey;
  } else if (isDrawerOpen) {
    if (activeTab === 'schedule') {
      highlightedPanel = activeSchedulePanelKey;
    } else if (activeTab === 'safety') {
      highlightedPanel = activeSafetyPanelKey;
    }
  }

  document.querySelectorAll('.tool-btn[data-panel]').forEach((btn) => {
    btn.classList.toggle('panel-active', btn.dataset.panel === highlightedPanel);
  });
}

export function wireToolbarEvents({
  onModeSelect,
  onPanelSelect,
  onUndo,
  onRedo,
  onFitRoute,
  onClearRoute,
  onResizeMap
} = {}) {
  if (typeof document === 'undefined') return;

  setLeftSidebarCollapsed(false, { onResize: onResizeMap });

  document.getElementById('leftSidebarToggleBtn')?.addEventListener('click', () => {
    toggleLeftSidebar({ onResize: onResizeMap });
  });

  document.querySelectorAll('#left-toolbar .tool-btn').forEach((btn) => {
    btn.addEventListener('mouseenter', () => showFloatingTooltipForBtn(btn));
    btn.addEventListener('focus', () => showFloatingTooltipForBtn(btn));
    btn.addEventListener('mouseleave', hideSidebarFloatingTooltip);
    btn.addEventListener('blur', hideSidebarFloatingTooltip);
  });

  document.querySelector('.left-toolbar-scroll')?.addEventListener(
    'scroll',
    hideSidebarFloatingTooltip,
    { passive: true }
  );

  wireToolSetToggle();

  document.querySelectorAll('.tool-btn[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onModeSelect === 'function') {
        onModeSelect(btn.dataset.mode);
      }
    });
  });

  document.querySelectorAll('.tool-btn[data-panel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onPanelSelect === 'function') {
        onPanelSelect(btn.dataset.panel);
      }
    });
  });

  document.getElementById('undoBtn')?.addEventListener('click', () => {
    if (typeof onUndo === 'function') onUndo();
  });
  document.getElementById('redoBtn')?.addEventListener('click', () => {
    if (typeof onRedo === 'function') onRedo();
  });
  document.getElementById('fitRouteBtn')?.addEventListener('click', () => {
    if (typeof onFitRoute === 'function') onFitRoute();
  });
  document.getElementById('clearRouteBtn')?.addEventListener('click', () => {
    if (typeof onClearRoute === 'function') onClearRoute();
  });
}
