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
let trainee = null; // { name, id } confirmed in step 1

// Manage view state
let manageTab = "trainees"; // 'trainees' | 'scenarios'
let confirming = null; // key of the row waiting for delete confirmation

const TRASH_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg>';
const userKey = (u) => `${u.name.toLowerCase()}|${(u.id || "").toLowerCase()}`;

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
      const idx = users.indexOf(u);
      const sel = selectedUser && selectedUser.name === u.name && selectedUser.id === u.id;
      return `<li role="option" tabindex="-1" class="welcome-list-item${sel ? " selected" : ""}" aria-selected="${sel}" data-index="${idx}">
        <span class="welcome-item-text">
          <span class="welcome-item-main">${escapeHtml(u.name)}</span>
          <span class="welcome-item-sub">${escapeHtml(u.id || "")}${u.savedAtMs ? ` · ${escapeHtml(fmtDate(u.savedAtMs))}` : ""}</span>
        </span>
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
        <span class="welcome-item-text">
          <span class="welcome-item-main">${escapeHtml(ex.title)}</span>
          <span class="welcome-item-sub">${escapeHtml(ex.subtitle || "")}</span>
        </span>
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
// Manage view: remove trainees / delete scenarios, kept apart from the sign-in lists
// ---------------------------------------------------------------------------

function setManageError(msg) {
  const el = $("manageError");
  el.hidden = !msg;
  el.textContent = msg || "";
}

function manageRows() {
  return manageTab === "trainees"
    ? users.map((u) => ({
        key: `u:${userKey(u)}`,
        title: u.name,
        sub: `${u.id || "No ID"}${u.savedAtMs ? ` · last active ${fmtDate(u.savedAtMs)}` : ""}`,
        deletable: true,
        action: "Remove",
        question: `Remove <strong>${escapeHtml(u.name)}</strong> from the list?`,
        user: u,
      }))
    : exercises
        .filter((ex) => ex.key !== "free" && ex.key !== "current")
        .map((ex) => ({
          key: ex.key,
          title: ex.title,
          sub: ex.subtitle,
          deletable: Boolean(ex.deletable),
          action: "Delete",
          question: `Delete <strong>${escapeHtml(ex.title)}</strong>?`,
        }));
}

function renderManage() {
  document.querySelectorAll(".manage-tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === manageTab)));
  $("manageTraineeCount").textContent = String(users.length);
  $("manageScenarioCount").textContent = String(exercises.filter((e) => e.deletable).length);
  $("manageNote").textContent =
    manageTab === "trainees"
      ? "Removing a trainee only hides them from the sign-in list. Their saved attempts and backups are kept, and they come back if they sign in again."
      : "Deleted scenarios go to the JSON Library trash and can be restored from the JSON Library. Built-in exercises can't be deleted.";
  const q = $("manageSearch").value.trim().toLowerCase();
  const rows = manageRows().filter((r) => !q || r.title.toLowerCase().includes(q) || r.sub.toLowerCase().includes(q));
  const list = $("manageList");
  if (rows.length === 0) {
    list.innerHTML = `<li class="welcome-list-empty">${q ? "Nothing matches your search." : manageTab === "trainees" ? "No trainees yet." : "No scenarios yet."}</li>`;
    return;
  }
  list.innerHTML = rows
    .map((r) => {
      const attrs = `data-key="${escapeHtml(r.key)}"`;
      if (confirming === r.key) {
        return `<li class="welcome-list-item is-confirming" ${attrs}>
          <span class="welcome-confirm-text">${r.question}</span>
          <button type="button" class="welcome-confirm-yes">${escapeHtml(r.action)}</button>
          <button type="button" class="welcome-confirm-no">Cancel</button>
        </li>`;
      }
      return `<li class="welcome-list-item" ${attrs}>
        <span class="manage-item-text">
          <span class="welcome-item-main">${escapeHtml(r.title)}</span>
          <span class="welcome-item-sub">${escapeHtml(r.sub || "")}</span>
        </span>${
          r.deletable
            ? `<button type="button" class="manage-delete" aria-label="${escapeHtml(`${r.action} ${r.title}`)}">${TRASH_ICON}${escapeHtml(r.action)}</button>`
            : `<span class="manage-locked" title="Built-in exercises cannot be deleted">Locked</span>`
        }
      </li>`;
    })
    .join("");
}

async function doDelete(key) {
  setManageError("");
  try {
    const row = manageRows().find((r) => r.key === key);
    if (!row) return;
    if (manageTab === "trainees") {
      await cb.onDeleteTrainee(row.user);
      users = users.filter((u) => u !== row.user);
      if (selectedUser && userKey(selectedUser) === userKey(row.user)) {
        selectedUser = null;
        $("welcomeNameInput").value = "";
        $("welcomeIdLine").textContent = "";
      }
    } else {
      await cb.onDeleteExercise(key);
      exercises = (await Promise.resolve(cb.getExercises?.()).catch(() => [])) || [];
      if (key === selectedExercise) selectedExercise = null;
    }
  } catch (err) {
    setManageError(err?.message || "Could not delete that.");
  }
  confirming = null;
  renderManage();
}

function openManage() {
  confirming = null;
  setManageError("");
  $("manageSearch").value = "";
  $("welcomeMainView").hidden = true;
  $("welcomeManageView").hidden = false;
  renderManage();
  $("manageSearch").focus();
}

async function closeManage() {
  confirming = null;
  $("welcomeManageView").hidden = true;
  $("welcomeMainView").hidden = false;
  renderUsers($("welcomeNameInput").value && selectedUser ? "" : $("welcomeNameInput").value);
  // the selected exercise may have been deleted: fall back to the first one and preview it
  if (!exercises.some((e) => e.key === selectedExercise)) {
    const next = exercises.find((e) => e.key !== "current") || exercises[0];
    if (next) await selectExercise(next.key, { preview: true });
    // a deleted scenario that was loaded leaves a "Currently loaded" entry: list again
    exercises = (await Promise.resolve(cb.getExercises?.()).catch(() => [])) || [];
  }
  renderExercises();
  $("welcomeManageBtn").focus();
}

// ---------------------------------------------------------------------------
// Enter
// ---------------------------------------------------------------------------

function setStage(stage) {
  $("welcomeMainView").dataset.stage = stage;
  setError("");
  if (stage === "exercise") {
    $("welcomeWhoName").textContent = trainee ? `${trainee.name} · ${trainee.id}` : "";
    setTimeout(() => $("welcomeExerciseList").querySelector(".selected")?.focus({ preventScroll: true }) ?? $("welcomeEnterBtn").focus(), 0);
  } else {
    setTimeout(() => $("welcomeNameInput").focus(), 0);
  }
}

/** Step 1 -> 2: check the name (+ ID for a new trainee) and move on to the exercise. */
function confirmTrainee() {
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
  trainee = { name, id };
  setStage("exercise");
}

async function enter() {
  if (!trainee) return setStage("user");
  if (!selectedExercise) {
    setError("Choose an exercise.");
    return;
  }
  setError("");
  await cb.onEnter?.({ name: trainee.name, id: trainee.id, exerciseKey: selectedExercise });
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
  trainee = null;
  $("welcomeMainView").dataset.stage = "user";
  if ($("welcomeManageView")) $("welcomeManageView").hidden = true;
  if ($("welcomeCreateView")?.hidden !== false) $("welcomeMainView").hidden = false;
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
      confirmTrainee();
    }
  });
  $("welcomeIdInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      confirmTrainee();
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
    if (!u) return;
    selectUser(u);
    confirmTrainee(); // picking a known trainee goes straight to the exercise step
  });
  listKeys($("welcomeExerciseList"), (li) => selectExercise(li.dataset.key));
  $("welcomeNextBtn").addEventListener("click", confirmTrainee);
  $("welcomeBackBtn").addEventListener("click", () => setStage("user"));
  $("welcomeChangeUserBtn").addEventListener("click", () => setStage("user"));

  // Manage view
  $("welcomeManageBtn").addEventListener("click", openManage);
  $("manageBackBtn").addEventListener("click", closeManage);
  $("manageSearch").addEventListener("input", () => {
    confirming = null;
    renderManage();
  });
  document.querySelectorAll(".manage-tab").forEach((t) =>
    t.addEventListener("click", () => {
      manageTab = t.dataset.tab;
      confirming = null;
      setManageError("");
      renderManage();
    })
  );
  $("manageList").addEventListener("click", (e) => {
    const li = e.target.closest(".welcome-list-item");
    if (!li) return;
    if (e.target.closest(".manage-delete")) {
      confirming = li.dataset.key;
      renderManage();
      $("manageList").querySelector(".welcome-confirm-no")?.focus();
    } else if (e.target.closest(".welcome-confirm-no")) {
      confirming = null;
      renderManage();
    } else if (e.target.closest(".welcome-confirm-yes")) {
      doDelete(li.dataset.key);
    }
  });

  $("welcomeNewUserBtn").addEventListener("click", startNewUser);
  $("welcomeEnterBtn").addEventListener("click", enter);
  $("welcomeCloseBtn").addEventListener("click", hideWelcome);
  $("welcomeScreen").addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (!$("welcomeManageView").hidden) {
        if (confirming) {
          confirming = null;
          renderManage();
        } else closeManage();
        return;
      }
      hideWelcome();
    }
  });
}
