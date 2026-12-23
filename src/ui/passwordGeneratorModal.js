/**
 * Reusable Strong Password Generator Panel
 * Can be rendered inside the Add/Edit Entry form or inside its own standalone modal.
 */

import { generateStrongPassword, evaluatePasswordStrength } from '../services/passwordGenerator.js';
import { copyToClipboard } from '../services/security.js';
import { icons } from './icons.js';

export function mountPasswordGenerator(container, { onApply = null, onCopied = null } = {}) {
  const opts = {
    length: 20,
    uppercase: true,
    lowercase: true,
    numbers: true,
    symbols: true,
    excludeAmbiguous: false,
  };

  let currentPassword = generateStrongPassword(opts);

  function render() {
    const strength = evaluatePasswordStrength(currentPassword);

    container.innerHTML = `
      <div class="card-stack">
        <div class="gen-preview" data-gen-preview></div>

        <div class="strength-meter">
          <div class="strength-bars">
            ${[1, 2, 3, 4]
              .map(
                (lvl) =>
                  `<div class="strength-bar" style="background:${
                    strength.score >= lvl ? strength.color : 'rgba(148,163,184,0.18)'
                  }"></div>`
              )
              .join('')}
          </div>
          <div class="strength-meta">
            <span style="color:${strength.color}; font-weight:600;">${strength.label}</span>
            <span>${strength.entropyBits} bits entropy</span>
          </div>
        </div>

        <div class="gen-slider-row">
          <label for="gen-length-slider" class="text-muted">Length</label>
          <input id="gen-length-slider" type="range" min="8" max="64" value="${opts.length}" />
          <span class="mono" style="min-width:28px; text-align:right; font-weight:700;">${opts.length}</span>
        </div>

        <div class="gen-toggles">
          ${renderToggleChip('uppercase', 'A–Z Uppercase', opts.uppercase)}
          ${renderToggleChip('lowercase', 'a–z Lowercase', opts.lowercase)}
          ${renderToggleChip('numbers', '0–9 Numbers', opts.numbers)}
          ${renderToggleChip('symbols', '!@# Symbols', opts.symbols)}
        </div>

        <button type="button" class="toggle-chip ${opts.excludeAmbiguous ? 'active' : ''}" data-gen-opt="excludeAmbiguous">
          <span>Exclude ambiguous (0, O, 1, l, I)</span>
          <span>${opts.excludeAmbiguous ? 'ON' : 'OFF'}</span>
        </button>

        <div class="row-gap">
          <button type="button" class="btn btn-secondary btn-sm" style="flex:1;" data-gen-refresh>
            ${icons.refresh(15)} Regenerate
          </button>
          <button type="button" class="btn btn-secondary btn-sm" style="flex:1;" data-gen-copy>
            ${icons.copy(15)} Copy
          </button>
          ${
            onApply
              ? `<button type="button" class="btn btn-primary btn-sm" style="flex:1;" data-gen-apply>Use Password</button>`
              : ''
          }
        </div>
      </div>
    `;

    // Always set password via textContent to prevent HTML escaping issues with <, >, &
    container.querySelector('[data-gen-preview]').textContent = currentPassword;

    const slider = container.querySelector('#gen-length-slider');
    slider.addEventListener('input', (e) => {
      opts.length = Number(e.target.value);
      currentPassword = generateStrongPassword(opts);
      render();
    });

    container.querySelectorAll('[data-gen-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-gen-opt');
        opts[key] = !opts[key];
        // Ensure at least one core charset remains active
        if (!opts.uppercase && !opts.lowercase && !opts.numbers && !opts.symbols) {
          opts.lowercase = true;
        }
        currentPassword = generateStrongPassword(opts);
        render();
      });
    });

    container.querySelector('[data-gen-refresh]').addEventListener('click', () => {
      currentPassword = generateStrongPassword(opts);
      render();
    });

    container.querySelector('[data-gen-copy]').addEventListener('click', async () => {
      await copyToClipboard(currentPassword, { sensitive: true });
      onCopied?.('Generated password copied (hidden)');
    });

    const applyBtn = container.querySelector('[data-gen-apply]');
    if (applyBtn) {
      applyBtn.addEventListener('click', () => {
        onApply(currentPassword);
      });
    }
  }

  render();
}

function renderToggleChip(key, label, active) {
  return `
    <button type="button" class="toggle-chip ${active ? 'active' : ''}" data-gen-opt="${key}">
      <span>${label}</span>
      <span>${active ? 'ON' : 'OFF'}</span>
    </button>
  `;
}
