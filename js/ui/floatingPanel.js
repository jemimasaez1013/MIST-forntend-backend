/**
 * js/ui/floatingPanel.js
 * Turns the workspace panel (#right-drawer) into a floating card that can be dragged by its
 * drag bar, resized from its corner, docked back to the top-right, and minimised.
 * Position and size are saved in settings (localStorage) and kept on screen when the
 * window changes size.
 */

import { getSetting, setSetting } from "../storage/settingsStore.js";

const MARGIN = 12;
const TOP_BAR = 48; // height of the app's top bar
const MIN_W = 340;
const MIN_H = 300;

let dockPanel = () => {};

/** Puts the panel back at its default top-right position and size (and remembers that). */
export function dockFloatingPanel() {
  dockPanel();
}

export function initFloatingPanel({
  panelId = "right-drawer",
  handleId = "drawerDragHandle",
  containerId = "center-stage",
  dockBtnId = "drawerDockBtn",
  minimiseBtnId = "drawerMinimiseBtn",
  toggleBtnId = "drawer-toggle-btn",
} = {}) {
  if (typeof document === "undefined") return;
  const panel = document.getElementById(panelId);
  const handle = document.getElementById(handleId);
  const container = document.getElementById(containerId);
  if (!panel || !handle || !container) return;

  const bounds = () => {
    const c = container.getBoundingClientRect();
    return {
      minLeft: MARGIN,
      minTop: TOP_BAR + MARGIN,
      maxRight: c.width - MARGIN,
      maxBottom: c.height - MARGIN,
    };
  };

  /** Keep the panel fully on screen (and no larger than the space available). */
  const clamp = () => {
    const b = bounds();
    const availW = b.maxRight - b.minLeft;
    const availH = b.maxBottom - b.minTop;
    if (panel.style.width) panel.style.width = `${Math.max(MIN_W, Math.min(parseFloat(panel.style.width), availW))}px`;
    if (panel.style.height) panel.style.height = `${Math.max(MIN_H, Math.min(parseFloat(panel.style.height), availH))}px`;
    if (!panel.classList.contains("is-moved")) return;
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    const left = Math.min(Math.max(parseFloat(panel.style.left) || 0, b.minLeft), Math.max(b.minLeft, b.maxRight - w));
    const top = Math.min(Math.max(parseFloat(panel.style.top) || 0, b.minTop), Math.max(b.minTop, b.maxBottom - h));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  };

  const save = () => {
    const moved = panel.classList.contains("is-moved");
    setSetting("panelRect", {
      left: moved ? Math.round(parseFloat(panel.style.left)) : null,
      top: moved ? Math.round(parseFloat(panel.style.top)) : null,
      width: panel.style.width ? Math.round(parseFloat(panel.style.width)) : null,
      height: panel.style.height ? Math.round(parseFloat(panel.style.height)) : null,
    });
  };

  // Dock = reset: back to the default top-right position and default size
  const dock = () => {
    panel.classList.remove("is-moved");
    panel.style.left = "";
    panel.style.top = "";
    panel.style.width = "";
    panel.style.height = "";
    save();
  };
  dockPanel = dock;

  // Restore the saved position/size
  const saved = getSetting("panelRect");
  if (saved) {
    if (Number.isFinite(saved.width)) panel.style.width = `${saved.width}px`;
    if (Number.isFinite(saved.height)) panel.style.height = `${saved.height}px`;
    if (Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
      panel.classList.add("is-moved");
      panel.style.left = `${saved.left}px`;
      panel.style.top = `${saved.top}px`;
    }
    requestAnimationFrame(clamp);
  }

  // Drag by the bar (buttons inside it keep working)
  let drag = null;
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    const c = container.getBoundingClientRect();
    const r = panel.getBoundingClientRect();
    panel.classList.add("is-moved", "is-dragging");
    panel.style.left = `${r.left - c.left}px`;
    panel.style.top = `${r.top - c.top}px`;
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, cLeft: c.left, cTop: c.top };
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  handle.addEventListener("pointermove", (e) => {
    if (!drag) return;
    panel.style.left = `${e.clientX - drag.cLeft - drag.dx}px`;
    panel.style.top = `${e.clientY - drag.cTop - drag.dy}px`;
    clamp();
  });
  const endDrag = (e) => {
    if (!drag) return;
    drag = null;
    panel.classList.remove("is-dragging");
    try {
      handle.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    save();
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  handle.addEventListener("dblclick", (e) => {
    if (!e.target.closest("button")) dock();
  });

  // Keyboard: arrow keys move the panel when the drag bar has focus
  handle.tabIndex = 0;
  handle.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 40 : 10;
    const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (!map[e.key]) return;
    e.preventDefault();
    const c = container.getBoundingClientRect();
    const r = panel.getBoundingClientRect();
    panel.classList.add("is-moved");
    panel.style.left = `${r.left - c.left + map[e.key][0]}px`;
    panel.style.top = `${r.top - c.top + map[e.key][1]}px`;
    clamp();
    save();
  });

  document.getElementById(dockBtnId)?.addEventListener("click", dock);
  document.getElementById(minimiseBtnId)?.addEventListener("click", () => {
    document.getElementById(toggleBtnId)?.click();
  });

  // Remember the size only when the user drags the resize corner (bottom-right)
  let resizing = false;
  panel.addEventListener("pointerdown", (e) => {
    const r = panel.getBoundingClientRect();
    resizing = e.clientX > r.right - 22 && e.clientY > r.bottom - 22;
  });
  window.addEventListener("pointerup", () => {
    if (!resizing) return;
    resizing = false;
    panel.style.width = `${panel.offsetWidth}px`;
    panel.style.height = `${panel.offsetHeight}px`;
    clamp();
    save();
  });

  window.addEventListener("resize", clamp);
}
