/**
 * js/tools/gamepadInput.js
 * Pure helpers for game controller input (Xbox layout, browser "standard" mapping):
 * stick dead zones and response curve, trigger values, and which buttons were just pressed
 * or released. No DOM access, so the logic can be tested headless.
 */

/** Standard-mapping button indices (Xbox names). */
export const PAD = Object.freeze({
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  VIEW: 8,
  MENU: 9,
  LS: 10,
  RS: 11,
  UP: 12,
  DOWN: 13,
  LEFT: 14,
  RIGHT: 15
});

export const STICK_DEADZONE = 0.18;
export const TRIGGER_DEADZONE = 0.08;
const BUTTON_PRESSED_AT = 0.5;

/**
 * Radial dead zone with rescale: inside the dead zone the stick reads [0, 0]; outside it the
 * magnitude is rescaled to 0..1 and given a power curve, so small deflections move slowly
 * (fine positioning) and full deflection moves fast.
 */
export function stickVector(x, y, deadzone = STICK_DEADZONE, curve = 2) {
  const nx = Number.isFinite(x) ? x : 0;
  const ny = Number.isFinite(y) ? y : 0;
  const mag = Math.hypot(nx, ny);
  if (mag <= deadzone) return [0, 0];
  const scaled = Math.min(1, (mag - deadzone) / (1 - deadzone));
  const out = Math.pow(scaled, curve);
  return [(nx / mag) * out, (ny / mag) * out];
}

/** A trigger's value 0..1 after its dead zone. */
export function triggerValue(button, deadzone = TRIGGER_DEADZONE) {
  const v = typeof button === 'object' && button ? Number(button.value) || (button.pressed ? 1 : 0) : Number(button) || 0;
  if (v <= deadzone) return 0;
  return Math.min(1, (v - deadzone) / (1 - deadzone));
}

/** Which buttons are held now, as booleans (a button counts as held from half travel). */
export function buttonStates(buttons = []) {
  return Array.from(buttons, (b) => {
    if (typeof b === 'object' && b) return Boolean(b.pressed) || Number(b.value) >= BUTTON_PRESSED_AT;
    return Number(b) >= BUTTON_PRESSED_AT;
  });
}

/** Buttons that changed between two frames: { pressed: [indices], released: [indices] }. */
export function buttonEdges(prev = [], curr = []) {
  const pressed = [];
  const released = [];
  const n = Math.max(prev.length, curr.length);
  for (let i = 0; i < n; i++) {
    const was = Boolean(prev[i]);
    const is = Boolean(curr[i]);
    if (is && !was) pressed.push(i);
    else if (was && !is) released.push(i);
  }
  return { pressed, released };
}

/** True for a pad the Gamepad API reports with the standard (Xbox-style) layout. */
export function isStandardPad(pad) {
  return Boolean(pad && pad.connected !== false && (pad.mapping === 'standard' || (pad.buttons?.length >= 16 && pad.axes?.length >= 4)));
}

/** The button guide shown on the controller help card: [button, action]. */
export const PAD_GUIDE = Object.freeze([
  ['D-pad ▼', 'Jump to the tools: ◀ ▶ choose, A pick, ▲ leave'],
  ['D-pad', 'Move the highlight between buttons'],
  ['A', 'Press the highlighted button / click at the pointer (hold to drag)'],
  ['A (Delete tool)', 'Delete the waypoint nearest the pointer (red ring)'],
  ['Left stick', 'Move the pointer (for the chart)'],
  ['Right stick click', 'Delete the waypoint at the pointer (any tool)'],
  ['X', 'Right-click: finish route / cancel measure'],
  ['B', 'Cancel (Esc)'],
  ['Y', 'Center chart'],
  ['Right stick', 'Pan the chart (scrolls panels)'],
  ['RT / LT', 'Zoom in / out at the pointer'],
  ['LB / RB', 'Undo / Redo'],
  ['Menu ☰', 'Enter: finish no-go area'],
  ['View ⧉', 'Show / hide this guide']
]);

/**
 * The point nearest to `target` within `radius` pixels: index into `points` ([x, y] pairs),
 * or -1 when none is that close. Used to aim at small waypoint dots with the stick.
 */
export function nearestPoint(target, points, radius) {
  let best = -1;
  let bestDist = radius;
  (points || []).forEach((p, i) => {
    if (!p) return;
    const d = Math.hypot(p[0] - target[0], p[1] - target[1]);
    if (d <= bestDist) { bestDist = d; best = i; }
  });
  return best;
}

/**
 * Spatial navigation: from the highlighted element's box, the best box in a D-pad direction
 * ('up' | 'down' | 'left' | 'right'). Only boxes whose centre lies ahead count; the score
 * favours boxes straight ahead (sideways offset counts double) and near. Returns the index in
 * `rects`, or -1 when nothing lies that way. Rects are { left, top, width, height }.
 */
export function pickInDirection(from, rects, dir) {
  const cx = (r) => r.left + r.width / 2;
  const cy = (r) => r.top + r.height / 2;
  const fx = cx(from);
  const fy = cy(from);
  let best = -1;
  let bestScore = Infinity;
  rects.forEach((r, i) => {
    const dx = cx(r) - fx;
    const dy = cy(r) - fy;
    let ahead;
    let side;
    if (dir === 'right') { ahead = dx; side = dy; }
    else if (dir === 'left') { ahead = -dx; side = dy; }
    else if (dir === 'down') { ahead = dy; side = dx; }
    else if (dir === 'up') { ahead = -dy; side = dx; }
    else return;
    if (ahead <= 1) return;
    // Boxes that overlap the current one sideways (same row / column) win over diagonal ones
    const overlaps = dir === 'left' || dir === 'right'
      ? r.top < from.top + from.height && r.top + r.height > from.top
      : r.left < from.left + from.width && r.left + r.width > from.left;
    const score = ahead + Math.abs(side) * (overlaps ? 0.5 : 2);
    if (score < bestScore) { bestScore = score; best = i; }
  });
  return best;
}
