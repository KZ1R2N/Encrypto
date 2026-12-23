/**
 * Reusable Numeric PIN Pad Component (4-to-6 digits)
 *
 * Supports two modes:
 * - Fixed length (e.g. unlocking or verifying an existing 4, 5, or 6 digit PIN): auto-submits once exact length is reached.
 * - Variable 4-to-6 digits (e.g. creating a new App PIN): shows 4 required dots + 2 optional dashed dots and an OK button once >= 4 digits are entered.
 */

import { icons } from './icons.js';

export function mountPinPad(container, options = {}) {
  const {
    minLength = 4,
    maxLength = 6,
    exactLength = null,
    showBiometricButton = false,
    biometricLabel = 'Fingerprint',
    helperText = '',
    onSubmit,
    onBiometric,
  } = options;

  let value = '';
  let locked = false;

  const wrapper = document.createElement('div');
  wrapper.className = 'pin-container';

  const dotsEl = document.createElement('div');
  dotsEl.className = 'pin-dots';

  const helperEl = document.createElement('p');
  helperEl.className = 'pin-helper';
  helperEl.textContent =
    helperText ||
    (exactLength
      ? `Enter your ${exactLength}-digit App PIN`
      : `Enter ${minLength} to ${maxLength} digits, then tap OK`);

  const grid = document.createElement('div');
  grid.className = 'pin-grid';

  function renderDots() {
    dotsEl.innerHTML = '';
    const totalDots = exactLength || maxLength;
    for (let i = 0; i < totalDots; i += 1) {
      const dot = document.createElement('span');
      const isFilled = i < value.length;
      const isOptional = !exactLength && i >= minLength;
      dot.className = `pin-dot${isFilled ? ' filled' : ''}${isOptional && !isFilled ? ' optional' : ''}`;
      dotsEl.appendChild(dot);
    }
  }

  function updateControls() {
    renderDots();
    const okBtn = grid.querySelector('[data-pin-action="ok"]');
    if (okBtn) {
      okBtn.disabled = locked || value.length < minLength;
    }
  }

  async function submitValue() {
    if (locked || value.length < minLength) return;
    locked = true;
    updateControls();
    try {
      await onSubmit?.(value);
    } finally {
      locked = false;
      updateControls();
    }
  }

  function handleDigit(digit) {
    if (locked) return;
    const limit = exactLength || maxLength;
    if (value.length >= limit) return;
    value += digit;
    updateControls();
    if (exactLength && value.length === exactLength) {
      setTimeout(() => submitValue(), 90);
    }
  }

  function handleBackspace() {
    if (locked || value.length === 0) return;
    value = value.slice(0, -1);
    updateControls();
  }

  function makeKey(labelHtml, className, onClick, attrs = {}) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pin-key ${className || ''}`.trim();
    btn.innerHTML = labelHtml;
    Object.entries(attrs).forEach(([k, v]) => btn.setAttribute(k, v));
    btn.addEventListener('click', onClick);
    return btn;
  }

  // Rows 1-3: digits 1-9
  for (let d = 1; d <= 9; d += 1) {
    grid.appendChild(makeKey(String(d), '', () => handleDigit(String(d)), { 'aria-label': `Digit ${d}` }));
  }

  // Bottom-left key: Biometric button (when enabled) or OK (in variable-length creation mode) or empty spacer
  if (showBiometricButton) {
    grid.appendChild(
      makeKey(
        icons.fingerprint(26),
        'accent-key',
        () => {
          if (!locked) onBiometric?.();
        },
        { 'aria-label': `Use ${biometricLabel}`, title: `Use ${biometricLabel}` }
      )
    );
  } else if (!exactLength) {
    grid.appendChild(
      makeKey('OK', 'confirm-key', () => submitValue(), {
        'data-pin-action': 'ok',
        'aria-label': 'Confirm PIN',
      })
    );
  } else {
    const spacer = document.createElement('div');
    grid.appendChild(spacer);
  }

  // Bottom-center key: 0
  grid.appendChild(makeKey('0', '', () => handleDigit('0'), { 'aria-label': 'Digit 0' }));

  // Bottom-right key: Backspace
  grid.appendChild(
    makeKey(icons.backspace(22), 'muted', () => handleBackspace(), { 'aria-label': 'Delete digit' })
  );

  // If both biometric AND variable-length ever occur together, add a dedicated submit button below
  wrapper.appendChild(dotsEl);
  wrapper.appendChild(helperEl);
  wrapper.appendChild(grid);

  if (showBiometricButton && !exactLength) {
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'btn btn-primary btn-full';
    okBtn.setAttribute('data-pin-action', 'ok');
    okBtn.textContent = 'Continue';
    okBtn.addEventListener('click', () => submitValue());
    wrapper.appendChild(okBtn);
  }

  // Keyboard support for desktop/hardware keyboards
  function onKeyDown(e) {
    if (!document.body.contains(wrapper)) {
      window.removeEventListener('keydown', onKeyDown);
      return;
    }
    if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (/^\d$/.test(e.key)) {
      e.preventDefault();
      handleDigit(e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      handleBackspace();
    } else if (e.key === 'Enter' && !exactLength && value.length >= minLength) {
      e.preventDefault();
      submitValue();
    }
  }
  window.addEventListener('keydown', onKeyDown);

  container.innerHTML = '';
  container.appendChild(wrapper);
  updateControls();

  return {
    reset(shake = false) {
      value = '';
      updateControls();
      if (shake) {
        dotsEl.classList.remove('shake');
        void dotsEl.offsetWidth;
        dotsEl.classList.add('shake');
      }
    },
    destroy() {
      window.removeEventListener('keydown', onKeyDown);
    },
  };
}
