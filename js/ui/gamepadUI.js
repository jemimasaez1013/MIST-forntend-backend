/**
 * js/ui/gamepadUI.js
 * Game controller (Xbox) support. The left stick moves an on-screen pointer and A clicks with
 * it, so everything a mouse can do on the chart and in the panels works from the controller:
 * the pointer sends the same mouse and pointer events a real mouse would. The D-pad moves a
 * highlight between the buttons, fields and list items on screen (console style) and A presses
 * the highlighted one. The other buttons are shortcuts (zoom, pan, undo/redo, cancel). Moving the real mouse hides the
 * controller pointer again. The button guide lives in gamepadInput.js (PAD_GUIDE).
 */

import { getMap } from '../chartEngine.js';
import { showToast } from './toastUI.js';
import { holdToolbarOpen, showFloatingTooltipForBtn, hideSidebarFloatingTooltip } from './toolbarUI.js';
import { PAD, PAD_GUIDE, stickVector, triggerValue, buttonStates, buttonEdges, isStandardPad, pickInDirection, nearestPoint } from '../tools/gamepadInput.js';
import { State } from '../state.js';
import { deleteWaypoint } from '../tools/deleteWaypointTool.js';

const POINTER_SPEED = 950; // px per second at full left-stick deflection
const POINTER_SLOW = 0.35; // left stick pressed in: fine positioning
const PAN_SPEED = 1100; // px per second at full right-stick deflection
const SCROLL_SPEED = 900;
const ZOOM_RATE = 2.2; // zoom levels per second at full trigger
const WAYPOINT_REACH = 40; // px: how close the pointer must be to a waypoint to delete it

let running = false;
let lastFrame = 0;
let prevButtons = [];
let cursorEl = null;
let helpEl = null;
let targetEl = null; // red ring on the waypoint the Delete tool would remove
const pos = { x: 0, y: 0 };
let pointerShown = false;
let hoverTarget = null;
let downTarget = null;
let dragging = false;
let navMode = false; // D-pad highlight navigation is in use (A presses the highlighted element)
let navEl = null; // the highlighted element
let repeatDir = null;
let repeatAt = 0;

// ---------------------------------------------------------------------------
// Synthetic mouse events at the pointer
// ---------------------------------------------------------------------------

const NON_BUBBLING = new Set(['mouseenter', 'mouseleave', 'pointerenter', 'pointerleave']);

function fire(type, el, { button = 0, buttons = 0, relatedTarget = null, ctrlKey = false } = {}) {
  if (!el) return true;
  const init = {
    bubbles: !NON_BUBBLING.has(type),
    cancelable: true,
    composed: true,
    view: window,
    clientX: pos.x,
    clientY: pos.y,
    screenX: pos.x,
    screenY: pos.y,
    button,
    buttons,
    relatedTarget,
    ctrlKey,
    detail: type === 'click' ? 1 : 0
  };
  const isPointer = type.startsWith('pointer') && typeof PointerEvent === 'function';
  const evt = isPointer
    ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true })
    : new MouseEvent(type, init);
  return el.dispatchEvent(evt);
}

function elementAtPointer() {
  return document.elementFromPoint(pos.x, pos.y);
}

function ancestors(el) {
  const out = [];
  for (let n = el; n; n = n.parentElement) out.push(n);
  return out;
}

/** mouseover/out and mouseenter/leave when the element under the pointer changes. */
function updateHover(buttons) {
  const el = elementAtPointer();
  if (el !== hoverTarget) {
    const prev = hoverTarget;
    const prevChain = prev ? ancestors(prev) : [];
    const nextChain = el ? ancestors(el) : [];
    if (prev) {
      fire('pointerout', prev, { relatedTarget: el, buttons });
      fire('mouseout', prev, { relatedTarget: el, buttons });
      prevChain.filter((n) => !nextChain.includes(n)).forEach((n) => {
        fire('pointerleave', n, { relatedTarget: el, buttons });
        fire('mouseleave', n, { relatedTarget: el, buttons });
      });
    }
    if (el) {
      fire('pointerover', el, { relatedTarget: prev, buttons });
      fire('mouseover', el, { relatedTarget: prev, buttons });
      nextChain.filter((n) => !prevChain.includes(n)).reverse().forEach((n) => {
        fire('pointerenter', n, { relatedTarget: prev, buttons });
        fire('mouseenter', n, { relatedTarget: prev, buttons });
      });
    }
    hoverTarget = el;
  }
  if (el) {
    fire('pointermove', el, { buttons });
    fire('mousemove', el, { buttons });
  }
  // The bottom dock slides out while the controller pointer is over it or its edge strip
  holdToolbarOpen(Boolean(el?.closest?.('#left-toolbar, #left-toolbar-edge')));
}

function isFocusable(el) {
  return Boolean(el?.matches?.('input, select, textarea, [contenteditable="true"], [tabindex]:not([tabindex="-1"])'));
}

function pointerDown() {
  const el = elementAtPointer();
  downTarget = el;
  dragging = true;
  cursorEl?.classList.add('pressed');
  if (!el) return;
  fire('pointerdown', el, { buttons: 1 });
  fire('mousedown', el, { buttons: 1 });
  const focusTarget = el.closest?.('input, select, textarea, [contenteditable="true"], [tabindex]');
  if (isFocusable(focusTarget)) focusTarget.focus();
}

function pointerUp() {
  const el = elementAtPointer();
  dragging = false;
  cursorEl?.classList.remove('pressed');
  if (el) {
    fire('pointerup', el);
    fire('mouseup', el);
  }
  // A click goes to the nearest element that holds both the press and the release
  if (el && downTarget) {
    let common = null;
    for (let n = downTarget; n; n = n.parentElement) {
      if (n.contains(el)) { common = n; break; }
    }
    if (common) fire('click', common);
  }
  downTarget = null;
}

function rightClick() {
  const el = elementAtPointer();
  if (!el) return;
  fire('contextmenu', el, { button: 2, buttons: 2 });
}

function pressKey(key, { ctrlKey = false } = {}) {
  const target = document.body;
  const init = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ctrlKey };
  target.dispatchEvent(new KeyboardEvent('keydown', init));
  target.dispatchEvent(new KeyboardEvent('keyup', init));
}

// ---------------------------------------------------------------------------
// Pointer element and button guide
// ---------------------------------------------------------------------------

function ensureElements() {
  if (!cursorEl) {
    cursorEl = document.createElement('div');
    cursorEl.id = 'gamepad-cursor';
    cursorEl.setAttribute('aria-hidden', 'true');
    cursorEl.innerHTML =
      '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2.5 19.5 13l-7 1.2-3.6 6.3L4 2.5z" fill="#ffffff" stroke="#0f172a" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.body.appendChild(cursorEl);
  }
  if (!targetEl) {
    targetEl = document.createElement('div');
    targetEl.id = 'gamepad-target';
    targetEl.setAttribute('aria-hidden', 'true');
    document.body.appendChild(targetEl);
  }
  if (!helpEl) {
    helpEl = document.createElement('div');
    helpEl.id = 'gamepad-help';
    helpEl.setAttribute('role', 'dialog');
    helpEl.setAttribute('aria-label', 'Controller buttons');
    helpEl.hidden = true;
    const rows = PAD_GUIDE.map(([btn, action]) => `<tr><th scope="row">${btn}</th><td>${action}</td></tr>`).join('');
    helpEl.innerHTML = `<div class="gamepad-help-title">Controller buttons</div><table>${rows}</table><div class="gamepad-help-foot">Press View ⧉ or B to close</div>`;
    document.body.appendChild(helpEl);
  }
}

function placeCursor() {
  if (cursorEl) cursorEl.style.transform = `translate(${Math.round(pos.x)}px, ${Math.round(pos.y)}px)`;
}

function showPointer() {
  ensureElements();
  if (!pointerShown) {
    pointerShown = true;
    cursorEl.classList.add('visible');
    document.body.classList.add('gamepad-pointer');
  }
  placeCursor();
}

function hidePointer() {
  if (!pointerShown) return;
  pointerShown = false;
  cursorEl?.classList.remove('visible', 'pressed');
  targetEl?.classList.remove('visible');
  document.body.classList.remove('gamepad-pointer');
  holdToolbarOpen(false);
  if (dragging) pointerUp();
  hoverTarget = null;
}

function toggleHelp(force) {
  ensureElements();
  helpEl.hidden = typeof force === 'boolean' ? !force : !helpEl.hidden;
}

// ---------------------------------------------------------------------------
// Shortcuts
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// D-pad highlight navigation
// ---------------------------------------------------------------------------

const NAV_SELECTOR = [
  'button',
  'a[href]',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  '[role="option"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="button"]',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');
const NAV_REPEAT_FIRST_MS = 380;
const NAV_REPEAT_MS = 140;

/** Where the highlight may go: the open dialog on top, else the whole page. */
function navScope() {
  if (document.body.classList.contains('welcome-open')) {
    const welcome = document.querySelector('.welcome-screen');
    if (welcome) return welcome;
  }
  const modals = [...document.querySelectorAll('.modal-overlay.active')].filter((m) => m.getClientRects().length);
  if (modals.length) return modals[modals.length - 1];
  return document.body;
}

function isNavigable(el) {
  if (!el || el.disabled || el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (el.closest('#gamepad-help, #gamepad-cursor, .maplibregl-canvas-container') || el.matches('.maplibregl-canvas')) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const offScreen = r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth;
  if (offScreen && !el.closest('#left-toolbar')) {
    // Off screen: still reachable inside a scrolling panel; the hidden dock slides up on focus
    if (!scrollableAncestor(el.parentElement)) return false;
  }
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none';
}

function navCandidates(scope) {
  return [...scope.querySelectorAll(NAV_SELECTOR)].filter(isNavigable);
}

function navStart(scope, items) {
  const selected = scope.querySelector('[role="option"][aria-selected="true"], [aria-checked="true"]');
  if (selected && items.includes(selected)) return selected;
  if (scope === document.body) {
    const tool = document.querySelector('#left-toolbar .tool-btn.active');
    if (tool && items.includes(tool)) return tool;
  }
  return items[0] || null;
}

function setNavEl(el) {
  if (navEl && navEl !== el) navEl.classList.remove('gamepad-focus');
  navEl = el;
  if (el) el.classList.add('gamepad-focus');
}

function highlight(el) {
  if (!el) return;
  document.body.classList.add('gamepad-nav');
  setNavEl(el);
  hideSidebarFloatingTooltip();
  el.focus({ preventScroll: true });
  if (document.activeElement !== el) {
    // Items that cannot take focus (tabindex-less list rows) get focus via tabindex -1
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
  }
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  // The bottom dock stays out while the highlight is on it
  const inDock = Boolean(el.closest('#left-toolbar'));
  holdToolbarOpen(inDock);
  if (inDock) setTimeout(() => showFloatingTooltipForBtn(el.closest('.tool-btn') || el), 340);
}

// Quick tool picking: D-pad ▼ from the chart jumps to the active tool in the bottom dock,
// ◀ ▶ move along it (wrapping at the ends), A picks a tool and hands back to the pointer on
// the chart, ▲ leaves the dock without changing tool.

function dockButtons() {
  return [...document.querySelectorAll('#left-toolbar .tool-btn')].filter(isNavigable);
}

function inDock(el) {
  return Boolean(el?.closest?.('#left-toolbar'));
}

/** Leave the dock: the highlight goes, the dock hides and the pointer is back on the chart. */
function leaveDock() {
  if (inDock(document.activeElement)) document.activeElement.blur();
  endNavMode();
  hideSidebarFloatingTooltip();
  const map = getMap();
  const rect = map?.getContainer().getBoundingClientRect();
  if (!pointerShown && rect && !isOverMap(elementAtPointer(), map)) {
    pos.x = rect.left + rect.width / 2;
    pos.y = rect.top + rect.height / 2;
  }
  showPointer();
  updateHover(0);
}

/** D-pad inside the dock; true when handled. */
function dockMove(dir, current) {
  if (dir === 'up') { leaveDock(); return true; }
  if (dir === 'down') return true;
  const buttons = dockButtons();
  if (!buttons.length) return true;
  const idx = buttons.indexOf(current.closest('.tool-btn') || current);
  const step = dir === 'right' ? 1 : -1;
  highlight(buttons[(Math.max(0, idx) + step + buttons.length) % buttons.length]);
  return true;
}

function navMove(dir) {
  if (!navMode) {
    navMode = true;
    hidePointer();
  }
  const scope = navScope();
  const items = navCandidates(scope);
  if (!items.length) return;
  const current = navEl && items.includes(navEl) ? navEl : document.activeElement;
  if (scope === document.body) {
    if (inDock(current) && dockMove(dir, current)) return;
    // From the chart (nothing highlighted) or the top bar, ▼ jumps straight to the tools
    const fromChart = !current || current === document.body || !items.includes(current) || current.closest('#top-bar');
    if (dir === 'down' && fromChart) {
      const buttons = dockButtons();
      const start = buttons.find((b) => b.classList.contains('active')) || buttons[0];
      if (start) { highlight(start); return; }
    }
  }
  if (!current || current === document.body || !items.includes(current)) {
    highlight(navStart(scope, items));
    return;
  }
  const from = current.getBoundingClientRect();
  const others = items.filter((el) => el !== current);
  const idx = pickInDirection(from, others.map((el) => el.getBoundingClientRect()), dir);
  if (idx >= 0) highlight(others[idx]);
}

/** A in highlight mode: press the highlighted element. */
function navActivate() {
  const el = navEl && navEl.isConnected ? navEl : document.activeElement;
  if (!el || el === document.body) return false;
  if (el.matches('select')) {
    // A steps through the options (a closed list cannot be opened from script)
    el.selectedIndex = (el.selectedIndex + 1) % Math.max(1, el.options.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  if (el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea')) {
    return true; // a text field: it is focused, ready for the keyboard
  }
  el.click();
  // Picking a tool (or opening a panel) from the dock hands back to the pointer on the chart;
  // the Route / Measure switch and Undo / Redo keep the highlight in the dock
  const btn = el.closest('#left-toolbar .tool-btn');
  if (btn && (btn.dataset.mode || btn.dataset.panel)) leaveDock();
  return true;
}

function endNavMode() {
  if (!navMode) return;
  navMode = false;
  document.body.classList.remove('gamepad-nav');
  setNavEl(null);
  holdToolbarOpen(false);
  hideSidebarFloatingTooltip();
}

const DPAD_DIRS = { [PAD.UP]: 'up', [PAD.DOWN]: 'down', [PAD.LEFT]: 'left', [PAD.RIGHT]: 'right' };

function scrollableAncestor(el) {
  for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    const cs = getComputedStyle(n);
    const canY = /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1;
    const canX = /(auto|scroll)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1;
    if (canY || canX) return n;
  }
  return null;
}

function isOverMap(el, map) {
  if (!el || !map) return false;
  return map.getContainer().contains(el) && !el.closest('.maplibregl-ctrl');
}

function zoomMapAt(map, delta, el) {
  const z = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), map.getZoom() + delta));
  if (z === map.getZoom()) return;
  if (pointerShown && isOverMap(el, map)) {
    const rect = map.getContainer().getBoundingClientRect();
    const pt = [pos.x - rect.left, pos.y - rect.top];
    const around = map.unproject(pt);
    map.setZoom(z);
    const after = map.project(around);
    map.panBy([after.x - pt[0], after.y - pt[1]], { duration: 0, animate: false });
  } else {
    map.setZoom(z);
  }
}

// ---------------------------------------------------------------------------
// Deleting waypoints: aim near a waypoint, no need to hit the small dot exactly
// ---------------------------------------------------------------------------

/** Index of the waypoint within reach of the pointer, or -1. */
function waypointAtPointer() {
  const map = getMap();
  if (!map || !pointerShown || !State.waypoints?.length) return -1;
  if (!isOverMap(elementAtPointer(), map)) return -1;
  const rect = map.getContainer().getBoundingClientRect();
  const pts = State.waypoints.map((wp) => {
    const lon = Number(wp.lon), lat = Number(wp.lat);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    const p = map.project([lon, lat]);
    return [p.x + rect.left, p.y + rect.top];
  });
  const idx = nearestPoint([pos.x, pos.y], pts, WAYPOINT_REACH);
  return idx >= 0 ? { idx, at: pts[idx] } : -1;
}

/** Ring the waypoint the Delete tool would remove (only while that tool is active). */
function updateDeleteTarget() {
  if (!targetEl) return;
  const hit = State.activeTool === 'delete-wp' ? waypointAtPointer() : -1;
  if (hit === -1) { targetEl.classList.remove('visible'); return; }
  targetEl.style.transform = `translate(${Math.round(hit.at[0])}px, ${Math.round(hit.at[1])}px)`;
  targetEl.classList.add('visible');
}

/** Delete the waypoint near the pointer. Returns true when one was in reach. */
function deleteWaypointAtPointer({ quiet = false } = {}) {
  const hit = waypointAtPointer();
  if (hit === -1) {
    if (!quiet) showToast('Move the pointer onto a waypoint to delete it', 'info');
    return false;
  }
  cursorEl?.classList.add('pressed');
  setTimeout(() => cursorEl?.classList.remove('pressed'), 120);
  deleteWaypoint(hit.idx);
  updateDeleteTarget();
  return true;
}

function onPress(i) {
  if (DPAD_DIRS[i]) {
    navMove(DPAD_DIRS[i]);
    repeatDir = i;
    repeatAt = performance.now() + NAV_REPEAT_FIRST_MS;
  } else if (i === PAD.A) {
    if (navMode && navActivate()) return;
    if (!pointerShown) { showPointer(); return; } // first press only brings the pointer back
    // Delete tool: remove the waypoint in reach, no need to hit the dot exactly
    if (State.activeTool === 'delete-wp' && deleteWaypointAtPointer({ quiet: true })) return;
    pointerDown();
  } else if (i === PAD.RS) {
    if (!pointerShown) showPointer();
    else deleteWaypointAtPointer();
  } else if (i === PAD.X) {
    if (pointerShown) rightClick();
  } else if (i === PAD.B) {
    if (helpEl && !helpEl.hidden) toggleHelp(false);
    else pressKey('Escape');
  } else if (i === PAD.Y) {
    pressKey('f');
  } else if (i === PAD.LB) {
    pressKey('z', { ctrlKey: true });
  } else if (i === PAD.RB) {
    pressKey('y', { ctrlKey: true });
  } else if (i === PAD.MENU) {
    pressKey('Enter');
  } else if (i === PAD.VIEW) {
    toggleHelp();
  }
}

// ---------------------------------------------------------------------------
// Polling loop (runs only while a controller is connected)
// ---------------------------------------------------------------------------

function activePad() {
  const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
  return Array.from(pads || []).find(isStandardPad) || null;
}

function frame(t) {
  if (!running) return;
  const pad = activePad();
  if (!pad) { stopLoop(); return; }
  const dt = lastFrame ? Math.min(0.05, (t - lastFrame) / 1000) : 1 / 60;
  lastFrame = t;

  const curr = buttonStates(pad.buttons);
  const { pressed, released } = buttonEdges(prevButtons, curr);
  prevButtons = curr;

  // Left stick: move the pointer
  const [lx, ly] = stickVector(pad.axes[0], pad.axes[1]);
  let moved = false;
  if (lx || ly) {
    endNavMode();
    if (!pointerShown) showPointer();
    const speed = POINTER_SPEED * (curr[PAD.LS] ? POINTER_SLOW : 1);
    pos.x = Math.max(0, Math.min(window.innerWidth - 2, pos.x + lx * speed * dt));
    pos.y = Math.max(0, Math.min(window.innerHeight - 2, pos.y + ly * speed * dt));
    placeCursor();
    moved = true;
  }

  pressed.forEach(onPress);
  // Holding a D-pad direction keeps moving the highlight
  if (repeatDir !== null) {
    if (!curr[repeatDir]) repeatDir = null;
    else if (t >= repeatAt) {
      navMove(DPAD_DIRS[repeatDir]);
      repeatAt = t + NAV_REPEAT_MS;
    }
  }
  if (released.includes(PAD.A) && dragging) pointerUp();

  const map = getMap();
  const welcomeOpen = document.body.classList.contains('welcome-open');
  const under = pointerShown ? elementAtPointer() : null;

  // Right stick: pan the chart, or scroll the panel under the pointer
  const [rx, ry] = stickVector(pad.axes[2], pad.axes[3], undefined, 1.6);
  if (rx || ry) {
    const scroller = under && !isOverMap(under, map) ? scrollableAncestor(under) : null;
    if (scroller) {
      scroller.scrollBy(rx * SCROLL_SPEED * dt, ry * SCROLL_SPEED * dt);
    } else if (map && !welcomeOpen) {
      map.panBy([rx * PAN_SPEED * dt, ry * PAN_SPEED * dt], { duration: 0, animate: false });
      moved = moved || pointerShown;
    }
  }

  // Triggers: zoom at the pointer
  const zoom = triggerValue(pad.buttons[PAD.RT]) - triggerValue(pad.buttons[PAD.LT]);
  if (zoom && map && !welcomeOpen) {
    zoomMapAt(map, zoom * ZOOM_RATE * dt, under);
    moved = moved || pointerShown;
  }

  if (moved && pointerShown) updateHover(dragging ? 1 : 0);
  if (pointerShown) updateDeleteTarget();

  requestAnimationFrame(frame);
}

function startLoop() {
  if (running) return;
  running = true;
  lastFrame = 0;
  prevButtons = buttonStates(activePad()?.buttons || []); // ignore buttons already held
  requestAnimationFrame(frame);
}

function stopLoop() {
  running = false;
  endNavMode();
  hidePointer();
  toggleHelp(false);
}

export function initGamepadControls() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
  pos.x = window.innerWidth / 2;
  pos.y = window.innerHeight / 2;

  window.addEventListener('gamepadconnected', (e) => {
    if (!isStandardPad(e.gamepad)) return;
    showToast('Controller connected. Move the left stick for the pointer; press View ⧉ for the button guide.', 'info');
    startLoop();
  });
  window.addEventListener('gamepaddisconnected', () => {
    if (activePad()) return;
    stopLoop();
    showToast('Controller disconnected', 'info');
  });

  // The real mouse takes over again: hide the controller pointer
  const realMouse = (e) => {
    if (!e.isTrusted) return;
    endNavMode();
    if (!pointerShown) return;
    pos.x = e.clientX;
    pos.y = e.clientY;
    hidePointer();
  };
  window.addEventListener('mousemove', realMouse, { passive: true });
  window.addEventListener('mousedown', realMouse, { passive: true });

  if (activePad()) startLoop();
}
