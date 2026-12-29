import './styles/main.css';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';

import {
  resolvePendingRedirectSignIn,
  subscribeAuthState,
  signInWithGoogle,
  signOutUser,
} from './services/auth.js';
import {
  fetchVaultMeta,
  initializeVault,
  unlockVaultWithMasterPassword,
  subscribeVaultItems,
  saveVaultItem,
  deleteVaultItem,
} from './services/vault.js';
import {
  getSecurityConfig,
  setupAppLock,
  verifyAppPin,
  unlockMasterPasswordWithPin,
  unlockMasterPasswordWithBiometric,
  verifyBiometricForPasswordGate,
  changeAppPin,
  setBiometricEnabled,
  clearLocalSecurityData,
  copyToClipboard,
} from './services/security.js';
import {
  evaluatePasswordStrength,
  generateStrongPassword,
} from './services/passwordGenerator.js';
import {
  syncAssistantIndex,
  clearAssistantIndex,
  getAssistantStatus,
  openAutofillSettings,
  requestAddQuickTile,
  requestAssistantNotificationPermission,
  openNotificationSettings,
  completeAutofill,
  cancelAutofill,
  consumePendingAssistantAction,
  listenAssistantActions,
  minimizeToPreviousApp,
  getAppIconTheme,
  setAppIconTheme,
} from './services/assistant.js';
import { icons } from './ui/icons.js';
import { mountPinPad } from './ui/pinPad.js';
import { mountPasswordGenerator } from './ui/passwordGeneratorModal.js';

const INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000; // 2 minutes
const PASSWORD_REVEAL_SECONDS = 15; // 15-second auto-re-mask

const appRoot = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');
const toastRoot = document.getElementById('toast-root');

const state = {
  screen: 'loading', // 'loading' | 'login' | 'master' | 'lock-setup' | 'lock' | 'vault' | 'settings'
  loadingMessage: 'Initializing Encrypto…',
  user: null,
  vaultMeta: null,
  securityConfig: null,
  assistantStatus: null,
  iconTheme: 'dark',
  cryptoKey: null,
  masterPassword: null, // Held strictly in RAM while unlocked; wiped immediately on lock/sign-out
  items: [],
  itemsLoaded: false,
  searchQuery: '',
  syncStatus: 'Connecting…',
  unsubscribeItems: null,
  revealedPasswords: new Map(), // itemId -> { remaining: number, intervalId: number }
  inactivityTimer: null,
  nativeOverlayDepth: 0,
  nativeOverlayGraceUntil: 0,
  activePinPad: null,
  activeModalCleanup: null,
  lockMode: 'biometric', // 'biometric' | 'pin'
  lockAutoPrompted: false,
  pendingAssistantAction: null,
  justUnlockedViaAuth: false,
  autofillPickContext: null,
  quickReturnMode: false,
};

/* ==========================================================================
   Utilities & Security Lifecycle
   ========================================================================== */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'default', duration = 2600) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, duration);
}

/**
 * Wraps native system dialogs (BiometricPrompt, Google Sign-In) so brief Activity pauses
 * caused by system overlays do not trigger background auto-lock.
 */
async function withNativeOverlay(fn) {
  state.nativeOverlayDepth += 1;
  try {
    return await fn();
  } finally {
    state.nativeOverlayDepth = Math.max(0, state.nativeOverlayDepth - 1);
    state.nativeOverlayGraceUntil = Date.now() + 650;
  }
}

function isNativeOverlayActive() {
  return state.nativeOverlayDepth > 0 || Date.now() < state.nativeOverlayGraceUntil;
}

function clearAllRevealedPasswords() {
  for (const [, entry] of state.revealedPasswords) {
    clearInterval(entry.intervalId);
  }
  state.revealedPasswords.clear();
}

function clearInactivityTimer() {
  if (state.inactivityTimer) {
    clearTimeout(state.inactivityTimer);
    state.inactivityTimer = null;
  }
}

function resetInactivityTimer() {
  clearInactivityTimer();
  if (!state.cryptoKey || !state.user) return;
  if (state.screen !== 'vault' && state.screen !== 'settings') return;

  state.inactivityTimer = setTimeout(() => {
    lockVault('Vault locked after 2 minutes of inactivity');
  }, INACTIVITY_TIMEOUT_MS);
}

function closeModal() {
  if (state.activeModalCleanup) {
    state.activeModalCleanup();
    state.activeModalCleanup = null;
  }
  modalRoot.innerHTML = '';
}

function cleanupScreenResources() {
  if (state.activePinPad) {
    state.activePinPad.destroy();
    state.activePinPad = null;
  }
}

function detachVaultSubscription() {
  if (state.unsubscribeItems) {
    state.unsubscribeItems();
    state.unsubscribeItems = null;
  }
}

/**
 * Immediately wipes the AES CryptoKey, Master Password, decrypted entries, and timers from memory,
 * and sends the user back to the PIN / Biometric Lock Screen.
 */
function lockVault(reason = '') {
  if (!state.user) return;
  const wasUnlocked = Boolean(state.cryptoKey);

  closeModal();
  clearAllRevealedPasswords();
  clearInactivityTimer();
  detachVaultSubscription();

  state.cryptoKey = null;
  state.masterPassword = null;
  state.items = [];
  state.itemsLoaded = false;
  state.searchQuery = '';
  state.justUnlockedViaAuth = false;

  if (state.securityConfig?.hasPin) {
    state.screen = 'lock';
    state.lockMode = state.securityConfig.biometricEnabled ? 'biometric' : 'pin';
    state.lockAutoPrompted = false;
  } else {
    state.screen = 'master';
  }

  render();
  if (wasUnlocked && reason) {
    showToast(reason);
  }
}

function enterUnlockedVault(cryptoKey, masterPassword, { fromFreshAuth = false } = {}) {
  state.cryptoKey = cryptoKey;
  state.masterPassword = masterPassword;
  state.itemsLoaded = false;
  state.justUnlockedViaAuth = fromFreshAuth;
  state.syncStatus = 'Syncing…';
  state.screen = 'vault';

  detachVaultSubscription();
  state.unsubscribeItems = subscribeVaultItems(
    state.user.uid,
    cryptoKey,
    (items) => {
      state.items = items;
      state.itemsLoaded = true;
      state.syncStatus = 'Encrypted & synced';
      // Sync ONLY non-secret metadata (id, title, username, url, domain) to native Android assistant
      syncAssistantIndex(items);
      if (state.screen === 'vault') {
        renderVaultListOnly();
      }
      if (state.pendingAssistantAction) {
        processPendingAssistantAction();
      }
    },
    (err) => {
      console.error('Firestore vault sync error:', err);
      state.syncStatus = 'Sync error';
      showToast(err?.message || 'Unable to sync vault with Firestore.', 'error', 4000);
      if (state.screen === 'vault') {
        const sub = document.querySelector('[data-sync-label]');
        if (sub) sub.textContent = state.syncStatus;
      }
    }
  );

  resetInactivityTimer();
  render();
}

function queueAssistantAction(action) {
  if (!action?.action) return;
  state.pendingAssistantAction = action;

  if (state.cryptoKey && state.itemsLoaded) {
    processPendingAssistantAction();
  } else if (state.screen === 'lock') {
    // Re-render lock screen so the action context banner is displayed
    renderLockScreen();
  }
}

async function processPendingAssistantAction() {
  const act = state.pendingAssistantAction;
  if (!act || !state.cryptoKey || !state.itemsLoaded) return;
  state.pendingAssistantAction = null;

  const freshlyAuthenticated = state.justUnlockedViaAuth;
  state.justUnlockedViaAuth = false;

  // 1. Official Android AutofillService selection (reads app name & website domain natively)
  if (act.action === 'autofill_select') {
    const targetItem = act.itemId ? state.items.find((x) => x.id === act.itemId) : null;
    if (targetItem) {
      if (freshlyAuthenticated) {
        await completeAutofill({
          title: targetItem.title,
          username: targetItem.username,
          password: targetItem.password,
        });
      } else {
        openPerPasswordGate({ action: 'autofill', item: targetItem });
      }
      return;
    }

    // "Search Encrypto Vault" tapped from Autofill dropdown
    state.autofillPickContext = {
      title: act.title || formatUrlHost(act.url) || 'this app',
      url: act.url || '',
    };
    state.searchQuery = act.url ? formatUrlHost(act.url).replace(/^www\./i, '') : act.title || '';
    state.screen = 'vault';
    render();
    return;
  }

  // 2. Quick Settings Tile tapped from notification panel
  if (act.action === 'quick_tile') {
    state.quickReturnMode = true;
    state.autofillPickContext = null;
    state.screen = 'vault';
    render();
    return;
  }

  // 3. Share -> Encrypto from Chrome or any browser/app (exact page title + link!)
  if (act.action === 'quick_share') {
    const host = (act.domain || formatUrlHost(act.url) || '').toLowerCase();
    const matched = host
      ? state.items.find((x) => {
          const itemHost = formatUrlHost(x.url).toLowerCase();
          return (
            (itemHost && (itemHost === host || host.endsWith('.' + itemHost) || itemHost.endsWith('.' + host))) ||
            x.title.toLowerCase().includes(host.split('.')[0])
          );
        })
      : null;

    if (matched) {
      state.quickReturnMode = true;
      state.searchQuery = host || matched.title;
      state.screen = 'vault';
      render();
      showToast(`Matched "${matched.title}" — tap Copy Pass to copy & return`, 'success', 3200);
    } else {
      openEntryModal(null, {
        title: act.title || host || '',
        url: act.url || '',
        username: '',
        password: '',
      });
    }
    return;
  }

  // 4. Quick copy from notification
  if (act.action === 'quick_copy') {
    const targetItem = state.items.find((x) => x.id === act.itemId);
    if (!targetItem) {
      showToast('Saved entry not found in vault.', 'error');
      return;
    }

    if (freshlyAuthenticated) {
      await copyToClipboard(targetItem.password, { sensitive: true });
      showToast(`Password for "${targetItem.title}" copied (hidden)`, 'success');
      if (act.returnAfter) {
        setTimeout(() => minimizeToPreviousApp(), 450);
      }
    } else {
      openPerPasswordGate({
        action: 'copy',
        item: targetItem,
        returnAfterCopy: Boolean(act.returnAfter),
      });
    }
    return;
  }

  // 5. Auto-save / update from Android AutofillService.onSaveRequest (includes real captured password!)
  if (act.action === 'quick_save') {
    let existing = act.itemId ? state.items.find((x) => x.id === act.itemId) : null;
    if (!existing && act.url) {
      const targetHost = formatUrlHost(act.url).toLowerCase();
      existing = state.items.find(
        (x) =>
          formatUrlHost(x.url).toLowerCase() === targetHost &&
          (!act.username || x.username.toLowerCase() === act.username.toLowerCase())
      );
    }
    openEntryModal(existing || null, {
      title: act.title || existing?.title || '',
      url: act.url || existing?.url || '',
      username: act.username || existing?.username || '',
      password: act.password || existing?.password || '',
    });
    return;
  }

  // 6. Generate & Save strong password
  if (act.action === 'quick_generate_save') {
    const generatedPassword = generateStrongPassword({
      length: 20,
      uppercase: true,
      lowercase: true,
      numbers: true,
      symbols: true,
    });
    const payload = {
      title: (act.title || formatUrlHost(act.url) || 'New Login').trim(),
      username: (act.username || '').trim(),
      password: generatedPassword,
      url: (act.url || '').trim(),
      notes: '',
    };
    try {
      await saveVaultItem(state.user.uid, state.cryptoKey, payload, act.itemId || null);
      await copyToClipboard(generatedPassword, { sensitive: true });
      showToast(`Generated, saved & copied password for "${payload.title}"`, 'success', 3200);
      if (act.returnAfter) {
        setTimeout(() => minimizeToPreviousApp(), 550);
      }
    } catch (err) {
      showToast(err?.message || 'Failed to save generated password.', 'error');
    }
  }
}

function getBrandIconSrc() {
  return state.iconTheme === 'light' ? './icon-light.png' : './icon-dark.png';
}

/* ==========================================================================
   Main Renderer
   ========================================================================== */

function render() {
  cleanupScreenResources();
  switch (state.screen) {
    case 'loading':
      renderLoadingScreen();
      break;
    case 'login':
      renderLoginScreen();
      break;
    case 'master':
      renderMasterPasswordScreen();
      break;
    case 'lock-setup':
      renderLockSetupScreen();
      break;
    case 'lock':
      renderLockScreen();
      break;
    case 'vault':
      renderVaultScreen();
      break;
    case 'settings':
      renderSettingsScreen();
      break;
    default:
      renderLoadingScreen();
  }
}

/* ==========================================================================
   1. Loading Screen
   ========================================================================== */

function renderLoadingScreen() {
  appRoot.innerHTML = `
    <main class="screen screen-centered">
      <div class="brand-hero">
        <div class="brand-logo"><img src="${getBrandIconSrc()}" alt="Encrypto" /></div>
        <h1 class="brand-title">Encrypto</h1>
        <div class="row-gap" style="margin-top:8px;">
          <div class="spinner"></div>
          <span class="text-muted">${escapeHtml(state.loadingMessage)}</span>
        </div>
      </div>
    </main>
  `;
}

/* ==========================================================================
   2. Google Sign-In Screen
   ========================================================================== */

function renderLoginScreen() {
  appRoot.innerHTML = `
    <main class="screen screen-centered">
      <div class="brand-hero">
        <div class="brand-logo"><img src="${getBrandIconSrc()}" alt="Encrypto" /></div>
        <h1 class="brand-title">Encrypto</h1>
        <p class="brand-subtitle">
          Zero-knowledge password vault with client-side AES-256-GCM encryption and biometric protection.
        </p>
        <div class="feature-pills">
          <span class="pill success">AES-256-GCM</span>
          <span class="pill accent">PBKDF2 600k</span>
          <span class="pill">Biometric + PIN</span>
        </div>
      </div>

      <section class="card card-stack">
        <div id="login-error" class="error-banner" style="display:none;"></div>

        <button id="btn-google-signin" type="button" class="btn btn-google btn-full">
          ${icons.google(20)}
          <span>Continue with Google</span>
        </button>

        <p class="text-muted text-center" style="margin:0; font-size:12.5px;">
          Google Sign-In syncs your encrypted vault only. Your Master Password never leaves this device.
        </p>
      </section>
    </main>
  `;

  const errorEl = document.getElementById('login-error');
  const signInBtn = document.getElementById('btn-google-signin');

  signInBtn.addEventListener('click', async () => {
    errorEl.style.display = 'none';
    signInBtn.disabled = true;
    signInBtn.innerHTML = `<div class="spinner"></div><span>Signing in…</span>`;

    try {
      await withNativeOverlay(() => signInWithGoogle());
    } catch (err) {
      errorEl.textContent = err?.message || 'Google Sign-In failed. Please try again.';
      errorEl.style.display = 'block';
      signInBtn.disabled = false;
      signInBtn.innerHTML = `${icons.google(20)}<span>Continue with Google</span>`;
    }
  });
}

/* ==========================================================================
   3. Master Password Setup / Unlock Screen
   ========================================================================== */

function renderMasterPasswordScreen() {
  const isNewVault = !state.vaultMeta?.isInitialized;
  const email = state.user?.email || 'Signed-in account';

  appRoot.innerHTML = `
    <main class="screen screen-centered">
      <div class="brand-hero">
        <div class="brand-logo sm">${icons.key(26)}</div>
        <h1 class="brand-title" style="font-size:24px;">
          ${isNewVault ? 'Create Master Password' : 'Unlock Your Vault'}
        </h1>
        <p class="brand-subtitle">
          ${
            isNewVault
              ? 'This password derives your 256-bit AES encryption key locally via PBKDF2 (600,000 iterations).'
              : 'Enter your Master Password to decrypt your cloud vault on this device.'
          }
        </p>
        <span class="pill">${escapeHtml(email)}</span>
      </div>

      <form id="master-form" class="card card-stack" autocomplete="off">
        ${
          isNewVault
            ? `<div class="warning-banner">
                <strong>Zero-Knowledge Notice:</strong> Encrypto never transmits or stores your Master Password in plaintext. If you forget it, your encrypted vault cannot be recovered.
              </div>`
            : ''
        }

        <div id="master-error" class="error-banner" style="display:none;"></div>

        <div class="field">
          <label for="master-password">Master Password</label>
          <div class="input-wrap">
            <input
              id="master-password"
              class="input"
              type="password"
              placeholder="${isNewVault ? 'At least 10 strong characters' : 'Enter your Master Password'}"
              required
              autocomplete="${isNewVault ? 'new-password' : 'current-password'}"
            />
            <button type="button" class="input-action" data-toggle-vis="master-password" aria-label="Toggle visibility">
              ${icons.eye(17)}
            </button>
          </div>
        </div>

        ${
          isNewVault
            ? `
          <div id="master-strength" class="strength-meter"></div>

          <div class="field">
            <label for="master-password-confirm">Confirm Master Password</label>
            <div class="input-wrap">
              <input
                id="master-password-confirm"
                class="input"
                type="password"
                placeholder="Re-enter your Master Password"
                required
                autocomplete="new-password"
              />
              <button type="button" class="input-action" data-toggle-vis="master-password-confirm" aria-label="Toggle visibility">
                ${icons.eye(17)}
              </button>
            </div>
          </div>
        `
            : ''
        }

        <button id="master-submit" type="submit" class="btn btn-primary btn-full">
          ${isNewVault ? 'Encrypt & Initialize Vault' : 'Derive Key & Unlock'}
        </button>

        <div class="row-between">
          ${
            !isNewVault && state.securityConfig?.hasPin
              ? `<button id="btn-back-to-pin" type="button" class="btn btn-ghost btn-sm">Back to PIN / Biometric</button>`
              : '<span></span>'
          }
          <button id="btn-master-signout" type="button" class="btn btn-ghost btn-sm">Sign Out</button>
        </div>
      </form>
    </main>
  `;

  wirePasswordVisibilityToggles(appRoot);

  const pwInput = document.getElementById('master-password');
  const strengthEl = document.getElementById('master-strength');
  if (isNewVault && strengthEl) {
    const updateStrength = () => {
      const s = evaluatePasswordStrength(pwInput.value);
      strengthEl.innerHTML = `
        <div class="strength-bars">
          ${[1, 2, 3, 4]
            .map(
              (lvl) =>
                `<div class="strength-bar" style="background:${
                  s.score >= lvl ? s.color : 'rgba(148,163,184,0.18)'
                }"></div>`
            )
            .join('')}
        </div>
        <div class="strength-meta">
          <span style="color:${s.color}; font-weight:600;">${s.label}</span>
          <span>${s.entropyBits} bits</span>
        </div>
      `;
    };
    pwInput.addEventListener('input', updateStrength);
    updateStrength();
  }

  document.getElementById('btn-back-to-pin')?.addEventListener('click', () => {
    state.screen = 'lock';
    state.lockMode = state.securityConfig.biometricEnabled ? 'biometric' : 'pin';
    state.lockAutoPrompted = false;
    render();
  });

  document.getElementById('btn-master-signout').addEventListener('click', handleSignOut);

  const form = document.getElementById('master-form');
  const errorEl = document.getElementById('master-error');
  const submitBtn = document.getElementById('master-submit');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.style.display = 'none';
    const masterPw = pwInput.value;

    if (isNewVault) {
      const confirmPw = document.getElementById('master-password-confirm').value;
      if (masterPw.length < 8) {
        errorEl.textContent = 'Master Password must be at least 8 characters long.';
        errorEl.style.display = 'block';
        return;
      }
      if (masterPw !== confirmPw) {
        errorEl.textContent = 'Master Passwords do not match.';
        errorEl.style.display = 'block';
        return;
      }
    } else if (!masterPw) {
      errorEl.textContent = 'Please enter your Master Password.';
      errorEl.style.display = 'block';
      return;
    }

    submitBtn.disabled = true;
    submitBtn.innerHTML = `<div class="spinner"></div><span>Deriving 256-bit key (PBKDF2 600k)…</span>`;

    // Yield one frame so the spinner paints before PBKDF2 runs
    await new Promise((r) => setTimeout(r, 40));

    try {
      let cryptoKey;
      if (isNewVault) {
        const res = await initializeVault(state.user.uid, masterPw);
        cryptoKey = res.cryptoKey;
        state.vaultMeta = await fetchVaultMeta(state.user.uid);
        showToast('Zero-knowledge vault created', 'success');
      } else {
        const res = await unlockVaultWithMasterPassword(state.user.uid, masterPw, state.vaultMeta);
        cryptoKey = res.cryptoKey;
      }

      state.cryptoKey = cryptoKey;
      state.masterPassword = masterPw;
      state.securityConfig = await getSecurityConfig(state.user.uid);

      if (!state.securityConfig.hasPin) {
        state.screen = 'lock-setup';
        render();
      } else {
        enterUnlockedVault(cryptoKey, masterPw);
      }
    } catch (err) {
      errorEl.textContent = err?.message || 'Failed to unlock vault.';
      errorEl.style.display = 'block';
      submitBtn.disabled = false;
      submitBtn.textContent = isNewVault ? 'Encrypt & Initialize Vault' : 'Derive Key & Unlock';
    }
  });
}

/* ==========================================================================
   4. First-Unlock App Lock Setup (4-6 digit PIN + Optional Fingerprint)
   ========================================================================== */

function renderLockSetupScreen() {
  let step = 'create'; // 'create' | 'confirm' | 'biometric'
  let draftPin = '';

  function renderStep(errorMessage = '') {
    cleanupScreenResources();
    const bioAvailable = Boolean(state.securityConfig?.biometricAvailable);
    const bioLabel = state.securityConfig?.biometricLabel || 'Fingerprint';

    if (step === 'biometric') {
      appRoot.innerHTML = `
        <main class="screen screen-centered">
          <div class="brand-hero">
            <div class="brand-logo sm">${icons.fingerprint(30)}</div>
            <h1 class="brand-title" style="font-size:23px;">Enable ${escapeHtml(bioLabel)} Unlock?</h1>
            <p class="brand-subtitle">
              Unlock Encrypto and verify sensitive passwords effortlessly using Android BiometricPrompt.
              Your Master Password is encrypted in Android Keystore.
            </p>
          </div>

          <section class="card card-stack">
            <div id="bio-setup-error" class="error-banner" style="${errorMessage ? '' : 'display:none;'}">
              ${escapeHtml(errorMessage)}
            </div>

            <button id="btn-enable-bio" type="button" class="btn btn-primary btn-full">
              ${icons.fingerprint(20)}
              <span>Enable ${escapeHtml(bioLabel)} Unlock</span>
            </button>

            <button id="btn-skip-bio" type="button" class="btn btn-secondary btn-full">
              Use App PIN Only
            </button>
          </section>
        </main>
      `;

      const finalize = async (enableBio) => {
        const enableBtn = document.getElementById('btn-enable-bio');
        const skipBtn = document.getElementById('btn-skip-bio');
        enableBtn.disabled = true;
        skipBtn.disabled = true;
        try {
          await withNativeOverlay(() =>
            setupAppLock(state.user.uid, {
              pin: draftPin,
              masterPassword: state.masterPassword,
              enableBiometric: enableBio,
            })
          );
          state.securityConfig = await getSecurityConfig(state.user.uid);
          showToast(
            enableBio ? 'App PIN & Fingerprint Unlock enabled' : 'App PIN saved securely',
            'success'
          );
          enterUnlockedVault(state.cryptoKey, state.masterPassword);
        } catch (err) {
          renderStep(err?.message || 'Biometric setup was cancelled or failed. You can retry or use PIN only.');
        }
      };

      document.getElementById('btn-enable-bio').addEventListener('click', () => finalize(true));
      document.getElementById('btn-skip-bio').addEventListener('click', () => finalize(false));
      return;
    }

    appRoot.innerHTML = `
      <main class="screen screen-centered">
        <div class="brand-hero">
          <div class="brand-logo sm">${icons.lock(26)}</div>
          <h1 class="brand-title" style="font-size:23px;">
            ${step === 'create' ? 'Create App PIN' : 'Confirm App PIN'}
          </h1>
          <p class="brand-subtitle">
            ${
              step === 'create'
                ? 'Set a 4-to-6 digit PIN to lock Encrypto and guard every password reveal.'
                : `Re-enter your ${draftPin.length}-digit App PIN to confirm.`
            }
          </p>
        </div>

        <section class="card card-stack">
          ${errorMessage ? `<div class="error-banner">${escapeHtml(errorMessage)}</div>` : ''}
          <div id="setup-pin-mount"></div>
          ${
            step === 'confirm'
              ? `<button id="btn-pin-back" type="button" class="btn btn-ghost btn-sm btn-full">Start Over</button>`
              : ''
          }
        </section>
      </main>
    `;

    document.getElementById('btn-pin-back')?.addEventListener('click', () => {
      draftPin = '';
      step = 'create';
      renderStep();
    });

    state.activePinPad = mountPinPad(document.getElementById('setup-pin-mount'), {
      minLength: 4,
      maxLength: 6,
      exactLength: step === 'confirm' ? draftPin.length : null,
      helperText:
        step === 'create'
          ? 'Enter 4 to 6 digits, then tap OK'
          : `Confirm your ${draftPin.length}-digit PIN`,
      onSubmit: async (pin) => {
        if (step === 'create') {
          draftPin = pin;
          step = 'confirm';
          renderStep();
          return;
        }

        if (pin !== draftPin) {
          state.activePinPad?.reset(true);
          renderStep('PINs did not match. Please try again.');
          return;
        }

        if (bioAvailable) {
          step = 'biometric';
          renderStep();
          return;
        }

        // No biometric hardware available (e.g., web preview) — save PIN immediately
        try {
          await setupAppLock(state.user.uid, {
            pin: draftPin,
            masterPassword: state.masterPassword,
            enableBiometric: false,
          });
          state.securityConfig = await getSecurityConfig(state.user.uid);
          showToast('App PIN configured securely', 'success');
          enterUnlockedVault(state.cryptoKey, state.masterPassword);
        } catch (err) {
          renderStep(err?.message || 'Unable to save App PIN.');
        }
      },
    });
  }

  renderStep();
}

/* ==========================================================================
   5. PIN & Biometric Lock Screen (App Open / Resume / 2-Min Timeout)
   ========================================================================== */

function renderLockScreen(errorMessage = '') {
  cleanupScreenResources();
  const cfg = state.securityConfig || { hasPin: true, pinLength: 4, biometricEnabled: false, biometricLabel: 'Fingerprint' };
  const bioEnabled = Boolean(cfg.biometricEnabled);
  const bioLabel = cfg.biometricLabel || 'Fingerprint';

  if (state.lockMode === 'biometric' && !bioEnabled) {
    state.lockMode = 'pin';
  }

  const pending = state.pendingAssistantAction;
  const pendingBannerText = pending
    ? pending.action === 'autofill_select'
      ? `Unlock to autofill ${pending.title || 'your login'}`
      : pending.action === 'quick_tile'
        ? 'Unlock to copy or save a password'
        : pending.action === 'quick_share'
          ? `Unlock to open or save ${pending.title || pending.domain || 'shared site'}`
          : pending.action === 'quick_copy'
            ? `Unlock to copy password for ${pending.title || 'your account'} (hidden)`
            : pending.action === 'quick_generate_save'
              ? `Unlock to generate & save a strong password for ${pending.title || 'this login'}`
              : `Unlock to save captured password for ${pending.title || 'this login'}`
    : '';

  appRoot.innerHTML = `
    <main class="screen screen-centered">
      <div class="brand-hero">
        <div class="brand-logo sm"><img src="${getBrandIconSrc()}" alt="Encrypto" /></div>
        <h1 class="brand-title" style="font-size:24px;">Encrypto Locked</h1>
        <p class="brand-subtitle">${escapeHtml(state.user?.email || '')}</p>
      </div>

      <section class="card card-stack">
        ${pendingBannerText ? `<div class="info-banner">${escapeHtml(pendingBannerText)}</div>` : ''}

        <div id="lock-error" class="error-banner" style="${errorMessage ? '' : 'display:none;'}">
          ${escapeHtml(errorMessage)}
        </div>

        <div id="lock-status" class="row-gap" style="display:none; justify-content:center; padding:8px 0;">
          <div class="spinner"></div>
          <span class="text-muted">Decrypting vault…</span>
        </div>

        ${
          state.lockMode === 'biometric'
            ? `
          <div class="card-stack text-center" id="biometric-lock-view">
            <button id="btn-trigger-bio" type="button" class="bio-ring-btn" aria-label="Unlock with ${escapeHtml(bioLabel)}">
              ${icons.fingerprint(44)}
            </button>
            <p class="text-muted" style="margin:0;">
              Tap to unlock with <strong>${escapeHtml(bioLabel)}</strong>
            </p>
            <button id="btn-use-pin-fallback" type="button" class="btn btn-secondary btn-full">
              ${icons.lock(17)}
              <span>Use PIN</span>
            </button>
          </div>
        `
            : `
          <div id="lock-pin-mount"></div>
        `
        }

        <div class="row-between" style="padding-top:4px;">
          <button id="btn-unlock-with-master" type="button" class="btn btn-ghost btn-sm">
            Use Master Password
          </button>
          <button id="btn-lock-signout" type="button" class="btn btn-ghost btn-sm">
            Sign Out
          </button>
        </div>
      </section>
    </main>
  `;

  const errorEl = document.getElementById('lock-error');
  const statusEl = document.getElementById('lock-status');

  const showLockError = (msg) => {
    errorEl.textContent = msg;
    errorEl.style.display = 'block';
  };

  async function completeUnlockWithMaster(masterPw) {
    statusEl.style.display = 'flex';
    errorEl.style.display = 'none';
    await new Promise((r) => setTimeout(r, 35));
    try {
      const { cryptoKey } = await unlockVaultWithMasterPassword(
        state.user.uid,
        masterPw,
        state.vaultMeta
      );
      enterUnlockedVault(cryptoKey, masterPw, { fromFreshAuth: true });
    } catch (err) {
      statusEl.style.display = 'none';
      showLockError(err?.message || 'Unable to decrypt vault.');
    }
  }

  async function runBiometricUnlock() {
    errorEl.style.display = 'none';
    try {
      const masterPw = await withNativeOverlay(() =>
        unlockMasterPasswordWithBiometric(state.user.uid, {
          title: 'Unlock Encrypto',
          subtitle: 'Verify your identity to unlock your vault',
          negativeButtonText: 'Use PIN',
        })
      );
      await completeUnlockWithMaster(masterPw);
    } catch (err) {
      // Switch cleanly to PIN pad if user chose "Use PIN" or cancelled
      const msg = String(err?.message || '');
      if (msg && !/cancel|negative|fallback/i.test(msg)) {
        showLockError(`${bioLabel} unlock unsuccessful. You can retry or use your App PIN.`);
      }
    }
  }

  document.getElementById('btn-unlock-with-master').addEventListener('click', () => {
    state.screen = 'master';
    render();
  });

  document.getElementById('btn-lock-signout').addEventListener('click', handleSignOut);

  if (state.lockMode === 'biometric') {
    document.getElementById('btn-trigger-bio').addEventListener('click', runBiometricUnlock);
    document.getElementById('btn-use-pin-fallback').addEventListener('click', () => {
      state.lockMode = 'pin';
      renderLockScreen();
    });

    if (!state.lockAutoPrompted) {
      state.lockAutoPrompted = true;
      setTimeout(() => {
        if (state.screen === 'lock' && state.lockMode === 'biometric') {
          runBiometricUnlock();
        }
      }, 220);
    }
  } else {
    state.activePinPad = mountPinPad(document.getElementById('lock-pin-mount'), {
      exactLength: cfg.pinLength || 4,
      showBiometricButton: bioEnabled,
      biometricLabel: bioLabel,
      onBiometric: () => {
        state.lockMode = 'biometric';
        state.lockAutoPrompted = false;
        renderLockScreen();
      },
      onSubmit: async (pin) => {
        errorEl.style.display = 'none';
        try {
          const masterPw = await unlockMasterPasswordWithPin(state.user.uid, pin);
          await completeUnlockWithMaster(masterPw);
        } catch (err) {
          state.activePinPad?.reset(true);
          showLockError(err?.message || 'Incorrect App PIN.');
        }
      },
    });
  }
}

/* ==========================================================================
   6. Vault Screen (Search, Cards, Masked Passwords, 15s Reveal, FAB)
   ========================================================================== */

function renderVaultScreen() {
  appRoot.innerHTML = `
    <main class="screen">
      <header class="topbar">
        <div class="topbar-title-group">
          <div class="topbar-badge"><img src="${getBrandIconSrc()}" alt="Encrypto" /></div>
          <div style="min-width:0;">
            <h1>Encrypto</h1>
            <div class="topbar-sub">
              <span class="status-dot"></span>
              <span data-sync-label>${escapeHtml(state.syncStatus)}</span>
              <span>•</span>
              <span data-vault-count>${state.items.length} saved</span>
            </div>
          </div>
        </div>
        <div class="topbar-actions">
          <button id="btn-open-generator" type="button" class="btn-icon" title="Password Generator" aria-label="Password Generator">
            ${icons.sparkles(18)}
          </button>
          <button id="btn-lock-now" type="button" class="btn-icon" title="Lock Vault" aria-label="Lock Vault">
            ${icons.lock(18)}
          </button>
          <button id="btn-open-settings" type="button" class="btn-icon" title="Settings" aria-label="Settings">
            ${icons.settings(19)}
          </button>
        </div>
      </header>

      ${
        state.autofillPickContext
          ? `<div class="info-banner row-between" style="margin-bottom:12px;">
              <span>Select a password to autofill into <strong>${escapeHtml(state.autofillPickContext.title)}</strong></span>
              <button id="btn-cancel-autofill" type="button" class="btn btn-ghost btn-sm" style="height:28px; padding:0 8px;">Cancel</button>
            </div>`
          : state.quickReturnMode
            ? `<div class="info-banner row-between" style="margin-bottom:12px;">
                <span>Quick Tile active — tap <strong>Copy Pass</strong> to copy hidden & return.</span>
                <button id="btn-dismiss-quick-mode" type="button" class="btn btn-ghost btn-sm" style="height:28px; padding:0 8px;">Done</button>
              </div>`
            : ''
      }

      <div class="search-box">
        <span class="search-icon">${icons.search(17)}</span>
        <input
          id="vault-search"
          class="input"
          type="search"
          placeholder="Search titles, usernames, URLs, notes…"
          value="${escapeHtml(state.searchQuery)}"
          autocomplete="off"
        />
        <button id="btn-clear-search" type="button" class="search-clear" style="display:${
          state.searchQuery ? 'grid' : 'none'
        };" aria-label="Clear search">
          ${icons.close(16)}
        </button>
      </div>

      <section id="vault-list" class="vault-list"></section>

      <button id="btn-add-entry" type="button" class="fab" aria-label="Add password">
        ${icons.plus(26)}
      </button>
    </main>
  `;

  document.getElementById('btn-cancel-autofill')?.addEventListener('click', async () => {
    state.autofillPickContext = null;
    await cancelAutofill();
    render();
  });

  document.getElementById('btn-dismiss-quick-mode')?.addEventListener('click', () => {
    state.quickReturnMode = false;
    render();
  });

  const searchInput = document.getElementById('vault-search');
  const clearSearchBtn = document.getElementById('btn-clear-search');

  searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    clearSearchBtn.style.display = state.searchQuery ? 'grid' : 'none';
    renderVaultListOnly();
  });

  clearSearchBtn.addEventListener('click', () => {
    state.searchQuery = '';
    searchInput.value = '';
    clearSearchBtn.style.display = 'none';
    renderVaultListOnly();
    searchInput.focus();
  });

  document.getElementById('btn-open-generator').addEventListener('click', openStandaloneGeneratorModal);
  document.getElementById('btn-lock-now').addEventListener('click', () => lockVault('Vault locked'));
  document.getElementById('btn-open-settings').addEventListener('click', () => {
    state.screen = 'settings';
    render();
  });
  document.getElementById('btn-add-entry').addEventListener('click', () => openEntryModal(null));

  renderVaultListOnly();
}

function getFilteredItems() {
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) return state.items;
  return state.items.filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      item.username.toLowerCase().includes(q) ||
      item.url.toLowerCase().includes(q) ||
      item.notes.toLowerCase().includes(q)
  );
}

function renderVaultListOnly() {
  const listEl = document.getElementById('vault-list');
  if (!listEl) return;

  const syncLabel = document.querySelector('[data-sync-label]');
  if (syncLabel) syncLabel.textContent = state.syncStatus;

  const countEl = document.querySelector('[data-vault-count]');
  if (countEl) countEl.textContent = `${state.items.length} saved`;

  const filtered = getFilteredItems();

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">${state.searchQuery ? icons.search(26) : icons.shieldLock(28)}</div>
        <div style="font-weight:700; color:var(--text-primary); font-size:16px;">
          ${state.searchQuery ? 'No matching passwords' : 'Your encrypted vault is empty'}
        </div>
        <div style="font-size:13.5px; max-width:290px;">
          ${
            state.searchQuery
              ? 'Try a different keyword or clear your search filter.'
              : 'Tap the + button below to store your first AES-256-GCM encrypted password.'
          }
        </div>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered
    .map((item) => {
      const revealInfo = state.revealedPasswords.get(item.id);
      const isRevealed = Boolean(revealInfo);
      const initial = (item.title || item.username || '?').trim().charAt(0) || '?';
      const displayHost = formatUrlHost(item.url);

      return `
        <article class="vault-card" data-entry-id="${escapeHtml(item.id)}">
          <div class="vault-card-head">
            <div class="entry-avatar">${escapeHtml(initial)}</div>
            <div class="entry-meta">
              <h2 class="entry-title">${escapeHtml(item.title || 'Untitled Entry')}</h2>
              ${
                item.username
                  ? `<div class="entry-username">${escapeHtml(item.username)}</div>`
                  : '<div class="entry-username" style="color:var(--text-muted);">No username</div>'
              }
              ${displayHost ? `<div class="entry-url">${escapeHtml(displayHost)}</div>` : ''}
            </div>
            <div class="row-gap">
              <button type="button" class="btn-icon sm" data-action="edit" title="Edit" aria-label="Edit ${escapeHtml(item.title)}">
                ${icons.edit(15)}
              </button>
              <button type="button" class="btn-icon sm" data-action="delete" title="Delete" aria-label="Delete ${escapeHtml(item.title)}">
                ${icons.trash(15)}
              </button>
            </div>
          </div>

          <div class="entry-password-row">
            <span class="entry-password-value ${isRevealed ? '' : 'masked'}" data-pw-display>
              ${isRevealed ? escapeHtml(item.password) : '••••••••••••'}
            </span>
            ${
              isRevealed
                ? `<span class="countdown-badge" data-pw-countdown>${revealInfo.remaining}s</span>`
                : ''
            }
          </div>

          ${item.notes ? `<div class="entry-notes">${escapeHtml(item.notes)}</div>` : ''}

          <div class="entry-actions">
            <div class="entry-actions-left">
              ${
                state.autofillPickContext
                  ? `<button type="button" class="chip-btn protected" data-action="autofill-entry">
                      ${icons.key(14)} Fill Now
                    </button>`
                  : item.username
                    ? `<button type="button" class="chip-btn" data-action="copy-username">
                        ${icons.copy(14)} Copy User
                      </button>`
                    : ''
              }
            </div>
            <div class="entry-actions-right">
              <button type="button" class="chip-btn protected" data-action="toggle-password">
                ${isRevealed ? `${icons.eyeOff(14)} Hide` : `${icons.eye(14)} Show`}
              </button>
              <button type="button" class="chip-btn protected" data-action="copy-password">
                ${icons.copy(14)} Copy Pass
              </button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  // Bind card actions
  listEl.querySelectorAll('.vault-card').forEach((card) => {
    const id = card.getAttribute('data-entry-id');
    const item = state.items.find((x) => x.id === id);
    if (!item) return;

    card.querySelector('[data-action="autofill-entry"]')?.addEventListener('click', () => {
      openPerPasswordGate({ action: 'autofill', item });
    });

    card.querySelector('[data-action="copy-username"]')?.addEventListener('click', async () => {
      await copyToClipboard(item.username);
      showToast('Username copied', 'success');
    });

    card.querySelector('[data-action="toggle-password"]')?.addEventListener('click', () => {
      if (state.revealedPasswords.has(item.id)) {
        hideRevealedPassword(item.id);
      } else {
        openPerPasswordGate({ action: 'reveal', item });
      }
    });

    card.querySelector('[data-action="copy-password"]')?.addEventListener('click', () => {
      openPerPasswordGate({
        action: 'copy',
        item,
        returnAfterCopy: Boolean(state.quickReturnMode),
      });
    });

    card.querySelector('[data-action="edit"]')?.addEventListener('click', () => {
      openEntryModal(item);
    });

    card.querySelector('[data-action="delete"]')?.addEventListener('click', () => {
      openDeleteConfirmModal(item);
    });
  });
}

function formatUrlHost(url) {
  if (!url) return '';
  try {
    const withProto = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    return new URL(withProto).hostname;
  } catch {
    return url;
  }
}

function revealPasswordTemporarily(itemId) {
  hideRevealedPassword(itemId, false);
  let remaining = PASSWORD_REVEAL_SECONDS;

  const intervalId = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      hideRevealedPassword(itemId, true);
      return;
    }
    const entry = state.revealedPasswords.get(itemId);
    if (entry) {
      entry.remaining = remaining;
      const badge = document.querySelector(
        `.vault-card[data-entry-id="${CSS.escape(itemId)}"] [data-pw-countdown]`
      );
      if (badge) {
        badge.textContent = `${remaining}s`;
      }
    }
  }, 1000);

  state.revealedPasswords.set(itemId, { remaining, intervalId });
  renderVaultListOnly();
}

function hideRevealedPassword(itemId, rerender = true) {
  const existing = state.revealedPasswords.get(itemId);
  if (existing) {
    clearInterval(existing.intervalId);
    state.revealedPasswords.delete(itemId);
    if (rerender && state.screen === 'vault') {
      renderVaultListOnly();
    }
  }
}

/* ==========================================================================
   7. Per-Password Verification Gate Modal (Biometric or App PIN)
   ========================================================================== */

function openPerPasswordGate({ action, item, returnAfterCopy = false }) {
  closeModal();

  const cfg = state.securityConfig || { pinLength: 4, biometricEnabled: false, biometricLabel: 'Fingerprint' };
  const bioEnabled = Boolean(cfg.biometricEnabled);
  const bioLabel = cfg.biometricLabel || 'Fingerprint';
  const actionLabel =
    action === 'autofill'
      ? 'Autofill Password'
      : action === 'copy'
        ? 'Copy Password'
        : 'Reveal Password';

  let gateMode = bioEnabled ? 'biometric' : 'pin';
  let gatePinPad = null;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  modalRoot.appendChild(backdrop);

  const cleanup = () => {
    if (gatePinPad) {
      gatePinPad.destroy();
      gatePinPad = null;
    }
  };
  state.activeModalCleanup = cleanup;

  async function onVerified() {
    closeModal();
    if (action === 'autofill') {
      state.autofillPickContext = null;
      await completeAutofill({
        title: item.title,
        username: item.username,
        password: item.password,
      });
    } else if (action === 'copy') {
      await copyToClipboard(item.password, { sensitive: true });
      showToast(`Password for "${item.title}" copied (hidden)`, 'success');
      if (returnAfterCopy) {
        state.quickReturnMode = false;
        setTimeout(() => minimizeToPreviousApp(), 450);
      }
    } else {
      revealPasswordTemporarily(item.id);
      showToast(`Password revealed for ${PASSWORD_REVEAL_SECONDS}s`);
    }
  }

  function renderGate(errorMessage = '') {
    cleanup();

    backdrop.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="gate-title">
        <div class="modal-header">
          <div>
            <h2 id="gate-title" class="modal-title">${escapeHtml(actionLabel)}</h2>
            <div class="text-muted" style="font-size:12.5px;">
              Fresh verification required for <strong>${escapeHtml(item.title)}</strong>
            </div>
          </div>
          <button type="button" class="btn-icon sm" data-gate-close aria-label="Close">
            ${icons.close(18)}
          </button>
        </div>

        <div id="gate-error" class="error-banner" style="${errorMessage ? '' : 'display:none;'}">
          ${escapeHtml(errorMessage)}
        </div>

        ${
          gateMode === 'biometric'
            ? `
          <div class="card-stack text-center">
            <button id="gate-bio-btn" type="button" class="bio-ring-btn" aria-label="Verify with ${escapeHtml(bioLabel)}">
              ${icons.fingerprint(42)}
            </button>
            <p class="text-muted" style="margin:0;">
              Verify your <strong>${escapeHtml(bioLabel)}</strong> to ${action === 'copy' ? 'copy' : 'reveal'} this password
            </p>
            <button id="gate-use-pin" type="button" class="btn btn-secondary btn-full">
              ${icons.lock(16)}
              <span>Use PIN</span>
            </button>
          </div>
        `
            : `
          <div id="gate-pin-mount"></div>
        `
        }
      </div>
    `;

    backdrop.querySelector('[data-gate-close]').addEventListener('click', closeModal);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    const triggerBio = async () => {
      try {
        await withNativeOverlay(() =>
          verifyBiometricForPasswordGate({
            title: actionLabel,
            subtitle: `Authenticate to ${action === 'copy' ? 'copy' : 'view'} password for ${item.title}`,
            negativeButtonText: 'Use PIN',
          })
        );
        await onVerified();
      } catch (err) {
        const msg = String(err?.message || '');
        if (/negative|fallback|use pin/i.test(msg)) {
          gateMode = 'pin';
          renderGate();
        } else if (msg && !/cancel/i.test(msg)) {
          renderGate(`${bioLabel} verification failed. Try again or tap Use PIN.`);
        }
      }
    };

    if (gateMode === 'biometric') {
      document.getElementById('gate-bio-btn').addEventListener('click', triggerBio);
      document.getElementById('gate-use-pin').addEventListener('click', () => {
        gateMode = 'pin';
        renderGate();
      });
    } else {
      gatePinPad = mountPinPad(document.getElementById('gate-pin-mount'), {
        exactLength: cfg.pinLength || 4,
        showBiometricButton: bioEnabled,
        biometricLabel: bioLabel,
        helperText: `Enter your ${cfg.pinLength || 4}-digit App PIN to ${action === 'copy' ? 'copy' : 'reveal'} password`,
        onBiometric: () => {
          gateMode = 'biometric';
          renderGate();
          setTimeout(triggerBio, 120);
        },
        onSubmit: async (pin) => {
          const ok = await verifyAppPin(state.user.uid, pin);
          if (!ok) {
            gatePinPad?.reset(true);
            const errBox = document.getElementById('gate-error');
            if (errBox) {
              errBox.textContent = 'Incorrect App PIN.';
              errBox.style.display = 'block';
            }
            return;
          }
          await onVerified();
        },
      });
    }

    return triggerBio;
  }

  const triggerInitialBio = renderGate();
  if (gateMode === 'biometric') {
    setTimeout(() => {
      if (modalRoot.contains(backdrop) && gateMode === 'biometric') {
        triggerInitialBio();
      }
    }, 180);
  }
}

/* ==========================================================================
   8. Add / Edit Entry Modal + Embedded Password Generator
   ========================================================================== */

function openEntryModal(existingItem = null, prefill = null) {
  closeModal();
  const isEdit = Boolean(existingItem);
  let showGenerator = false;

  const initialTitle = prefill?.title ?? existingItem?.title ?? '';
  const initialUsername = prefill?.username ?? existingItem?.username ?? '';
  const initialPassword = prefill?.password ?? existingItem?.password ?? '';
  const initialUrl = prefill?.url ?? existingItem?.url ?? '';

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="entry-modal-title">
      <div class="modal-header">
        <h2 id="entry-modal-title" class="modal-title">${
          isEdit ? 'Update Entry' : prefill ? 'Save Detected Login' : 'New Password Entry'
        }</h2>
        <button type="button" class="btn-icon sm" data-modal-close aria-label="Close">
          ${icons.close(18)}
        </button>
      </div>

      <form id="entry-form" class="card-stack" autocomplete="off">
        ${
          prefill
            ? `<div class="info-banner">Pre-filled from Notification Assistant. Enter, paste, or generate the password to encrypt & save.</div>`
            : ''
        }
        <div id="entry-error" class="error-banner" style="display:none;"></div>

        <div class="field">
          <label for="entry-title">Title *</label>
          <input id="entry-title" class="input" type="text" required placeholder="e.g., GitHub, Gmail, Bank" value="${escapeHtml(initialTitle)}" />
        </div>

        <div class="field">
          <label for="entry-username">Username / Email</label>
          <input id="entry-username" class="input" type="text" placeholder="name@example.com" value="${escapeHtml(initialUsername)}" />
        </div>

        <div class="field">
          <div class="row-between">
            <label for="entry-password">Password *</label>
            <button id="btn-toggle-gen" type="button" class="btn btn-ghost btn-sm" style="height:28px; padding:0 8px; color:var(--accent-hover);">
              ${icons.sparkles(14)} Generate
            </button>
          </div>
          <div class="input-wrap">
            <input id="entry-password" class="input mono" type="password" required placeholder="Enter or generate a strong password" value="${escapeHtml(initialPassword)}" />
            <button type="button" class="input-action" data-toggle-vis="entry-password" aria-label="Toggle visibility">
              ${icons.eye(17)}
            </button>
          </div>
        </div>

        <div id="entry-gen-panel" style="display:none; padding:12px; border-radius:12px; background:var(--bg-elevated); border:1px solid var(--border-subtle);"></div>

        <div class="field">
          <label for="entry-url">Website URL</label>
          <input id="entry-url" class="input" type="text" placeholder="https://example.com" value="${escapeHtml(initialUrl)}" />
        </div>

        <div class="field">
          <label for="entry-notes">Notes (encrypted)</label>
          <textarea id="entry-notes" class="textarea" placeholder="Recovery hints, PINs, or extra details…">${escapeHtml(existingItem?.notes || '')}</textarea>
        </div>

        <div class="row-gap" style="padding-top:4px;">
          <button type="button" class="btn btn-secondary" style="flex:1;" data-modal-close>Cancel</button>
          <button id="entry-save-btn" type="submit" class="btn btn-primary" style="flex:2;">
            ${isEdit ? 'Save Encrypted Changes' : 'Encrypt & Save'}
          </button>
        </div>
      </form>
    </div>
  `;

  modalRoot.appendChild(backdrop);
  wirePasswordVisibilityToggles(backdrop);

  backdrop.querySelectorAll('[data-modal-close]').forEach((btn) =>
    btn.addEventListener('click', closeModal)
  );
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });

  const genPanel = document.getElementById('entry-gen-panel');
  const pwInput = document.getElementById('entry-password');

  document.getElementById('btn-toggle-gen').addEventListener('click', () => {
    showGenerator = !showGenerator;
    genPanel.style.display = showGenerator ? 'block' : 'none';
    if (showGenerator && !genPanel.hasChildNodes()) {
      mountPasswordGenerator(genPanel, {
        onApply: (generated) => {
          pwInput.value = generated;
          pwInput.type = 'text';
          showGenerator = false;
          genPanel.style.display = 'none';
          showToast('Generated password applied', 'success');
        },
        onCopied: (msg) => showToast(msg, 'success'),
      });
    }
  });

  const form = document.getElementById('entry-form');
  const errorEl = document.getElementById('entry-error');
  const saveBtn = document.getElementById('entry-save-btn');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.style.display = 'none';

    const payload = {
      title: document.getElementById('entry-title').value.trim(),
      username: document.getElementById('entry-username').value.trim(),
      password: pwInput.value,
      url: document.getElementById('entry-url').value.trim(),
      notes: document.getElementById('entry-notes').value.trim(),
    };

    if (!payload.title || !payload.password) {
      errorEl.textContent = 'Title and Password are required.';
      errorEl.style.display = 'block';
      return;
    }

    saveBtn.disabled = true;
    saveBtn.innerHTML = `<div class="spinner"></div><span>Encrypting…</span>`;

    try {
      await saveVaultItem(state.user.uid, state.cryptoKey, payload, existingItem?.id || null);
      closeModal();
      showToast(isEdit ? 'Entry updated & encrypted' : 'Entry saved & encrypted', 'success');
    } catch (err) {
      errorEl.textContent = err?.message || 'Failed to save entry to Firestore.';
      errorEl.style.display = 'block';
      saveBtn.disabled = false;
      saveBtn.textContent = isEdit ? 'Save Encrypted Changes' : 'Encrypt & Save';
    }
  });
}

function openDeleteConfirmModal(item) {
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-sheet" role="dialog" aria-modal="true">
      <div class="modal-header">
        <h2 class="modal-title">Delete Password?</h2>
        <button type="button" class="btn-icon sm" data-modal-close aria-label="Close">${icons.close(18)}</button>
      </div>
      <p class="text-muted" style="margin:0;">
        Permanently delete <strong>${escapeHtml(item.title)}</strong> from your encrypted cloud vault? This cannot be undone.
      </p>
      <div class="row-gap">
        <button type="button" class="btn btn-secondary" style="flex:1;" data-modal-close>Cancel</button>
        <button id="btn-confirm-delete" type="button" class="btn btn-danger" style="flex:1;">
          ${icons.trash(16)} Delete
        </button>
      </div>
    </div>
  `;
  modalRoot.appendChild(backdrop);

  backdrop.querySelectorAll('[data-modal-close]').forEach((b) =>
    b.addEventListener('click', closeModal)
  );
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });

  document.getElementById('btn-confirm-delete').addEventListener('click', async () => {
    try {
      hideRevealedPassword(item.id, false);
      await deleteVaultItem(state.user.uid, item.id);
      closeModal();
      showToast('Entry deleted');
    } catch (err) {
      showToast(err?.message || 'Failed to delete entry', 'error');
    }
  });
}

function openStandaloneGeneratorModal() {
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-sheet" role="dialog" aria-modal="true">
      <div class="modal-header">
        <h2 class="modal-title">Password Generator</h2>
        <button type="button" class="btn-icon sm" data-modal-close aria-label="Close">${icons.close(18)}</button>
      </div>
      <div id="standalone-gen-mount"></div>
    </div>
  `;
  modalRoot.appendChild(backdrop);

  backdrop.querySelectorAll('[data-modal-close]').forEach((b) =>
    b.addEventListener('click', closeModal)
  );
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });

  mountPasswordGenerator(document.getElementById('standalone-gen-mount'), {
    onCopied: (msg) => showToast(msg, 'success'),
  });
}

/* ==========================================================================
   9. Settings Screen (Change PIN, Toggle Biometrics, Lock, Sign Out)
   ========================================================================== */

async function renderSettingsScreen() {
  const cfg = state.securityConfig || {};
  const bioAvail = Boolean(cfg.biometricAvailable);
  const bioEnabled = Boolean(cfg.biometricEnabled);
  const bioLabel = cfg.biometricLabel || 'Fingerprint';

  const [assistantStatus, iconTheme] = await Promise.all([
    getAssistantStatus(),
    getAppIconTheme(),
  ]);
  state.assistantStatus = assistantStatus;
  state.iconTheme = iconTheme;
  const ast = state.assistantStatus || {
    supported: false,
    autofillEnabled: false,
    notificationsEnabled: false,
    androidSdkInt: 0,
  };

  appRoot.innerHTML = `
    <main class="screen">
      <header class="topbar">
        <div class="topbar-title-group">
          <button id="btn-settings-back" type="button" class="btn-icon" aria-label="Back to vault">
            ${icons.back(20)}
          </button>
          <div>
            <h1>Settings</h1>
            <div class="topbar-sub">Security & Account</div>
          </div>
        </div>
      </header>

      <div class="settings-group">
        <div class="settings-label">Account & Encryption</div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">${escapeHtml(state.user?.displayName || 'Encrypto User')}</div>
            <div class="settings-row-desc">${escapeHtml(state.user?.email || '')}</div>
          </div>
          <span class="pill success">Zero-Knowledge</span>
        </div>

        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Vault Cryptography</div>
            <div class="settings-row-desc">AES-256-GCM (12-byte IV) • PBKDF2-SHA256 (600,000 iter)</div>
          </div>
        </div>

        <div class="settings-label">App Icon Theme</div>
        <div class="card card-stack" style="padding:14px 16px;">
          <div class="settings-row-info">
            <div class="settings-row-title">Launcher Icon Style</div>
            <div class="settings-row-desc">Choose Nothing-inspired Dark (default) or Light home screen icon.</div>
          </div>
          <div class="icon-theme-grid">
            <button
              type="button"
              class="icon-theme-card ${state.iconTheme === 'dark' ? 'active' : ''}"
              data-icon-theme="dark"
            >
              <div class="icon-theme-preview">
                <img src="./icon-dark.png" alt="Dark Icon" />
              </div>
              <span class="icon-theme-name">Dark${state.iconTheme === 'dark' ? ' ✓' : ''}</span>
            </button>
            <button
              type="button"
              class="icon-theme-card ${state.iconTheme === 'light' ? 'active' : ''}"
              data-icon-theme="light"
            >
              <div class="icon-theme-preview">
                <img src="./icon-light.png" alt="Light Icon" />
              </div>
              <span class="icon-theme-name">Light${state.iconTheme === 'light' ? ' ✓' : ''}</span>
            </button>
          </div>
        </div>

        <div class="settings-label">Autofill & Quick Panel Tile</div>
        <div class="card card-stack" style="padding:14px 16px;">
          <div class="settings-row-info">
            <div class="settings-row-title">Play Protect & Banking-Safe Integration</div>
            <div class="settings-row-desc">
              Uses official Android Autofill (reads app names, links & passwords natively) plus a 1-tap Quick Settings Tile & Chrome Share — zero Accessibility permissions required.
            </div>
          </div>

          ${
            ast.supported
              ? `
            <div class="row-gap" style="flex-wrap:wrap;">
              <span class="pill ${ast.autofillEnabled ? 'success' : 'warning'}">
                System Autofill: ${ast.autofillEnabled ? 'Active' : 'Off'}
              </span>
              <span class="pill success">Play Protect Safe</span>
            </div>

            <div class="card-stack" style="gap:8px;">
              <button id="btn-enable-autofill" type="button" class="btn ${
                ast.autofillEnabled ? 'btn-secondary' : 'btn-primary'
              } btn-sm btn-full">
                ${ast.autofillEnabled ? 'Manage Android Autofill Service' : 'Enable Encrypto Autofill (Auto-Save & Fill)'}
              </button>
              <button id="btn-add-quick-tile" type="button" class="btn btn-secondary btn-sm btn-full">
                Add "Encrypto" Quick Settings Tile
              </button>
              <button id="btn-assistant-notif" type="button" class="btn btn-secondary btn-sm btn-full">
                ${ast.notificationsEnabled ? 'Notification Settings' : 'Allow Notifications'}
              </button>
            </div>
            <p class="text-muted" style="margin:0; font-size:12px;">
              Tip: In Chrome, enable <strong>Settings → Autofill Services → Autofill using another service</strong> for automatic web password capture, or use <strong>Share → Encrypto</strong> from any Chrome tab anytime while keeping Google Password Manager active.
            </p>
          `
              : `<div class="text-muted" style="font-size:12.5px;">Available in the Android APK build.</div>`
          }
        </div>

        <div class="settings-label">App Lock & Per-Password Gate</div>

        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">${escapeHtml(bioLabel)} Unlock</div>
            <div class="settings-row-desc">
              ${
                bioAvail
                  ? 'Use Android BiometricPrompt for app unlock & password reveal'
                  : 'Biometric hardware not detected on this device/browser'
              }
            </div>
          </div>
          <button
            id="btn-toggle-biometric"
            type="button"
            class="switch ${bioEnabled ? 'on' : ''}"
            role="switch"
            aria-checked="${bioEnabled ? 'true' : 'false'}"
            ${bioAvail ? '' : 'disabled'}
          ></button>
        </div>

        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">App PIN</div>
            <div class="settings-row-desc">
              Current PIN: ${cfg.pinLength || 4} digits (PBKDF2 salted hash)
            </div>
          </div>
          <button id="btn-change-pin" type="button" class="btn btn-secondary btn-sm">
            Change PIN
          </button>
        </div>

        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Auto-Lock Policy</div>
            <div class="settings-row-desc">Locks on background resume & after 2 min inactivity; passwords auto-mask in 15s</div>
          </div>
        </div>

        <div class="settings-label">Session</div>

        <button id="btn-settings-lock" type="button" class="btn btn-secondary btn-full">
          ${icons.lock(17)} Lock Vault Now
        </button>

        <button id="btn-settings-signout" type="button" class="btn btn-danger btn-full">
          Sign Out & Clear Local Keys
        </button>
      </div>
    </main>
  `;

  document.getElementById('btn-settings-back').addEventListener('click', () => {
    state.screen = 'vault';
    render();
  });

  appRoot.querySelectorAll('[data-icon-theme]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextTheme = btn.getAttribute('data-icon-theme');
      if (nextTheme === state.iconTheme) return;
      try {
        state.iconTheme = await setAppIconTheme(nextTheme);
        showToast(
          `App icon switched to ${state.iconTheme === 'light' ? 'Light' : 'Dark'} theme`,
          'success'
        );
        renderSettingsScreen();
      } catch (err) {
        showToast(err?.message || 'Unable to switch app icon', 'error');
      }
    });
  });

  document.getElementById('btn-enable-autofill')?.addEventListener('click', async () => {
    await withNativeOverlay(() => openAutofillSettings());
  });

  document.getElementById('btn-add-quick-tile')?.addEventListener('click', async () => {
    const res = await withNativeOverlay(() => requestAddQuickTile());
    if (res?.added) {
      showToast('Encrypto tile added to your Quick Settings panel!', 'success');
    } else {
      showToast('Pull down Quick Settings → Edit (pencil) → drag "Encrypto" tile up', 'default', 4200);
    }
  });

  document.getElementById('btn-assistant-notif')?.addEventListener('click', async () => {
    if (ast.notificationsEnabled) {
      await withNativeOverlay(() => openNotificationSettings());
      return;
    }
    const granted = await withNativeOverlay(() => requestAssistantNotificationPermission());
    if (!granted) {
      await withNativeOverlay(() => openNotificationSettings());
    }
    renderSettingsScreen();
  });

  document.getElementById('btn-toggle-biometric')?.addEventListener('click', async () => {
    const nextState = !state.securityConfig.biometricEnabled;
    try {
      await withNativeOverlay(() =>
        setBiometricEnabled(state.user.uid, nextState, state.masterPassword)
      );
      state.securityConfig = await getSecurityConfig(state.user.uid);
      showToast(
        nextState ? `${bioLabel} Unlock enabled` : `${bioLabel} Unlock disabled`,
        'success'
      );
      renderSettingsScreen();
    } catch (err) {
      showToast(err?.message || 'Unable to update biometric setting', 'error');
    }
  });

  document.getElementById('btn-change-pin').addEventListener('click', openChangePinModal);
  document.getElementById('btn-settings-lock').addEventListener('click', () => lockVault('Vault locked'));
  document.getElementById('btn-settings-signout').addEventListener('click', handleSignOut);
}

function openChangePinModal() {
  closeModal();
  const currentPinLength = state.securityConfig?.pinLength || 4;
  let step = 'current'; // 'current' | 'new' | 'confirm'
  let verifiedCurrentPin = '';
  let newPinDraft = '';
  let pinPad = null;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  modalRoot.appendChild(backdrop);

  const cleanup = () => {
    if (pinPad) {
      pinPad.destroy();
      pinPad = null;
    }
  };
  state.activeModalCleanup = cleanup;

  function renderChangeStep(errorMessage = '') {
    cleanup();
    const titles = {
      current: 'Verify Current PIN',
      new: 'Enter New PIN',
      confirm: 'Confirm New PIN',
    };

    backdrop.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true">
        <div class="modal-header">
          <h2 class="modal-title">${titles[step]}</h2>
          <button type="button" class="btn-icon sm" data-modal-close aria-label="Close">${icons.close(18)}</button>
        </div>
        ${errorMessage ? `<div class="error-banner">${escapeHtml(errorMessage)}</div>` : ''}
        <div id="change-pin-mount"></div>
      </div>
    `;

    backdrop.querySelector('[data-modal-close]').addEventListener('click', closeModal);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    pinPad = mountPinPad(document.getElementById('change-pin-mount'), {
      minLength: 4,
      maxLength: 6,
      exactLength:
        step === 'current'
          ? currentPinLength
          : step === 'confirm'
            ? newPinDraft.length
            : null,
      helperText:
        step === 'current'
          ? `Enter your current ${currentPinLength}-digit PIN`
          : step === 'new'
            ? 'Choose a new 4-to-6 digit PIN, then tap OK'
            : `Re-enter your new ${newPinDraft.length}-digit PIN`,
      onSubmit: async (pin) => {
        if (step === 'current') {
          const ok = await verifyAppPin(state.user.uid, pin);
          if (!ok) {
            pinPad?.reset(true);
            renderChangeStep('Current PIN is incorrect.');
            return;
          }
          verifiedCurrentPin = pin;
          step = 'new';
          renderChangeStep();
          return;
        }

        if (step === 'new') {
          newPinDraft = pin;
          step = 'confirm';
          renderChangeStep();
          return;
        }

        if (pin !== newPinDraft) {
          pinPad?.reset(true);
          renderChangeStep('New PINs do not match. Try again.');
          return;
        }

        try {
          await changeAppPin(state.user.uid, {
            currentPin: verifiedCurrentPin,
            newPin: newPinDraft,
            masterPassword: state.masterPassword,
          });
          state.securityConfig = await getSecurityConfig(state.user.uid);
          closeModal();
          showToast('App PIN updated securely', 'success');
          if (state.screen === 'settings') renderSettingsScreen();
        } catch (err) {
          renderChangeStep(err?.message || 'Failed to update PIN.');
        }
      },
    });
  }

  renderChangeStep();
}

/* ==========================================================================
   Helpers & Auth Flow
   ========================================================================== */

function wirePasswordVisibilityToggles(root) {
  root.querySelectorAll('[data-toggle-vis]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-vis');
      const input = root.querySelector(`#${CSS.escape(targetId)}`);
      if (!input) return;
      const isPassword = input.type === 'password';
      input.type = isPassword ? 'text' : 'password';
      btn.innerHTML = isPassword ? icons.eyeOff(17) : icons.eye(17);
    });
  });
}

async function handleSignOut() {
  const uid = state.user?.uid;
  closeModal();
  clearAllRevealedPasswords();
  clearInactivityTimer();
  detachVaultSubscription();

  state.cryptoKey = null;
  state.masterPassword = null;
  state.items = [];
  state.vaultMeta = null;
  state.securityConfig = null;

  try {
    await clearAssistantIndex();
    if (uid) {
      await clearLocalSecurityData(uid);
    }
    await signOutUser();
    showToast('Signed out & local keys cleared');
  } catch (err) {
    showToast(err?.message || 'Sign out failed', 'error');
  }
}

async function handleAuthenticatedUser(user) {
  state.user = user;
  state.screen = 'loading';
  state.loadingMessage = 'Loading encrypted vault metadata…';
  render();

  try {
    const [vaultMeta, securityConfig] = await Promise.all([
      fetchVaultMeta(user.uid),
      getSecurityConfig(user.uid),
    ]);

    state.vaultMeta = vaultMeta;
    state.securityConfig = securityConfig;

    if (vaultMeta.isInitialized && securityConfig.hasPin) {
      state.screen = 'lock';
      state.lockMode = securityConfig.biometricEnabled ? 'biometric' : 'pin';
      state.lockAutoPrompted = false;
    } else {
      state.screen = 'master';
    }
    render();
  } catch (err) {
    console.error('Failed loading vault metadata:', err);
    state.vaultMeta = { isInitialized: false, saltDoc: null, canaryDoc: null };
    state.securityConfig = await getSecurityConfig(user.uid);
    state.screen = 'master';
    render();
    showToast(
      err?.message || 'Could not reach Firestore. Verify Firestore rules & network.',
      'error',
      4500
    );
  }
}

/* ==========================================================================
   App Bootstrap & Native Lifecycle Hooks
   ========================================================================== */

async function bootstrap() {
  state.iconTheme = await getAppIconTheme();
  render();

  // Configure dark status bar on native Android
  if (Capacitor.isNativePlatform()) {
    try {
      await StatusBar.setStyle({ style: Style.Dark });
      await StatusBar.setBackgroundColor({ color: '#090d16' });
    } catch {
      // Non-fatal if plugin unavailable
    }

    // Listen for live notification panel actions while Encrypto is open/backgrounded
    listenAssistantActions((action) => {
      queueAssistantAction(action);
    });

    // Check if Encrypto was cold-started from a notification action
    const initialAction = await consumePendingAssistantAction();
    if (initialAction) {
      queueAssistantAction(initialAction);
    }

    // Lock vault whenever the app moves to the background so resume requires Fingerprint / PIN
    CapApp.addListener('appStateChange', async ({ isActive }) => {
      if (!isActive && state.cryptoKey && !isNativeOverlayActive()) {
        lockVault();
      } else if (isActive) {
        const pending = await consumePendingAssistantAction();
        if (pending) {
          queueAssistantAction(pending);
        }
        if (state.screen === 'settings') {
          renderSettingsScreen();
        }
      }
    });

    // Clean Android hardware Back button behavior
    CapApp.addListener('backButton', ({ canGoBack }) => {
      if (modalRoot.childElementCount > 0) {
        closeModal();
      } else if (state.screen === 'settings') {
        state.screen = 'vault';
        render();
      } else if (!canGoBack) {
        CapApp.minimizeApp();
      }
    });
  }

  // Web/PWA tab background auto-lock
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.cryptoKey && !isNativeOverlayActive()) {
      lockVault();
    }
  });

  // Reset 2-minute inactivity lock timer on user interaction
  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach((evt) => {
    window.addEventListener(evt, resetInactivityTimer, { passive: true });
  });

  await resolvePendingRedirectSignIn();

  subscribeAuthState((user) => {
    if (!user) {
      closeModal();
      clearAllRevealedPasswords();
      clearInactivityTimer();
      detachVaultSubscription();
      state.user = null;
      state.cryptoKey = null;
      state.masterPassword = null;
      state.items = [];
      state.vaultMeta = null;
      state.securityConfig = null;
      state.screen = 'login';
      render();
      return;
    }

    if (state.user?.uid === user.uid && state.cryptoKey) {
      return;
    }

    handleAuthenticatedUser(user);
  });
}

bootstrap();
