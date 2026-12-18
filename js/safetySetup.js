/**
 * js/safetySetup.js
 * Authoritative Safety Depth, UKC calculation, and XTE Corridor parameter manager.
 * Reads/writes strictly through State.safetyConfig via state.js helpers and enforces
 * submission route-locking on all safety parameter mutations.
 */

import {
  State,
  isRouteLocked,
  isSafetyLocked,
  getAuthoritativeSafetyConfig,
  applySafetyConfigToState,
  showToast
} from './state.js';

import { applyDepthRecolor } from './chartEngine.js';
import { saveActiveSession } from './persistenceManager.js';

let safetySetupCheckHandler = null;

export function setSafetySetupHandler(fn) {
  safetySetupCheckHandler = fn;
}

export const setUkcSafetyCheckHandler = setSafetySetupHandler;

/**
 * Pure IHO/IMO Safety Depth calculation from authoritative UKC parameters.
 */
export function calculateUkcSafetyDepth(config = {}) {
  const draft = Math.max(0, Number(config.draft) || 0);
  const policy = config.policy === 'fixed' ? 'fixed' : 'percent';
  const requiredPercent = Math.max(0, Number(config.requiredPercent ?? 15) || 0);
  const fixedMarginMeters = Math.max(0, Number(config.fixedMarginMeters ?? 1.5) || 0);
  const squat = Math.max(0, Number(config.estimatedSquat ?? 0.6) || 0);
  const catzoc = Math.max(0, Number(config.catzocAllowance ?? config.catzocCategory ?? 0.5) || 0);
  const tide = Number(config.heightOfTide ?? 0) || 0;

  const ukcMargin = policy === 'fixed'
    ? fixedMarginMeters
    : draft * (requiredPercent / 100);

  const exactDepth = Math.max(0.5, draft + ukcMargin + squat + catzoc - tide);
  const roundedDepth = Math.round(exactDepth * 10) / 10;

  return {
    draft,
    policy,
    requiredPercent,
    fixedMarginMeters,
    ukcMargin,
    squat,
    catzoc,
    tide,
    exactDepth,
    roundedDepth
  };
}

export function updateTopSafetyReadouts() {
  if (typeof document === 'undefined') return;
  const cfg = getAuthoritativeSafetyConfig(State);
  const safetyEl = document.getElementById('safetyDepthVal');
  const xteEl = document.getElementById('defaultXteVal');
  const statusInd = document.getElementById('ukcStatusIndicator');
  const modalText = document.getElementById('ukcModalPolicyText');

  if (safetyEl) safetyEl.textContent = `${cfg.safetyDepth.toFixed(1)} m`;
  if (xteEl) xteEl.textContent = `${cfg.defaultXte.toFixed(2)} NM`;
  if (statusInd) {
    statusInd.textContent = cfg.ukcEnabled ? 'Required' : 'Optional';
    statusInd.style.color = cfg.ukcEnabled ? 'var(--accent)' : 'var(--text-muted)';
  }
  if (modalText) {
    modalText.textContent = cfg.ukcEnabled ? 'Required' : 'Optional: you may type the safety depth';
  }
}

export function toggleUkcPolicyFields(policy) {
  if (typeof document === 'undefined') return;
  const percentField = document.getElementById('ukcPercentField');
  const fixedField = document.getElementById('ukcFixedField');
  if (!percentField || !fixedField) return;
  if (policy === 'fixed') {
    percentField.style.display = 'none';
    fixedField.style.display = 'flex';
  } else {
    percentField.style.display = 'flex';
    fixedField.style.display = 'none';
  }
}

function readDraftConfigFromInputs() {
  const auth = getAuthoritativeSafetyConfig(State);
  const draftEl = document.getElementById('ukcDraftInput');
  const policyEl = document.getElementById('ukcPolicyTypeSelect');
  const pctEl = document.getElementById('ukcPercentInput');
  const fixedEl = document.getElementById('ukcFixedInput');
  const squatEl = document.getElementById('ukcSquatInput');
  const catzocEl = document.getElementById('ukcCatzocSelect');
  const tideEl = document.getElementById('ukcTideInput');

  const draft = parseFloat(draftEl ? draftEl.value : auth.draft);
  const policy = policyEl ? policyEl.value : auth.policy;
  const requiredPercent = parseFloat(pctEl ? pctEl.value : auth.requiredPercent);
  const fixedMarginMeters = parseFloat(fixedEl ? fixedEl.value : auth.fixedMarginMeters);
  const estimatedSquat = parseFloat(squatEl ? squatEl.value : auth.estimatedSquat);
  const catzocAllowance = parseFloat(catzocEl ? catzocEl.value : auth.catzocAllowance);
  const heightOfTide = parseFloat(tideEl ? tideEl.value : auth.heightOfTide);

  return {
    draft: isFinite(draft) && draft > 0 ? draft : (auth.draft || 7.5),
    policy: policy === 'fixed' ? 'fixed' : 'percent',
    requiredPercent: isFinite(requiredPercent) ? requiredPercent : auth.requiredPercent,
    fixedMarginMeters: isFinite(fixedMarginMeters) ? fixedMarginMeters : auth.fixedMarginMeters,
    estimatedSquat: isFinite(estimatedSquat) ? estimatedSquat : auth.estimatedSquat,
    catzocCategory: catzocEl ? catzocEl.value : auth.catzocCategory,
    catzocAllowance: isFinite(catzocAllowance) ? catzocAllowance : auth.catzocAllowance,
    heightOfTide: isFinite(heightOfTide) ? heightOfTide : auth.heightOfTide
  };
}

export function updateUkcFormula(syncManualInput = true) {
  const inputCfg = readDraftConfigFromInputs();
  const calc = calculateUkcSafetyDepth(inputCfg);

  const marginLabel = calc.policy === 'fixed'
    ? `+ ${calc.ukcMargin.toFixed(2)} m (fixed)`
    : `+ ${calc.ukcMargin.toFixed(2)} m (${calc.requiredPercent}% of draft)`;

  const setTxt = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setTxt('formulaDraftVal', `${calc.draft.toFixed(2)} m`);
  setTxt('formulaUkcMarginVal', marginLabel);
  setTxt('formulaSquatVal', `+ ${calc.squat.toFixed(2)} m`);
  setTxt('formulaCatzocVal', `+ ${calc.catzoc.toFixed(2)} m`);
  setTxt('formulaTideVal', `− ${calc.tide.toFixed(2)} m`);
  setTxt('formulaResultVal', `${calc.exactDepth.toFixed(2)} m (${calc.roundedDepth.toFixed(1)} m)`);

  const manualInp = document.getElementById('ukcManualDepthInput');
  if (manualInp && syncManualInput) {
    manualInp.value = calc.roundedDepth.toFixed(1);
  }

  return calc.roundedDepth;
}

export function syncSafetySetupInputsFromState() {
  if (typeof document === 'undefined') return;
  const cfg = getAuthoritativeSafetyConfig(State);
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };

  setVal('ukcDraftInput', cfg.draft > 0 ? cfg.draft : (State.vessel?.draft || 7.5));
  setVal('ukcPolicyTypeSelect', cfg.policy || 'percent');
  toggleUkcPolicyFields(cfg.policy || 'percent');
  setVal('ukcPercentInput', cfg.requiredPercent);
  setVal('ukcFixedInput', cfg.fixedMarginMeters);
  setVal('ukcSquatInput', cfg.estimatedSquat);
  setVal('ukcCatzocSelect', cfg.catzocCategory);
  setVal('ukcTideInput', cfg.heightOfTide);
  setVal('ukcDefaultXteInput', cfg.defaultXte.toFixed(2));
  setVal('ukcManualDepthInput', cfg.safetyDepth.toFixed(1));

  const enforceCheckbox = document.getElementById('ukcModalEnforceCheckbox');
  if (enforceCheckbox) enforceCheckbox.checked = Boolean(cfg.ukcEnabled);

  const locked = isSafetyLocked(State);
  const lockedNote = document.getElementById('ukcLockedNote');
  if (lockedNote) lockedNote.hidden = !locked || isRouteLocked(State);
  [
    'ukcModalEnforceCheckbox',
    'ukcDraftInput',
    'ukcPolicyTypeSelect',
    'ukcPercentInput',
    'ukcFixedInput',
    'ukcSquatInput',
    'ukcCatzocSelect',
    'ukcTideInput',
    'ukcDefaultXteInput',
    'ukcManualDepthInput',
    'ukcApplyBtn'
  ].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = locked;
  });

  updateTopSafetyReadouts();
}

export function openSafetySetupModal() {
  syncSafetySetupInputsFromState();
  updateUkcFormula(false);
  const cfg = getAuthoritativeSafetyConfig(State);
  const manualInp = document.getElementById('ukcManualDepthInput');
  if (manualInp && isFinite(cfg.safetyDepth)) {
    manualInp.value = cfg.safetyDepth.toFixed(1);
  }
  const ukcModal = document.getElementById('ukcModal');
  if (ukcModal) ukcModal.classList.add('active');
}

export function applyUkcSetup(overrides = null) {
  if (isSafetyLocked(State)) {
    showToast(
      isRouteLocked(State)
        ? 'Your route is submitted and locked: the safety depth can\'t be changed.'
        : 'The safety depth, XTE and UKC are set by this exercise. You can read them but not change them.',
      'warning',
      3000
    );
    return false;
  }

  const auth = getAuthoritativeSafetyConfig(State);
  const inputCfg = overrides ? { ...auth, ...overrides } : readDraftConfigFromInputs();
  const calc = calculateUkcSafetyDepth(inputCfg);

  let appliedDepth = calc.roundedDepth;
  let appliedXte = auth.defaultXte;
  let ukcEnabled = auth.ukcEnabled;

  if (overrides && typeof overrides === 'object') {
    if (isFinite(Number(overrides.safetyDepth)) && Number(overrides.safetyDepth) >= 1.0) {
      appliedDepth = Number(overrides.safetyDepth);
    }
    if (isFinite(Number(overrides.defaultXte)) && Number(overrides.defaultXte) >= 0.01) {
      appliedXte = Number(overrides.defaultXte);
    }
    if (overrides.ukcEnabled !== undefined) {
      ukcEnabled = Boolean(overrides.ukcEnabled);
    }
  } else {
    const equationDepth = updateUkcFormula(false);
    const manualInp = document.getElementById('ukcManualDepthInput');
    const manualDepthRaw = parseFloat(manualInp ? manualInp.value : equationDepth);
    appliedDepth = isFinite(manualDepthRaw) && manualDepthRaw >= 1.0 ? manualDepthRaw : equationDepth;

    const xteInp = document.getElementById('ukcDefaultXteInput');
    const xteRaw = parseFloat(xteInp ? xteInp.value : auth.defaultXte);
    appliedXte = isFinite(xteRaw) && xteRaw >= 0.01 ? xteRaw : auth.defaultXte;

    const enforceCheckbox = document.getElementById('ukcModalEnforceCheckbox');
    ukcEnabled = enforceCheckbox ? enforceCheckbox.checked : auth.ukcEnabled;
  }

  applySafetyConfigToState({
    ...inputCfg,
    safetyDepth: appliedDepth,
    defaultXte: appliedXte,
    ukcEnabled
  }, State);

  updateTopSafetyReadouts();
  applyDepthRecolor();
  saveActiveSession(State);

  if (typeof document !== 'undefined') {
    const ukcModal = document.getElementById('ukcModal');
    if (ukcModal) ukcModal.classList.remove('active');
  }

  if (State.waypoints.length >= 2 && typeof safetySetupCheckHandler === 'function') {
    safetySetupCheckHandler();
  }
  showToast(`Applied: safety depth ${appliedDepth.toFixed(1)} m · XTE ${appliedXte.toFixed(2)} NM`, 'success', 2800);
  return true;
}

export function wireUkcModalEvents() {
  const ukcModal = document.getElementById('ukcModal');
  const openBtn = document.getElementById('ukcModalBtn');
  const closeBtn = document.getElementById('ukcCloseBtn');
  const cancelBtn = document.getElementById('ukcCancelBtn');
  const policySelect = document.getElementById('ukcPolicyTypeSelect');
  const enforceCheckbox = document.getElementById('ukcModalEnforceCheckbox');
  const applyBtn = document.getElementById('ukcApplyBtn');

  if (openBtn) openBtn.addEventListener('click', openSafetySetupModal);
  if (closeBtn && ukcModal) closeBtn.addEventListener('click', () => ukcModal.classList.remove('active'));
  if (cancelBtn && ukcModal) cancelBtn.addEventListener('click', () => ukcModal.classList.remove('active'));

  if (policySelect) {
    policySelect.addEventListener('change', (e) => {
      if (isSafetyLocked(State)) return;
      toggleUkcPolicyFields(e.target.value);
      updateUkcFormula(true);
    });
  }

  if (enforceCheckbox) {
    enforceCheckbox.addEventListener('change', (e) => {
      if (isSafetyLocked(State)) {
        e.target.checked = getAuthoritativeSafetyConfig(State).ukcEnabled;
        return;
      }
      const isReq = e.target.checked;
      const modalText = document.getElementById('ukcModalPolicyText');
      const statusInd = document.getElementById('ukcStatusIndicator');
      if (modalText) modalText.textContent = isReq ? 'Required' : 'Optional: you may type the safety depth';
      if (statusInd) {
        statusInd.textContent = isReq ? 'Required' : 'Optional';
        statusInd.style.color = isReq ? 'var(--accent)' : 'var(--text-muted)';
      }
    });
  }

  ['ukcDraftInput', 'ukcPercentInput', 'ukcFixedInput', 'ukcSquatInput', 'ukcCatzocSelect', 'ukcTideInput'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', () => {
      if (!isSafetyLocked(State)) updateUkcFormula(true);
    });
    el.addEventListener('change', () => {
      if (!isSafetyLocked(State)) updateUkcFormula(true);
    });
  });

  if (applyBtn) {
    applyBtn.addEventListener('click', () => applyUkcSetup());
  }
}
