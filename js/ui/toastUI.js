/**
 * js/ui/toastUI.js
 * Presentation controller for non-blocking toast notifications inside #toast-container.
 */

import { escapeHtml } from '../state.js';

export function showToast(message, type = 'info', duration = 3000) {
  if (typeof document === 'undefined') return;
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast-msg ${type}`;
  toast.innerHTML = `<span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-10px)';
    setTimeout(() => toast.remove(), 320);
  }, duration);
}
