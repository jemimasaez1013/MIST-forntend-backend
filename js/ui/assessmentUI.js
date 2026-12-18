/**
 * js/ui/assessmentUI.js
 * Presentation & DOM controller for assessment timer display, submission locking chrome,
 * submission confirmation modal, assessment results & rubric modal, debrief acknowledgment form,
 * IMO A.893(21) printable report modal, and client file downloads.
 */

import { APPRAISAL_SECTIONS } from '../appraisal.js';

/**
 * A finding made by the rubric (target bearings, courses, points): the answer key, for the instructor
 * only. Attempts saved before the tag existed are recognised by their id ("rule-…").
 */
export const isRubricFinding = (a) => Boolean(a?.rubricOnly) || String(a?.id || '').startsWith('rule-');
import {
  escapeHtml,
  formatMaritimeCoord,
  formatElapsedDuration
} from '../state.js';

const LOCK_ICON_SVG = '<rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>';
const PAUSE_ICON_SVG = '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>';
const PLAY_ICON_SVG = '<polygon points="5 3 19 12 5 21 5 3"></polygon>';

const LOCKED_EDITOR_CONTROL_IDS = [
  'toolAddWp',
  'toolInsertWp',
  'toolDeleteWp',
  'toolCreateRoute',
  'toolEditWp',
  'toolNoGo',
  'toolMarker',
  'toolPiLine',
  'clearRouteBtn',
  'addWpManualBtn',
  'reverseRouteBtn',
  'scenImportChartBtn',
  'scenClearChartBtn'
];

let clockListenersAttached = false;

export function updateTimerDisplayUI({ remainingSecs = 0, isTimedWarning = false } = {}) {
  if (typeof document === 'undefined') return;
  const mins = Math.floor((remainingSecs || 0) / 60);
  const secs = (remainingSecs || 0) % 60;
  const text = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  const el = document.getElementById('timerDisplay');
  if (el) el.textContent = text;

  const briefingTimerEl = document.getElementById('briefingTimerReadout');
  if (briefingTimerEl) {
    briefingTimerEl.textContent = text;
    briefingTimerEl.style.color = isTimedWarning ? 'var(--danger)' : '';
  }

  const timerBox = document.getElementById('examTimer');
  if (timerBox) {
    timerBox.classList.toggle('warning', Boolean(isTimedWarning));
  }
}

export function syncTimerStartChromeUI({ isTimedScenario = false } = {}) {
  if (typeof document === 'undefined') return;
  const icon = document.getElementById('timerIcon');
  if (icon) {
    icon.innerHTML = isTimedScenario ? LOCK_ICON_SVG : PAUSE_ICON_SVG;
  }
  const toggleBtn = document.getElementById('timerToggleBtn');
  if (toggleBtn && isTimedScenario) {
    toggleBtn.title = 'Exam timer running. It can\'t be paused.';
  }
  const briefingStartBtn = document.getElementById('briefingStartTimerBtn');
  if (briefingStartBtn && !briefingStartBtn.disabled) {
    briefingStartBtn.textContent = 'Back to the chart →';
  }
}

export function syncTimerPlayPauseIconUI(isRunning) {
  if (typeof document === 'undefined') return;
  const icon = document.getElementById('timerIcon');
  if (icon) {
    icon.innerHTML = isRunning ? PAUSE_ICON_SVG : PLAY_ICON_SVG;
  }
}

export function bindTimerVisibilityEvents(onSync) {
  if (clockListenersAttached || typeof window === 'undefined' || typeof document === 'undefined') return;
  clockListenersAttached = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && typeof onSync === 'function') {
      onSync();
    }
  });
  window.addEventListener('focus', () => {
    if (typeof onSync === 'function') {
      onSync();
    }
  });
}

export function syncSubmissionLockDOM(isLocked) {
  if (typeof document === 'undefined') return;
  const locked = Boolean(isLocked);
  document.body.classList.toggle('route-locked', locked);

  const icon = document.getElementById('timerIcon');
  if (icon && locked) {
    icon.innerHTML = LOCK_ICON_SVG;
  }

  const timerToggleBtn = document.getElementById('timerToggleBtn');
  if (timerToggleBtn) {
    timerToggleBtn.disabled = locked;
  }

  const submitBtn = document.getElementById('submitAssessmentBtn');
  if (submitBtn) {
    submitBtn.disabled = locked;
    submitBtn.textContent = locked ? 'Submitted · locked' : 'Submit route';
  }

  const briefingStartBtn = document.getElementById('briefingStartTimerBtn');
  if (briefingStartBtn) {
    briefingStartBtn.disabled = locked;
    if (locked) {
      briefingStartBtn.textContent = 'Submitted · locked';
    } else if (briefingStartBtn.textContent === 'Submitted · locked') {
      briefingStartBtn.textContent = 'Read briefing & start exam →';
    }
  }

  LOCKED_EDITOR_CONTROL_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.disabled = locked;
  });
}

export function openSubmitConfirmModalUI({
  wpCount = 0,
  totalDistNM = 0,
  totalMinutes = 0,
  critCount = 0,
  warnCount = 0
} = {}) {
  if (typeof document === 'undefined') return;
  const wpCountEl = document.getElementById('submitConfirmWpCount');
  const distEl = document.getElementById('submitConfirmDist');
  const timeEl = document.getElementById('submitConfirmTime');
  const alertsEl = document.getElementById('submitConfirmAlerts');

  if (wpCountEl) wpCountEl.textContent = wpCount;
  if (distEl) distEl.textContent = `${Number(totalDistNM || 0).toFixed(2)} NM`;
  const h = Math.floor((totalMinutes || 0) / 60);
  const m = (totalMinutes || 0) % 60;
  if (timeEl) timeEl.textContent = `${h.toString().padStart(2, '0')}h ${m.toString().padStart(2, '0')}m`;

  if (alertsEl) {
    alertsEl.innerHTML = `
      <span style="color:${critCount > 0 ? 'var(--danger)' : 'var(--success)'}; font-weight:700;">
        ${critCount} danger${critCount === 1 ? '' : 's'}
      </span>,
      <span style="color:${warnCount > 0 ? 'var(--warning)' : 'var(--text-muted)'}; font-weight:700;">
        ${warnCount} warning${warnCount === 1 ? '' : 's'}
      </span>
    `;
  }

  document.getElementById('submitConfirmModal')?.classList.add('active');
}

export function closeSubmitConfirmModalUI() {
  if (typeof document === 'undefined') return;
  document.getElementById('submitConfirmModal')?.classList.remove('active');
}

/** Results window: shows one part (Route checks, Rubric score, What was found, Debrief sign-off). */
export function showResultsPane(name) {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('assessmentModal');
  if (!modal) return;
  modal.querySelectorAll('.results-tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.pane === name)));
  modal.querySelectorAll('[data-results-pane]').forEach((p) => { p.hidden = p.dataset.resultsPane !== name; });
}

export function openAssessmentModalUI() {
  if (typeof document === 'undefined') return;
  showResultsPane('checks'); // each time results open, start on the route checks
  document.getElementById('assessmentModal')?.classList.add('active');
}

export function closeAssessmentModalUI() {
  if (typeof document === 'undefined') return;
  document.getElementById('assessmentModal')?.classList.remove('active');
}

export function syncDebriefFormUI(acknowledgment = null, candidate = null) {
  if (typeof document === 'undefined') return;
  const debriefTrainee = document.getElementById('debriefTraineeInput');
  const debriefAssessor = document.getElementById('debriefAssessorInput');
  const debriefNotes = document.getElementById('debriefNotesInput');
  const debriefAckCheckbox = document.getElementById('debriefAckCheckbox');
  const debriefAckStatus = document.getElementById('debriefAckStatus');
  if (!debriefTrainee || !debriefAssessor || !debriefNotes || !debriefAckCheckbox || !debriefAckStatus) {
    return;
  }

  if (acknowledgment) {
    debriefTrainee.value = acknowledgment.traineeName || '';
    debriefAssessor.value = acknowledgment.assessorName || '';
    debriefNotes.value = acknowledgment.notes || '';
    debriefAckCheckbox.checked = !!acknowledgment.acknowledged;
    debriefAckStatus.textContent = acknowledgment.acknowledged
      ? `Signed off · ${acknowledgment.timestamp}`
      : 'Saved, not signed off';
    debriefAckStatus.style.color = acknowledgment.acknowledged ? 'var(--success)' : 'var(--warning)';
  } else {
    const candidateName = (candidate?.traineeName || '').trim();
    const candidateId = (candidate?.studentId || '').trim();
    debriefTrainee.value = candidateName
      ? (candidateId ? `${candidateName} (${candidateId})` : candidateName)
      : (candidateId || '');
    debriefAssessor.value = '';
    debriefNotes.value = '';
    debriefAckCheckbox.checked = false;
    debriefAckStatus.textContent = 'Not signed off yet';
    debriefAckStatus.style.color = 'var(--text-muted)';
  }
}

export function readDebriefFormValues() {
  if (typeof document === 'undefined') {
    return { traineeName: '', assessorName: '', notes: '', acknowledged: false };
  }
  const traineeEl = document.getElementById('debriefTraineeInput');
  const assessorEl = document.getElementById('debriefAssessorInput');
  const notesEl = document.getElementById('debriefNotesInput');
  const ackEl = document.getElementById('debriefAckCheckbox');

  return {
    traineeName: traineeEl ? traineeEl.value.trim() : '',
    assessorName: assessorEl ? assessorEl.value.trim() : '',
    notes: notesEl ? notesEl.value.trim() : '',
    acknowledged: ackEl ? ackEl.checked : false
  };
}

export function syncDebriefAckStatusUI(timestamp) {
  if (typeof document === 'undefined') return;
  const statusEl = document.getElementById('debriefAckStatus');
  if (statusEl) {
    statusEl.textContent = `Signed off · ${timestamp}`;
    statusEl.style.color = 'var(--success)';
  }
}

export function renderAssessmentModalUI(result, {
  isGibraltarPreset = false,
  debriefAcknowledgment = null,
  candidate = null,
  onFlyToHazard = null
} = {}) {
  if (typeof document === 'undefined' || !result) return;

  const scoreSection = document.getElementById('assessmentScoreSection');
  const matrixTbody = document.getElementById('assessmentMatrixTbody');
  const findingsList = document.getElementById('assessmentFindingsList');
  const rubricDetailsContainer = document.getElementById('assessmentRubricDetailsContainer');

  const matrixPassedRatio = document.getElementById('matrixPassedRatio');
  const findingsCountLabel = document.getElementById('assessmentFindingsCountLabel');
  const rubricStatusTitle = document.getElementById('rubricStatusTitle');
  const rubricStatusSubtitle = document.getElementById('rubricStatusSubtitle');
  const loadDefaultRubricBtn = document.getElementById('loadDefaultRubricBtn');
  const unloadRubricBtn = document.getElementById('unloadRubricBtn');
  const exportRubricBtn = document.getElementById('exportRubricBtn');

  const { totalChecks, passedChecks, criticalCount, warningCount, matrix } = result.checksSummary;

  if (matrixPassedRatio) {
    matrixPassedRatio.textContent = `${passedChecks} of ${totalChecks} checks passed`;
  }
  if (findingsCountLabel) {
    findingsCountLabel.textContent = `${result.safetyAlerts.length} total finding(s) (${criticalCount} Critical, ${warningCount} Warning)`;
  }

  if (matrixTbody) {
    matrixTbody.innerHTML = '';
    matrix.forEach((c) => {
      const tr = document.createElement('tr');
      const badgeClass = c.status === 'PASSED' ? 'passed' : (c.status === 'FAILED' ? 'failed' : 'warning');
      tr.innerHTML = `
        <td style="text-align:center; font-weight:700; font-family:var(--font-mono);">${c.number}</td>
        <td style="font-weight:600; color:var(--text-primary);">${escapeHtml(c.name)}</td>
        <td style="text-align:center;">
          <span class="check-status-badge ${badgeClass}">${escapeHtml(c.status)}</span>
        </td>
        <td style="text-align:center; font-family:var(--font-mono); font-weight:700;">
          ${c.findingsCount === 0 ? '0' : `<span style="color:${c.criticalCount > 0 ? 'var(--danger)' : 'var(--warning)'};">${c.findingsCount}</span>`}
        </td>
        <td style="font-size:10px; color:var(--text-secondary);">${escapeHtml(c.keyNote)}</td>
      `;
      matrixTbody.appendChild(tr);
    });
  }

  if (findingsList) {
    if (result.safetyAlerts.length === 0) {
      findingsList.innerHTML = `
        <div style="text-align:center; padding:20px; color:var(--success); font-size:11px; font-weight:600; background:var(--bg-panel-subtle); border-radius:4px; border:1px solid var(--border-color);">
          Zero navigational hazards detected. All legs conform to bathymetry, safety depth, TSS, and corridor margins.
        </div>
      `;
    } else {
      findingsList.innerHTML = '';
      result.safetyAlerts.forEach((alert, idx) => {
        const card = document.createElement('div');
        card.className = `alert-card ${String(alert.severity || 'INFO').toLowerCase()}`;
        card.style.padding = '8px 10px';
        card.innerHTML = `
          <div class="alert-header">
            <span class="alert-title" style="font-size:11px;">#${idx + 1}. ${escapeHtml(alert.title)}</span>
            <span class="alert-badge ${String(alert.severity || 'INFO').toLowerCase()}">${escapeHtml(alert.severity)}</span>
          </div>
          <div class="alert-loc">${escapeHtml(alert.leg)} · ${escapeHtml(alert.featureName || alert.checkName)}</div>
          <div class="alert-desc">${escapeHtml(alert.explanation || alert.desc)}</div>
          <div style="display:flex; justify-content:flex-end; margin-top:2px;">
            <button class="btn btn-sm fly-to-btn" style="padding:2px 8px; font-size:9px;">Show on chart</button>
          </div>
        `;

        card.querySelector('.fly-to-btn')?.addEventListener('click', (e) => {
          e.stopPropagation();
          if (alert.coord && typeof onFlyToHazard === 'function') {
            closeAssessmentModalUI();
            onFlyToHazard(alert.coord);
          }
        });

        findingsList.appendChild(card);
      });
    }
  }

  syncDebriefFormUI(debriefAcknowledgment, candidate);

  if (loadDefaultRubricBtn) {
    loadDefaultRubricBtn.textContent = isGibraltarPreset ? 'Use points rubric' : 'Use STCW rubric';
    loadDefaultRubricBtn.title = isGibraltarPreset
      ? 'Score with this scenario\'s 85-point rubric'
      : 'Score with the standard STCW Model Course 1.27 rubric (100 points)';
  }

  // MODE A: Raw spatial validation
  if (result.mode === 'raw') {
    if (rubricStatusTitle) rubricStatusTitle.textContent = 'No rubric: no score';
    if (rubricStatusSubtitle) rubricStatusSubtitle.textContent = 'Only the safety checks are shown. Use a rubric to give a score.';
    if (loadDefaultRubricBtn) loadDefaultRubricBtn.style.display = 'inline-flex';
    if (unloadRubricBtn) unloadRubricBtn.style.display = 'none';
    if (exportRubricBtn) exportRubricBtn.style.display = 'none';
    if (rubricDetailsContainer) rubricDetailsContainer.style.display = 'none';

    if (scoreSection) {
      scoreSection.innerHTML = `
        <div style="display:inline-block; padding:4px 12px; border-radius:20px; font-size:10px; font-weight:800; font-family:var(--font-mono); letter-spacing:0.04em; background-color:var(--bg-panel-subtle); border:1px solid var(--border-color); color:var(--text-muted); margin-bottom:8px;">
          RAW SPATIAL VALIDATION FINDINGS (NO INSTRUCTOR RUBRIC LOADED)
        </div>
        <div style="font-size:16px; font-weight:800; color:${result.passed ? 'var(--success)' : 'var(--danger)'};">
          ${escapeHtml(result.gradeTitle)}
        </div>
        <div style="font-size:11px; color:var(--text-secondary); max-width:580px; margin:4px auto 10px auto;">
          ${escapeHtml(result.gradeDescription)} To assign a formal grade, apply the instructor rubric or load a rubric JSON file.
        </div>
        <div style="display:flex; justify-content:center; gap:16px; font-size:11px;">
          <div>Checks passed: <strong style="color:var(--text-primary); font-family:var(--font-mono);">${passedChecks} / ${totalChecks}</strong></div>
          <div>Dangers: <strong style="color:${criticalCount > 0 ? 'var(--danger)' : 'var(--success)'}; font-family:var(--font-mono);">${criticalCount}</strong></div>
          <div>Warnings: <strong style="color:${warningCount > 0 ? 'var(--warning)' : 'var(--text-muted)'}; font-family:var(--font-mono);">${warningCount}</strong></div>
        </div>
      `;
    }
    return;
  }

  // MODE B: Rubric Evaluated (Rendered strictly from AssessmentResult)
  if (rubricStatusTitle) rubricStatusTitle.textContent = `Rubric: ${result.rubricTitle}`;
  if (rubricStatusSubtitle) rubricStatusSubtitle.textContent = result.rubricDescription || 'Score worked out from the criteria below.';
  if (loadDefaultRubricBtn) loadDefaultRubricBtn.style.display = 'none';
  if (unloadRubricBtn) unloadRubricBtn.style.display = 'inline-flex';
  if (exportRubricBtn) exportRubricBtn.style.display = 'inline-flex';
  if (rubricDetailsContainer) rubricDetailsContainer.style.display = 'block';

  if (result.mode === 'points_awarded') {
    const excludedBlock = result.excludedItemNote
      ? `<div style="font-size:10.5px; color:var(--accent); background:var(--accent-bg); border:1px solid var(--accent); border-radius:4px; padding:6px 10px; max-width:620px; margin:8px auto 0 auto; font-weight:600;">Not scored here: ${escapeHtml(result.excludedItemNote)}</div>`
      : '';

    if (scoreSection) {
      scoreSection.innerHTML = `
        <div style="display:inline-block; padding:3px 10px; border-radius:20px; font-size:10px; font-weight:800; font-family:var(--font-mono); letter-spacing:0.04em; background-color:var(--accent-bg); border:1px solid var(--accent); color:var(--accent); margin-bottom:8px;">
          RUBRIC: ${escapeHtml(result.rubricId)}
        </div>
        <div class="score-circle ${result.passed ? '' : 'fail'}" id="scoreCircle">
          <span class="score-num" id="assessmentScoreNum">${result.score}</span>
          <span class="score-max">/ ${result.maxScore}</span>
        </div>
        <div style="font-size:15px; font-weight:800; margin-top:8px; color:${result.passed ? 'var(--success)' : 'var(--danger)'};" id="assessmentGradeTitle">
          ${escapeHtml(result.gradeTitle)}
        </div>
        <div style="font-size:11px; color:var(--text-muted); font-family:var(--font-mono); margin-top:2px;">
          ${escapeHtml(result.vesselName)} · ${escapeHtml(result.scenarioTitle)}
        </div>
        <div style="font-size:11px; color:var(--text-secondary); max-width:600px; margin:6px auto 0 auto;">
          <strong>Debrief:</strong> ${escapeHtml(result.gradeDescription)}
        </div>
        ${excludedBlock}
      `;
    }

    if (rubricDetailsContainer) {
      rubricDetailsContainer.innerHTML = `
        <div style="font-size:11px; font-weight:700; color:var(--text-primary); text-transform:uppercase; letter-spacing:0.04em; margin-bottom:4px;">
          Chart-Planning Rubric Breakdown (${result.maxScore} Points Max)
        </div>
        <div style="overflow-x:auto;">
          <table class="check-matrix-table">
            <thead>
              <tr>
                <th>Criterion</th>
                <th>Trainee's route</th>
                <th>How points are given</th>
                <th style="width:90px; text-align:right;">Points</th>
              </tr>
            </thead>
            <tbody>
              ${result.criteriaResults.map((r) => `
                <tr>
                  <td style="font-weight:600;">${escapeHtml(r.name)}</td>
                  <td style="font-family:var(--font-mono); font-size:10px;">${escapeHtml(r.measured)}</td>
                  <td style="font-size:10px; color:var(--text-secondary);">${escapeHtml(r.ruleSummary || '')}</td>
                  <td style="text-align:right; font-family:var(--font-mono); font-weight:700; color:${r.awarded === r.maxPoints ? 'var(--success)' : (r.awarded >= r.maxPoints * 0.5 ? 'var(--warning)' : 'var(--danger)')};">
                    ${r.awarded} / ${r.maxPoints} pts
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }
    return;
  }

  // MODE B2: Deduction-based rubric
  if (scoreSection) {
    scoreSection.innerHTML = `
      <div style="display:inline-block; padding:3px 10px; border-radius:20px; font-size:10px; font-weight:800; font-family:var(--font-mono); letter-spacing:0.04em; background-color:var(--accent-bg); border:1px solid var(--accent); color:var(--accent); margin-bottom:8px;">
        INSTRUCTOR RUBRIC EVALUATION: ${escapeHtml(result.rubricId)}
      </div>
      <div class="score-circle ${result.passed ? '' : 'fail'}" id="scoreCircle">
        <span class="score-num" id="assessmentScoreNum">${result.score}</span>
        <span class="score-max">/ ${result.maxScore}</span>
      </div>
      <div style="font-size:15px; font-weight:800; margin-top:8px; color:${result.passed ? 'var(--success)' : 'var(--danger)'};" id="assessmentGradeTitle">
        ${escapeHtml(result.gradeTitle)}
      </div>
      <div style="font-size:11px; color:var(--text-muted); font-family:var(--font-mono); margin-top:2px;">
        ${escapeHtml(result.vesselName)} · ${escapeHtml(result.scenarioTitle)}
      </div>
      <div style="font-size:11px; color:var(--text-secondary); max-width:580px; margin:6px auto 0 auto;">
        <strong>Debrief:</strong> ${escapeHtml(result.gradeDescription)}
      </div>
    `;
  }

  if (rubricDetailsContainer) {
    rubricDetailsContainer.innerHTML = `
      <div style="font-size:11px; font-weight:700; color:var(--text-primary); text-transform:uppercase; letter-spacing:0.04em; margin-bottom:4px;">
        Rubric Criteria Deductions Breakdown
      </div>
      <div style="overflow-x:auto;">
        <table class="check-matrix-table">
          <thead>
            <tr>
              <th>Criterion</th>
              <th style="width:70px; text-align:center;">Dangers</th>
              <th style="width:70px; text-align:center;">Warnings</th>
              <th style="width:80px; text-align:right;">Points off</th>
            </tr>
          </thead>
          <tbody>
            ${result.criteriaResults.map((d) => `
              <tr>
                <td style="font-weight:600;">${escapeHtml(d.name)}${d.checkId === 'charts_required' ? `<div style="font-size:10px; font-weight:400; color:var(--text-secondary);">${escapeHtml(d.measured)}</div>` : ''}</td>
                <td style="text-align:center; font-family:var(--font-mono);">${d.checkId === 'charts_required' ? '—' : (d.critCount ?? 0)}</td>
                <td style="text-align:center; font-family:var(--font-mono);">${d.checkId === 'charts_required' ? '—' : (d.warnCount ?? 0)}</td>
                <td style="text-align:right; font-family:var(--font-mono); font-weight:700; color:${d.deduction > 0 ? 'var(--danger)' : 'var(--success)'};">
                  ${d.deduction > 0 ? `-${d.deduction} pts` : '0 pts'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }
}

export function renderPrintableReportModalUI(reportData) {
  if (typeof document === 'undefined' || !reportData) return;
  const {
    result,
    passage,
    piList = [],
    safetyCfg,
    vessel,
    scenarioId,
    candidate,
    debriefAcknowledgment,
    appraisal = null
  } = reportData;

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  setText('reportSafetyDepth', `${safetyCfg.safetyDepth.toFixed(1)} m`);
  setText('reportVesselName', vessel.name);
  setText('reportDraft', `${(vessel.draft || safetyCfg.draft || 0).toFixed(2)} m`);
  setText('reportSpeed', `${(vessel.serviceSpeed || 10.0).toFixed(1)} kts`);
  setText('reportDocRef', `DOC REF: PP-${scenarioId || 'BASE-PLAN'}`);

  const reportDateObj = result?.evaluatedAtIso ? new Date(result.evaluatedAtIso) : new Date();
  const reportDateStr = isNaN(reportDateObj.getTime())
    ? new Date().toISOString().slice(0, 10)
    : reportDateObj.toISOString().slice(0, 10);
  setText('reportDateMeta', `DATE: ${reportDateStr}`);

  const traineeMetaEl = document.getElementById('reportTraineeMeta');
  if (traineeMetaEl) {
    const tName = (candidate?.traineeName || '').trim();
    const sId = (candidate?.studentId || '').trim();
    if (tName || sId) {
      traineeMetaEl.textContent = `TRAINEE: ${tName || 'N/A'}${sId ? ` (${sId})` : ''}`;
    } else {
      traineeMetaEl.textContent = '';
    }
  }

  setText(
    'reportUkcPolicy',
    safetyCfg.ukcEnabled
      ? (safetyCfg.policy === 'fixed' ? `${safetyCfg.fixedMarginMeters.toFixed(2)}m Fixed (Mandatory)` : `${safetyCfg.requiredPercent}% (Mandatory)`)
      : 'Optional / Direct Entry'
  );
  setText('reportSquat', `${Number(safetyCfg.estimatedSquat ?? 0.60).toFixed(2)} m`);
  setText('reportCatzoc', `${Number(safetyCfg.catzocAllowance ?? 0.50).toFixed(2)} m`);

  const tbody = document.getElementById('reportTableBody');
  if (tbody && passage?.rows) {
    tbody.innerHTML = '';
    passage.rows.forEach((rowInfo, idx) => {
      const wp = rowInfo.wp;
      const distText = rowInfo.distanceNM !== null ? rowInfo.distanceNM.toFixed(2) : '—';

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="padding:5px; border:1px solid #cbd5e1; font-weight:700;">${(idx + 1).toString().padStart(2, '0')}</td>
        <td style="padding:5px; border:1px solid #cbd5e1;">${escapeHtml(wp.name)}</td>
        <td style="padding:5px; border:1px solid #cbd5e1; font-family:'JetBrains Mono',monospace; font-variant-numeric:tabular-nums;">${escapeHtml(formatMaritimeCoord(wp.lat, wp.lon))}</td>
        <td style="padding:5px; border:1px solid #cbd5e1;">${escapeHtml(rowInfo.courseText)}</td>
        <td style="padding:5px; border:1px solid #cbd5e1;">${escapeHtml(distText)}</td>
        <td style="padding:5px; border:1px solid #cbd5e1;">${escapeHtml(wp.speed)} kts</td>
        <td style="padding:5px; border:1px solid #cbd5e1;">P: ${escapeHtml(wp.xtePort)} / S: ${escapeHtml(wp.xteStbd)} NM</td>
        <td style="padding:5px; border:1px solid #cbd5e1; font-weight:700;">${escapeHtml(rowInfo.etaText)}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  // Passage appraisal: every section, "Not recorded" where the trainee left it empty
  const apSection = document.getElementById('reportAppraisalSection');
  const apBody = document.getElementById('reportAppraisalBody');
  if (apSection && apBody) {
    apSection.hidden = !appraisal;
    // "Charts required": the trainee's own list, printed only when they listed charts
    const chartRow = appraisal?.charts?.length
      ? `<tr>
            <td style="padding:5px; border:1px solid #cbd5e1; font-weight:700; width:28%; vertical-align:top; background:#f8fafc;">${escapeHtml('Charts required')}</td>
            <td style="padding:5px; border:1px solid #cbd5e1;">${escapeHtml(appraisal.charts.join(', '))}</td>
          </tr>`
      : '';
    apBody.innerHTML = appraisal
      ? chartRow + APPRAISAL_SECTIONS.map((s) => {
          const text = String(appraisal.sections?.[s.key] || '').trim();
          return `<tr>
            <td style="padding:5px; border:1px solid #cbd5e1; font-weight:700; width:28%; vertical-align:top; background:#f8fafc;">${escapeHtml(s.label)}</td>
            <td style="padding:5px; border:1px solid #cbd5e1; white-space:pre-wrap;${text ? '' : ' color:#94a3b8; font-style:italic;'}">${text ? escapeHtml(text) : 'Not recorded'}</td>
          </tr>`;
        }).join('')
      : '';
  }

  // PI lines are optional: the section only appears in the report when the trainee plotted some
  const piSection = document.getElementById('reportPiSection');
  if (piSection) piSection.hidden = piList.length === 0;
  const piTbody = document.getElementById('reportPiTableBody');
  if (piTbody) {
    piTbody.innerHTML = '';
    if (piList.length > 0) {
      piList.forEach((pi, idx) => {
        const tr = document.createElement('tr');
        const lmCoordStr = Array.isArray(pi.landmarkCoord)
          ? formatMaritimeCoord(pi.landmarkCoord[1], pi.landmarkCoord[0])
          : '—';
        const courseStr = isFinite(Number(pi.course))
          ? `${Number(pi.course).toFixed(1).padStart(5, '0')}°T`
          : '—';
        const rangeStr = `${Number(pi.crossRangeNM || 0).toFixed(2)} NM${pi.side && pi.side !== 'ON TRACK' ? ` (${pi.side})` : ''}`;

        tr.innerHTML = `
          <td style="padding:5px; border:1px solid #cbd5e1; font-weight:700;">${escapeHtml(pi.code || `PI-${(idx + 1).toString().padStart(2, '0')}`)}</td>
          <td style="padding:5px; border:1px solid #cbd5e1;">${escapeHtml(pi.legLabel || `Leg ${(pi.legIndex ?? 0) + 1}`)}</td>
          <td style="padding:5px; border:1px solid #cbd5e1;">${escapeHtml(pi.landmarkName || 'Landmark')}<br><span style="font-size:9px; color:#64748b;">${escapeHtml(lmCoordStr)}</span></td>
          <td style="padding:5px; border:1px solid #cbd5e1;">${escapeHtml(courseStr)}</td>
          <td style="padding:5px; border:1px solid #cbd5e1; font-weight:700; color:#0369a1;">${escapeHtml(rangeStr)}</td>
        `;
        piTbody.appendChild(tr);
      });
    }
  }

  const summaryBox = document.getElementById('reportSafetySummary');
  if (summaryBox && result) {
    let matrixHtml = `
      <div style="margin-bottom:8px; font-weight:700; color:#0f172a; text-transform:uppercase;">
        9-Point Hydrographic Spatial Validation Summary:
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:10px; margin-bottom:10px;">
        <thead>
          <tr style="background:#f1f5f9;">
            <th style="padding:4px; border:1px solid #cbd5e1; text-align:left;">Check</th>
            <th style="padding:4px; border:1px solid #cbd5e1; text-align:center;">Status</th>
            <th style="padding:4px; border:1px solid #cbd5e1; text-align:left;">Remarks</th>
          </tr>
        </thead>
        <tbody>
    `;

    // The trainee's printout leaves out the rubric's findings (answer key and points), like the score
    const traineeCopy = reportData.includeScore === false;
    const shownAlerts = (result.safetyAlerts || []).filter((a) => !(traineeCopy && isRubricFinding(a)));

    result.checksSummary.matrix.forEach((row) => {
      let c = row;
      if (traineeCopy) {
        const own = shownAlerts.filter((a) => a.checkNumber === row.number);
        const crit = own.filter((a) => a.severity === 'CRITICAL').length;
        const warn = own.filter((a) => a.severity === 'WARNING').length;
        c = { ...row, findingsCount: own.length, status: crit > 0 ? 'FAILED' : (warn > 0 ? 'WARNING' : 'PASSED') };
      }
      const statusColor = c.status === 'PASSED' ? '#16a34a' : (c.status === 'FAILED' ? '#dc2626' : '#d97706');
      const remark = c.findingsCount === 0 ? 'No problems found' : `${c.findingsCount} finding(s) logged`;
      matrixHtml += `
        <tr>
          <td style="padding:4px; border:1px solid #cbd5e1; font-weight:600;">${c.number}. ${escapeHtml(c.name)}</td>
          <td style="padding:4px; border:1px solid #cbd5e1; text-align:center; color:${statusColor}; font-weight:700;">${escapeHtml(c.status)}</td>
          <td style="padding:4px; border:1px solid #cbd5e1;">${escapeHtml(remark)}</td>
        </tr>
      `;
    });

    matrixHtml += '</tbody></table>';

    const criticals = shownAlerts.filter((a) => a.severity === 'CRITICAL');
    const warnings = shownAlerts.filter((a) => a.severity === 'WARNING');

    // Plain document styling: the coloured PASSED/FAILED column already flags the result.
    const noteHead = (text) => `<div style="color:#0f172a; font-weight:700; margin-top:6px; text-transform:uppercase;">${text}</div>`;
    const noteLine = (a) => `<div style="font-size:10px; color:#334155;">• <strong>${escapeHtml(a.title)}</strong> (${escapeHtml(a.leg)}): ${escapeHtml(a.explanation || a.desc)}</div>`;

    if (criticals.length > 0) {
      matrixHtml += noteHead('Dangers:') + criticals.map(noteLine).join('');
    } else if (warnings.length > 0) {
      matrixHtml += noteHead('Warnings:') + warnings.map(noteLine).join('');
    } else {
      matrixHtml += noteHead('All checks passed:') + `
        <div style="font-size:10px; color:#334155;">The route keeps clear of land, shallow water, rocks and wrecks, follows the traffic lanes and stays within the exercise limits.</div>
      `;
    }

    if (result.mode !== 'raw' && reportData.includeScore !== false) {
      const scoreDisplay = result.mode === 'points_awarded'
        ? `${result.score} / ${result.maxScore} pts`
        : `${result.score} / ${result.maxScore}`;
      const excludedHtml = result.excludedItemNote
        ? `<div style="font-size:10px; color:#334155; margin-top:2px;"><em>Scope Note: ${escapeHtml(result.excludedItemNote)}</em></div>`
        : '';
      matrixHtml += `
        <div style="margin-top:10px; padding:6px; background:#f8fafc; border:1px solid #94a3b8; border-radius:4px;">
          <strong>RUBRIC SCORE:</strong> ${escapeHtml(result.rubricTitle)} (${escapeHtml(scoreDisplay)})
          <div>Grade: <strong>${escapeHtml(result.gradeTitle)}</strong> · Planning time: <strong>${escapeHtml(formatElapsedDuration(result.elapsedSecs))}</strong></div>
          ${excludedHtml}
        </div>
      `;
    }

    summaryBox.innerHTML = matrixHtml;
  }

  const debriefBlock = document.getElementById('reportDebriefBlock');
  if (debriefBlock) {
    if (debriefAcknowledgment && reportData.includeScore !== false) {
      debriefBlock.style.display = 'block';
      debriefBlock.innerHTML = `
        <h3 style="font-size:12px; font-weight:700; text-transform:uppercase; margin-bottom:6px; color:#0f172a;">Debrief sign-off</h3>
        <div><strong>Status:</strong> ${debriefAcknowledgment.acknowledged ? 'Signed off by trainee and instructor' : 'Saved, not signed off'} · <strong>Timestamp:</strong> ${escapeHtml(debriefAcknowledgment.timestamp)}</div>
        <div><strong>Trainee:</strong> ${escapeHtml(debriefAcknowledgment.traineeName || 'Not specified')} · <strong>Assessor:</strong> ${escapeHtml(debriefAcknowledgment.assessorName || 'Not specified')}</div>
        ${debriefAcknowledgment.notes ? `<div style="margin-top:4px;"><strong>Debriefing Remarks:</strong> ${escapeHtml(debriefAcknowledgment.notes)}</div>` : ''}
      `;
    } else {
      debriefBlock.style.display = 'none';
      debriefBlock.innerHTML = '';
    }
  }

  document.getElementById('reportModal')?.classList.add('active');
}

export function closePrintableReportModalUI() {
  if (typeof document === 'undefined') return;
  document.getElementById('reportModal')?.classList.remove('active');
}

export function downloadTextFileUI(content, mimeType, filename) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function wireAssessmentUIEvents({
  onConfirmSubmit,
  onExportCsv,
  onOpenReport,
  onOpenSubmitConfirm,
  onViewResults,
  onPrintFromAssessment,
  onLoadDefaultRubric,
  onSaveDebrief,
  onUnloadRubric,
  onExportRubric,
  onImportRubricText,
  onImportRubricError
} = {}) {
  if (typeof document === 'undefined') return;

  const submitConfirmModal = document.getElementById('submitConfirmModal');
  const submitCloseBtn = document.getElementById('submitConfirmCloseBtn');
  const submitCancelBtn = document.getElementById('submitConfirmCancelBtn');
  const submitExecBtn = document.getElementById('submitConfirmExecuteBtn');
  if (submitCloseBtn && submitConfirmModal) submitCloseBtn.addEventListener('click', closeSubmitConfirmModalUI);
  if (submitCancelBtn && submitConfirmModal) submitCancelBtn.addEventListener('click', closeSubmitConfirmModalUI);
  if (submitExecBtn) {
    submitExecBtn.addEventListener('click', () => {
      if (typeof onConfirmSubmit === 'function') onConfirmSubmit();
    });
  }

  const exportReportBtn = document.getElementById('exportReportBtn');
  const submitAssessmentBtn = document.getElementById('submitAssessmentBtn');
  const viewResultsBtn = document.getElementById('viewResultsBtn');

  for (const id of ['exportCsvBtn', 'assessmentExportCsvBtn']) {
    document.getElementById(id)?.addEventListener('click', () => {
      if (typeof onExportCsv === 'function') onExportCsv();
    });
  }
  if (exportReportBtn) {
    exportReportBtn.addEventListener('click', () => {
      if (typeof onOpenReport === 'function') onOpenReport();
    });
  }
  if (submitAssessmentBtn) {
    submitAssessmentBtn.addEventListener('click', () => {
      if (typeof onOpenSubmitConfirm === 'function') onOpenSubmitConfirm();
    });
  }
  if (viewResultsBtn) {
    viewResultsBtn.addEventListener('click', () => {
      if (typeof onViewResults === 'function') onViewResults();
    });
  }

  const assessmentModal = document.getElementById('assessmentModal');
  const assessmentCloseBtn = document.getElementById('assessmentCloseBtn');
  const assessmentReturnBtn = document.getElementById('assessmentReturnBtn');
  const assessmentPrintBtn = document.getElementById('assessmentPrintBtn');
  const loadDefaultRubricBtn = document.getElementById('loadDefaultRubricBtn');
  const debriefSaveBtn = document.getElementById('debriefSaveBtn');
  const unloadRubricBtn = document.getElementById('unloadRubricBtn');
  const exportRubricBtn = document.getElementById('exportRubricBtn');
  const rubricFileInput = document.getElementById('rubricFileInput');
  const importRubricBtn = document.getElementById('importRubricBtn');

  if (assessmentCloseBtn && assessmentModal) assessmentCloseBtn.addEventListener('click', closeAssessmentModalUI);
  assessmentModal?.querySelectorAll('.results-tab').forEach((t) => t.addEventListener('click', () => showResultsPane(t.dataset.pane)));
  if (assessmentReturnBtn && assessmentModal) assessmentReturnBtn.addEventListener('click', closeAssessmentModalUI);
  if (assessmentPrintBtn && assessmentModal) {
    assessmentPrintBtn.addEventListener('click', () => {
      closeAssessmentModalUI();
      if (typeof onPrintFromAssessment === 'function') onPrintFromAssessment();
    });
  }

  if (loadDefaultRubricBtn) {
    loadDefaultRubricBtn.addEventListener('click', () => {
      if (typeof onLoadDefaultRubric === 'function') onLoadDefaultRubric();
    });
  }

  if (debriefSaveBtn) {
    debriefSaveBtn.addEventListener('click', () => {
      if (typeof onSaveDebrief === 'function') onSaveDebrief();
    });
  }
  if (unloadRubricBtn) {
    unloadRubricBtn.addEventListener('click', () => {
      if (typeof onUnloadRubric === 'function') onUnloadRubric();
    });
  }
  if (exportRubricBtn) {
    exportRubricBtn.addEventListener('click', () => {
      if (typeof onExportRubric === 'function') onExportRubric();
    });
  }

  if (importRubricBtn && rubricFileInput) {
    importRubricBtn.addEventListener('click', () => rubricFileInput.click());
    rubricFileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          if (typeof onImportRubricText === 'function') {
            onImportRubricText(event.target.result);
          }
        } catch (err) {
          if (typeof onImportRubricError === 'function') {
            onImportRubricError(err);
          }
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });
  }

  const reportModal = document.getElementById('reportModal');
  const reportCloseBtn = document.getElementById('reportCloseBtn');
  const reportCloseBottomBtn = document.getElementById('reportCloseBottomBtn');
  const reportPrintTriggerBtn = document.getElementById('reportPrintTriggerBtn');
  if (reportCloseBtn && reportModal) reportCloseBtn.addEventListener('click', closePrintableReportModalUI);
  if (reportCloseBottomBtn && reportModal) reportCloseBottomBtn.addEventListener('click', closePrintableReportModalUI);
  if (reportPrintTriggerBtn) {
    reportPrintTriggerBtn.addEventListener('click', async () => {
      if (typeof window === 'undefined') return;
      // Desktop app: render the report to a PDF and open it in a preview window (page through,
      // print, save). In a browser, its own print preview does the same job.
      const desktop = window.mistDesktop;
      if (desktop && typeof desktop.printReport === 'function') {
        const title = document.getElementById('reportDocRef')?.textContent?.replace(/^DOC REF:\s*/i, '') || '';
        reportPrintTriggerBtn.disabled = true;
        try {
          const res = await desktop.printReport({ title });
          if (!res?.ok) throw new Error(res?.error || 'The PDF preview could not be created');
        } catch (err) {
          console.error('[MIST] PDF preview failed, falling back to print', err);
          window.print();
        } finally {
          reportPrintTriggerBtn.disabled = false;
        }
        return;
      }
      if (typeof window.print === 'function') window.print();
    });
  }
}
