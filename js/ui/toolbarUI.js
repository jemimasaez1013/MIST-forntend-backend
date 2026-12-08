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
  // The toolbar is a dock along the bottom, so the name shows above the button
  tip.style.left = `${Math.round(rect.left + rect.width / 2)}px`;
  tip.style.top = `${Math.round(rect.top - 10)}px`;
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

const TOOL_SET_LABELS = { route: 'Route tools', measure: 'Measure tools' };

/** Shows one tool set and updates the single switch button's icon, label and tooltip. */
export function setToolSet(name, { remember = true } = {}) {
  if (typeof document === 'undefined' || !TOOL_SET_LABELS[name]) return;
  const other = name === 'route' ? 'measure' : 'route';
  document.querySelectorAll('.tool-set').forEach((panel) => {
    panel.hidden = panel.dataset.set !== name;
  });
  const btn = document.getElementById('toolSetToggleBtn');
  if (btn) {
    btn.dataset.set = name;
    btn.dataset.tooltip = `${TOOL_SET_LABELS[name]} · click for ${TOOL_SET_LABELS[other]}`;
    btn.setAttribute('aria-label', `${TOOL_SET_LABELS[name]} shown. Switch to ${TOOL_SET_LABELS[other]}`);
    const label = document.getElementById('toolSetToggleLabel');
    if (label) label.textContent = TOOL_SET_LABELS[name];
  }
  hideSidebarFloatingTooltip();
  if (remember) setSetting(TOOL_SET_KEY, name);
}

function syncToolSetToActiveTool() {
  const active = document.querySelector('.tool-set .tool-btn.active[data-mode]');
  const set = active?.closest('.tool-set');
  if (set && set.hidden) setToolSet(set.dataset.set, { remember: false });
}

function wireToolSetToggle() {
  const btn = document.getElementById('toolSetToggleBtn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    setToolSet(btn.dataset.set === 'route' ? 'measure' : 'route');
    if (btn.matches(':hover')) showFloatingTooltipForBtn(btn);
  });
  const saved = getSetting(TOOL_SET_KEY);
  setToolSet(saved === 'measure' ? 'measure' : 'route', { remember: false });
}

export function syncSidebarPanelIndicators({
  isInspectorOpen = false,
  isDrawerOpen = false,
  activeTab = 'schedule',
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

// ---------------------------------------------------------------------------
// Auto-hide: with a mouse, the toolbar dock slides down off the bottom edge of the chart and
// slides back up when the pointer reaches that edge (a thin handle marks it). Touch screens have no hover, so
// there it stays in place. Keyboard focus also brings it out.
// ---------------------------------------------------------------------------

const AUTOHIDE_DELAY_MS = 450;
let autoHideTimer = null;
let autoHideApi = null;
let toolbarHeldOpen = false;

/** Keep the dock out while true (the game controller pointer is over it); hide it soon after. */
export function holdToolbarOpen(hold) {
  if (!autoHideApi || toolbarHeldOpen === Boolean(hold)) return;
  toolbarHeldOpen = Boolean(hold);
  if (toolbarHeldOpen) autoHideApi.show();
  else autoHideApi.hideSoon();
}

/** Bring the dock out for a moment (e.g. after a tool was picked from the controller). */
export function peekToolbar(ms = 1600) {
  if (!autoHideApi) return;
  autoHideApi.show();
  autoHideApi.hideSoon(ms);
}

export function initToolbarAutoHide() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const toolbar = document.getElementById('left-toolbar');
  if (!toolbar || document.getElementById('left-toolbar-edge')) return;
  if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;

  const edge = document.createElement('div');
  edge.id = 'left-toolbar-edge';
  edge.setAttribute('aria-hidden', 'true');
  edge.title = 'Tools';
  toolbar.parentElement.insertBefore(edge, toolbar);
  document.body.classList.add('toolbar-autohide');

  // The edge strip spans the dock's width, so the dock appears only below where it sits
  const syncEdgeWidth = () => {
    if (toolbar.offsetWidth) edge.style.width = `${toolbar.offsetWidth}px`;
  };
  syncEdgeWidth();
  if (typeof ResizeObserver === 'function') new ResizeObserver(syncEdgeWidth).observe(toolbar);

  const show = () => {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
    toolbar.classList.add('is-peeking');
    document.body.classList.add('toolbar-peeking');
  };
  const hide = () => {
    if (toolbarHeldOpen || toolbar.matches(':hover') || edge.matches(':hover') || toolbar.matches(':focus-within')) return;
    toolbar.classList.remove('is-peeking');
    document.body.classList.remove('toolbar-peeking');
    hideSidebarFloatingTooltip();
  };
  const hideSoon = (delay = AUTOHIDE_DELAY_MS) => {
    clearTimeout(autoHideTimer);
    autoHideTimer = setTimeout(hide, delay);
  };
  autoHideApi = { show, hideSoon };

  edge.addEventListener('mouseenter', show);
  edge.addEventListener('mouseleave', () => hideSoon());
  toolbar.addEventListener('mouseenter', show);
  toolbar.addEventListener('mouseleave', () => hideSoon());
  toolbar.addEventListener('focusin', show);
  toolbar.addEventListener('focusout', () => hideSoon(150));

  // Show it for a moment when the welcome screen closes, so trainees see where the tools are
  const peekBriefly = () => { show(); hideSoon(1600); };
  let welcomeWasOpen = document.body.classList.contains('welcome-open');
  new MutationObserver(() => {
    const open = document.body.classList.contains('welcome-open');
    if (welcomeWasOpen && !open) peekBriefly();
    welcomeWasOpen = open;
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  if (!welcomeWasOpen) peekBriefly();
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

  // The toolbar is always the slim icon rail; each tool's name shows as a tooltip on hover.
  setLeftSidebarCollapsed(true, { onResize: onResizeMap });
  initToolbarAutoHide();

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
