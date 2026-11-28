/**
 * js/ui/toolbarUI.js
 * Presentation controller for #left-toolbar collapse/expand, floating collapsed tooltips,
 * active tool mode / panel button indicators, and left-toolbar action bindings.
 */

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
  if (btn.closest('.tool-flyout') || btn.getAttribute('aria-expanded') === 'true') return;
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
  syncFlyoutTriggers();
}

// ---------------------------------------------------------------------------
// Pop-out tool groups: one toolbar button per group opens a menu of its tools.
// The group button lights up and shows the icon of its active tool (or its first tool).
// ---------------------------------------------------------------------------

let openFlyout = null;

function flyoutParts(group) {
  return {
    trigger: group.querySelector('.tool-flyout-trigger'),
    menu: group.querySelector('.tool-flyout'),
    items: [...group.querySelectorAll('.tool-flyout .tool-btn')]
  };
}

export function syncFlyoutTriggers() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.tool-flyout-group').forEach((group) => {
    const { trigger, items } = flyoutParts(group);
    if (!trigger || items.length === 0) return;
    const active = items.find((b) => b.classList.contains('active'));
    trigger.classList.toggle('active', Boolean(active));
    const shown = active || items.find((b) => b.dataset.mode) || items[0];
    const icon = shown.querySelector('.tool-icon');
    const slot = trigger.querySelector('.tool-flyout-icon');
    if (icon && slot && slot.dataset.from !== shown.id) {
      slot.innerHTML = icon.outerHTML;
      slot.dataset.from = shown.id;
    }
    const groupTitle = trigger.querySelector('.tool-label')?.textContent?.trim() || '';
    trigger.dataset.tooltip = active
      ? `${groupTitle}: ${active.querySelector('.tool-label')?.textContent?.trim() || ''}`
      : groupTitle;
  });
}

export function closeToolFlyout() {
  if (!openFlyout) return;
  const { trigger, menu } = flyoutParts(openFlyout);
  if (menu) menu.hidden = true;
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
  openFlyout = null;
}

function openToolFlyout(group) {
  const { trigger, menu, items } = flyoutParts(group);
  if (!trigger || !menu) return;
  closeToolFlyout();
  hideSidebarFloatingTooltip();
  menu.hidden = false;
  const r = trigger.getBoundingClientRect();
  const sidebar = document.getElementById('left-toolbar')?.getBoundingClientRect();
  const left = Math.round((sidebar ? sidebar.right : r.right) + 8);
  const top = Math.max(56, Math.min(Math.round(r.top), window.innerHeight - menu.offsetHeight - 12));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  trigger.setAttribute('aria-expanded', 'true');
  openFlyout = group;
  (items.find((b) => b.classList.contains('active') && !b.disabled) || items.find((b) => !b.disabled))?.focus();
}

function wireToolFlyouts() {
  document.querySelectorAll('.tool-flyout-group').forEach((group) => {
    const { trigger, menu, items } = flyoutParts(group);
    if (!trigger || !menu) return;
    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (openFlyout === group) closeToolFlyout();
      else openToolFlyout(group);
    });
    // Picking a tool runs its normal handler (wired via data-mode / id) and closes the menu
    items.forEach((btn) => btn.addEventListener('click', () => setTimeout(closeToolFlyout, 0)));
    menu.addEventListener('keydown', (e) => {
      const enabled = items.filter((b) => !b.disabled);
      const idx = enabled.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = enabled[(idx + (e.key === 'ArrowDown' ? 1 : enabled.length - 1)) % enabled.length];
        next?.focus();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        closeToolFlyout();
        trigger.focus();
      }
    });
  });
  document.addEventListener('pointerdown', (e) => {
    if (openFlyout && !openFlyout.contains(e.target)) closeToolFlyout();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeToolFlyout();
  });
  window.addEventListener('resize', closeToolFlyout);
  document.querySelector('.left-toolbar-scroll')?.addEventListener('scroll', closeToolFlyout, { passive: true });
  syncFlyoutTriggers();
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

  wireToolFlyouts();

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
