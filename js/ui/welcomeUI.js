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
let userFilter = ""; // filter the trainee list was last drawn with
let confirming = null; // { list: 'user' | 'exercise', key } while a delete waits for confirmation

const TRASH_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg>';
const userKey = (u) => `${u.name.toLowerCase()}|${(u.id || "").toLowerCase()}`;

function deleteButton(label) {
  return `<button type="button" class="welcome-item-delete" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${TRASH_ICON}</button>`;
}

function confirmRow(attrs, text, yes) {
  return `<li class="welcome-list-item is-confirming" ${attrs}>
    <span class="welcome-confirm-text">${text}</span>
    <button type="button" class="welcome-confirm-yes">${escapeHtml(yes)}</button>
    <button type="button" class="welcome-confirm-no">Cancel</button>
  </li>`;
}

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
  userFilter = filter;
  const q = filter.trim().toLowerCase();
  const shown = users.filter((u) => !q || u.name.toLowerCase().includes(q) || (u.id || "").toLowerCase().includes(q));
  if (shown.length === 0) {
    list.innerHTML = `<li class="welcome-list-empty">${
      users.length === 0 ? "No trainees yet. Choose “I am a new user…”." : "No matching trainee. Choose “I am a new user…”."
    }</li>`;
    return;
  }
  const canDelete = typeof cb.onDeleteTrainee === "function";
  list.innerHTML = shown
    .map((u) => {
      const idx = users.indexOf(u);
      if (confirming?.list === "user" && confirming.key === userKey(u)) {
        return confirmRow(`data-index="${idx}"`, `Remove <strong>${escapeHtml(u.name)}</strong> from this list? Saved attempts are kept.`, "Remove");
      }
      const sel = selectedUser && selectedUser.name === u.name && selectedUser.id === u.id;
      return `<li role="option" tabindex="-1" class="welcome-list-item${sel ? " selected" : ""}" aria-selected="${sel}" data-index="${idx}">
        <span class="welcome-item-text">
          <span class="welcome-item-main">${escapeHtml(u.name)}</span>
          <span class="welcome-item-sub">${escapeHtml(u.id || "")}${u.savedAtMs ? ` · ${escapeHtml(fmtDate(u.savedAtMs))}` : ""}</span>
        </span>${canDelete ? deleteButton(`Remove ${u.name}`) : ""}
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
      if (confirming?.list === "exercise" && confirming.key === ex.key) {
        return confirmRow(`data-key="${escapeHtml(ex.key)}"`, `Delete <strong>${escapeHtml(ex.title)}</strong>? It goes to the JSON Library trash.`, "Delete");
      }
      const sel = ex.key === selectedExercise;
      return `<li role="option" tabindex="-1" class="welcome-list-item${sel ? " selected" : ""}" aria-selected="${sel}" data-key="${escapeHtml(ex.key)}">
        <span class="welcome-item-text">
          <span class="welcome-item-main">${escapeHtml(ex.title)}</span>
          <span class="welcome-item-sub">${escapeHtml(ex.subtitle || "")}</span>
        </span>${ex.deletable && typeof cb.onDeleteExercise === "function" ? deleteButton(`Delete ${ex.title}`) : ""}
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
// Delete (trash button -> inline confirmation in the row)
// ---------------------------------------------------------------------------

async function confirmDelete(listName, li) {
  setError("");
  try {
    if (listName === "user") {
      const u = users[Number(li.dataset.index)];
      if (!u) return;
      await cb.onDeleteTrainee(u);
      users = users.filter((x) => x !== u);
      if (selectedUser && userKey(selectedUser) === userKey(u)) {
        selectedUser = null;
        $("welcomeNameInput").value = "";
        $("welcomeIdLine").textContent = "";
      }
      confirming = null;
      renderUsers(selectedUser ? userFilter : $("welcomeNameInput").value);
    } else {
      const key = li.dataset.key;
      await cb.onDeleteExercise(key);
      confirming = null;
      const wasSelected = key === selectedExercise;
      exercises = (await Promise.resolve(cb.getExercises?.()).catch(() => [])) || [];
      if (wasSelected || !exercises.some((e) => e.key === selectedExercise)) {
        selectedExercise = null;
        const next = exercises.find((e) => e.key !== "current") || exercises[0];
        if (next) await selectExercise(next.key, { preview: true });
        // the deleted scenario was loaded: list again so its "Currently loaded" entry goes away
        exercises = (await Promise.resolve(cb.getExercises?.()).catch(() => [])) || [];
        renderExercises();
      } else renderExercises();
    }
  } catch (err) {
    confirming = null;
    listName === "user" ? renderUsers(userFilter) : renderExercises();
    setError(err?.message || "Could not delete that.");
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
  confirming = null;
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
 *   onDeleteTrainee({ name, id }) -> Promise      remove from the list (attempts are kept)
 *   onDeleteExercise(key) -> Promise              exercises with `deletable: true` only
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

  const listKeys = (list, onPick, listName) => {
    const rerender = () => (listName === "user" ? renderUsers(userFilter) : renderExercises());
    list.addEventListener("click", (e) => {
      const li = e.target.closest(".welcome-list-item");
      if (!li) return;
      if (e.target.closest(".welcome-item-delete")) {
        confirming = { list: listName, key: listName === "user" ? userKey(users[Number(li.dataset.index)]) : li.dataset.key };
        rerender();
        list.querySelector(".welcome-confirm-no")?.focus();
        return;
      }
      if (e.target.closest(".welcome-confirm-no")) {
        confirming = null;
        rerender();
        return;
      }
      if (e.target.closest(".welcome-confirm-yes")) {
        confirmDelete(listName, li);
        return;
      }
      if (li.classList.contains("is-confirming")) return;
      onPick(li);
    });
    list.addEventListener("keydown", (e) => {
      const items = [...list.querySelectorAll(".welcome-list-item")];
      const i = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        items[Math.min(items.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
      } else if (e.key === "Delete" && document.activeElement?.classList.contains("welcome-list-item")) {
        document.activeElement.querySelector(".welcome-item-delete")?.click();
      } else if ((e.key === "Enter" || e.key === " ") && document.activeElement?.tagName !== "BUTTON") {
        e.preventDefault();
        if (document.activeElement?.classList.contains("welcome-list-item")) onPick(document.activeElement);
      }
    });
  };
  listKeys($("welcomeUserList"), (li) => {
    const u = users[Number(li.dataset.index)];
    if (u) selectUser(u);
  }, "user");
  listKeys($("welcomeExerciseList"), (li) => selectExercise(li.dataset.key), "exercise");

  $("welcomeNewUserBtn").addEventListener("click", startNewUser);
  $("welcomeEnterBtn").addEventListener("click", enter);
  $("welcomeCloseBtn").addEventListener("click", hideWelcome);
  $("welcomeScreen").addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (confirming) {
        confirming = null;
        renderUsers(userFilter);
        renderExercises();
        return;
      }
      hideWelcome();
    }
  });
}
