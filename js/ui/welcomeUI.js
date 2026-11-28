/**
 * js/ui/welcomeUI.js
 * Start-up welcome screen (#welcomeScreen): pick or create the trainee, choose an exercise,
 * and see a live preview of its chart on the map behind the card. Opened again from the
 * MIST logo in the top bar. The app supplies data and actions through callbacks.
 */

import { escapeHtml } from "../state.js";

let cb = {};
let users = [];
let exercises = [];
let selectedUser = null; // { name, id }
let selectedExercise = null; // key
let isNewUser = false;
let previewToken = 0;

const $ = (id) => document.getElementById(id);

function setError(msg) {
  const el = $("welcomeError");
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || "";
}

function fmtDate(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

function renderUsers(filter = "") {
  const list = $("welcomeUserList");
  if (!list) return;
  const q = filter.trim().toLowerCase();
  const shown = users.filter((u) => !q || u.name.toLowerCase().includes(q) || (u.id || "").toLowerCase().includes(q));
  if (shown.length === 0) {
    list.innerHTML = `<li class="welcome-list-empty">${
      users.length === 0 ? "No trainees yet. Choose “I am a new user…”." : "No matching trainee. Choose “I am a new user…”."
    }</li>`;
    return;
  }
  list.innerHTML = shown
    .map((u) => {
      const sel = selectedUser && selectedUser.name === u.name && selectedUser.id === u.id;
      return `<li role="option" tabindex="-1" class="welcome-list-item${sel ? " selected" : ""}" aria-selected="${sel}" data-index="${users.indexOf(u)}">
        <span class="welcome-item-main">${escapeHtml(u.name)}</span>
        <span class="welcome-item-sub">${escapeHtml(u.id || "")}${u.savedAtMs ? ` · ${escapeHtml(fmtDate(u.savedAtMs))}` : ""}</span>
      </li>`;
    })
    .join("");
}

function selectUser(u) {
  selectedUser = u ? { name: u.name, id: u.id || "" } : null;
  isNewUser = false;
  $("welcomeNewUserFields").hidden = true;
  $("welcomeNewUserBtn").setAttribute("aria-expanded", "false");
  if (u) $("welcomeNameInput").value = u.name;
  const line = $("welcomeIdLine");
  if (line) line.textContent = u && u.id ? `Student ID: ${u.id}` : "";
  setError("");
  renderUsers("");
}

function startNewUser() {
  isNewUser = true;
  selectedUser = null;
  $("welcomeNewUserFields").hidden = false;
  $("welcomeNewUserBtn").setAttribute("aria-expanded", "true");
  $("welcomeIdLine").textContent = "";
  const name = $("welcomeNameInput");
  if (users.some((u) => u.name === name.value.trim())) name.value = "";
  renderUsers(name.value);
  name.focus();
}

// ---------------------------------------------------------------------------
// Exercises (+ live chart preview on the map behind the card)
// ---------------------------------------------------------------------------

function renderExercises() {
  const list = $("welcomeExerciseList");
  if (!list) return;
  list.innerHTML = exercises
    .map((ex) => {
      const sel = ex.key === selectedExercise;
      return `<li role="option" tabindex="-1" class="welcome-list-item${sel ? " selected" : ""}" aria-selected="${sel}" data-key="${escapeHtml(ex.key)}">
        <span class="welcome-item-main">${escapeHtml(ex.title)}</span>
        <span class="welcome-item-sub">${escapeHtml(ex.subtitle || "")}</span>
      </li>`;
    })
    .join("");
}

async function selectExercise(key, { preview = true } = {}) {
  if (!exercises.some((e) => e.key === key)) return;
  selectedExercise = key;
  renderExercises();
  const ex = exercises.find((e) => e.key === key);
  const cap = $("welcomePreviewTitle");
  if (cap) cap.textContent = ex?.title || "";
  if (!preview || typeof cb.onPreviewExercise !== "function") return;
  const token = ++previewToken;
  $("welcomeScreen")?.classList.add("is-loading");
  try {
    await cb.onPreviewExercise(key);
  } catch (err) {
    if (token === previewToken) setError(err?.message || "Could not load that exercise.");
  } finally {
    if (token === previewToken) $("welcomeScreen")?.classList.remove("is-loading");
  }
}

// ---------------------------------------------------------------------------
// Enter
// ---------------------------------------------------------------------------

async function enter() {
  const name = $("welcomeNameInput").value.trim();
  let id = "";
  if (isNewUser) {
    id = $("welcomeIdInput").value.trim();
  } else if (selectedUser && selectedUser.name === name) {
    id = selectedUser.id;
  } else {
    const match = users.find((u) => u.name.toLowerCase() === name.toLowerCase());
    if (match) id = match.id || "";
  }
  if (!name) {
    setError("Enter your name, or pick it from the list.");
    $("welcomeNameInput").focus();
    return;
  }
  if (!id) {
    if (!isNewUser) startNewUser();
    $("welcomeNameInput").value = name;
    setError("Enter your student ID.");
    $("welcomeIdInput").focus();
    return;
  }
  if (!selectedExercise) {
    setError("Choose an exercise.");
    return;
  }
  setError("");
  await cb.onEnter?.({ name, id, exerciseKey: selectedExercise });
  hideWelcome();
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

/** Reloads the exercise list (e.g. after creating a scenario) and selects + previews `selectKey`. */
export async function refreshExercises(selectKey = null) {
  exercises = (await Promise.resolve(cb.getExercises?.()).catch(() => [])) || [];
  const key = exercises.some((e) => e.key === selectKey) ? selectKey : selectedExercise;
  if (key) await selectExercise(key, { preview: true });
  else renderExercises();
}

export function isWelcomeOpen() {
  return Boolean($("welcomeScreen") && !$("welcomeScreen").hidden);
}

export function hideWelcome() {
  const el = $("welcomeScreen");
  if (!el || el.hidden) return;
  el.hidden = true;
  document.body.classList.remove("welcome-open");
  cb.onClose?.();
}

export async function showWelcome() {
  const el = $("welcomeScreen");
  if (!el) return;
  setError("");
  document.body.classList.add("welcome-open");
  el.hidden = false;
  cb.onOpen?.();

  const current = cb.getCurrent?.() || {};
  [users, exercises] = await Promise.all([
    Promise.resolve(cb.getKnownTrainees?.()).catch(() => []),
    Promise.resolve(cb.getExercises?.()).catch(() => []),
  ]);
  users = users || [];
  exercises = exercises || [];

  const attempt = $("welcomeAttempt");
  if (attempt) {
    attempt.hidden = !current.attemptText;
    attempt.textContent = current.attemptText || "";
  }

  const t = current.trainee;
  const known = t?.name && users.find((u) => u.name === t.name && (u.id || "") === (t.id || ""));
  if (known) selectUser(known);
  else if (t?.name) {
    selectedUser = { name: t.name, id: t.id || "" };
    $("welcomeNameInput").value = t.name;
    $("welcomeIdLine").textContent = t.id ? `Student ID: ${t.id}` : "";
    renderUsers("");
  } else {
    selectedUser = null;
    $("welcomeNameInput").value = "";
    $("welcomeIdLine").textContent = "";
    renderUsers("");
  }

  // The exercise already loaded in the app is pre-selected (no reload); otherwise the first one
  const currentKey = current.scenarioId
    ? exercises.find((e) => e.scenarioId === current.scenarioId)?.key
    : exercises.find((e) => e.key === "free")?.key;
  const startKey = currentKey || exercises[0]?.key;
  if (startKey) await selectExercise(startKey, { preview: startKey !== currentKey });
  setTimeout(() => $("welcomeNameInput")?.focus(), 50);
}

/**
 * @param {object} callbacks
 *   getKnownTrainees() -> [{ name, id, savedAtMs }]
 *   getExercises() -> [{ key, title, subtitle }]
 *   getCurrent() -> { trainee: { name, id }, exerciseKey, attemptText }
 *   onPreviewExercise(key) -> Promise   load the exercise so the map behind shows it
 *   onEnter({ name, id, exerciseKey }) -> Promise
 *   onOpen(), onClose()
 */
export function wireWelcome(callbacks = {}) {
  cb = callbacks;
  if (typeof document === "undefined" || !$("welcomeScreen")) return;

  const nameInput = $("welcomeNameInput");
  nameInput.addEventListener("input", () => {
    setError("");
    if (selectedUser && selectedUser.name !== nameInput.value) {
      selectedUser = null;
      $("welcomeIdLine").textContent = "";
    }
    renderUsers(nameInput.value);
  });
  nameInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      $("welcomeUserList").querySelector(".welcome-list-item")?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      enter();
    }
  });
  $("welcomeIdInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      enter();
    }
  });

  const listKeys = (list, onPick) => {
    list.addEventListener("click", (e) => {
      const li = e.target.closest(".welcome-list-item");
      if (li) onPick(li);
    });
    list.addEventListener("keydown", (e) => {
      const items = [...list.querySelectorAll(".welcome-list-item")];
      const i = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        items[Math.min(items.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (document.activeElement?.classList.contains("welcome-list-item")) onPick(document.activeElement);
      }
    });
  };
  listKeys($("welcomeUserList"), (li) => {
    const u = users[Number(li.dataset.index)];
    if (u) selectUser(u);
  });
  listKeys($("welcomeExerciseList"), (li) => selectExercise(li.dataset.key));

  $("welcomeNewUserBtn").addEventListener("click", startNewUser);
  $("welcomeEnterBtn").addEventListener("click", enter);
  $("welcomeCloseBtn").addEventListener("click", hideWelcome);
  $("welcomeScreen").addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      hideWelcome();
    }
  });
}
